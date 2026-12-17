/**
 * Express server for WebSend
 * Serves static files, provides ICE configuration, and acts as a signaling server
 * for WebRTC SDP offer/answer exchange.
 */

const express = require('express');
const crypto = require('crypto');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');
const { version: APP_VERSION } = require('./package.json');
const helpers = require('./server-helpers');
const { loadChangelogs, compareVersions } = require('./changelog-loader');
const proxyaddr = require('proxy-addr');

const app = express();
const PORT = parseInt(process.env.PORT, 10) || 8080;
const DOMAIN = process.env.DOMAIN || 'localhost';
// DEV mode: when 1, enables verbose debug logging for handshake/connection troubleshooting
const DEV = process.env.DEV === '1';
// Wall-clock time this process (container) started, in epoch ms. Exposed via
// /api/config so the DEV maintenance banner can tell users how long ago the
// instance was last restarted ("restarted 2 hours ago"), hinting that it may
// have just been modified and could be temporarily broken.
const SERVER_START = Date.now();

// ============ Analytics (Umami) ============
// Privacy-preserving analytics via Umami. Only enabled when both URL and website ID are set.
// UMAMI_URL: base URL of the Umami instance (e.g., https://u.example.org)
const UMAMI_URL = process.env.UMAMI_URL || '';
// UMAMI_WEBSITE_ID: the data-website-id for the Umami tracking script
const UMAMI_WEBSITE_ID = process.env.UMAMI_WEBSITE_ID || '';
// UMAMI_DNT: whether to respect Do Not Track browser setting ("true" or "false", default: "true")
const UMAMI_DNT = process.env.UMAMI_DNT || 'true';

// Pre-compute the Umami origin (scheme + host + port, no path) so we can
// extend the CSP script-src / connect-src / img-src to allow loading the
// tracker and posting events back to it. If UMAMI_URL is malformed,
// `new URL` throws and we leave UMAMI_ORIGIN empty; the strict validation
// below (UMAMI_URL_RE) will then exit() before any request is served.
let UMAMI_ORIGIN = '';
if (UMAMI_URL) {
    try { UMAMI_ORIGIN = new URL(UMAMI_URL).origin; } catch { /* validated later */ }
}

// OCR settings (scribe.js)
const OCR_LANGS = process.env.OCR_LANGS || 'eng,fra';
const OCR_PSM = process.env.OCR_PSM || '12';

// ALLOWED_FILE_TYPES: controls which file types can be sent.
// ONLY_IMAGES = only image/* files (original behavior)
// IMAGE_OR_PDF = image/* plus application/pdf
// ANY = any file type (default)
const ALLOWED_FILE_TYPES = (process.env.ALLOWED_FILE_TYPES || 'ANY').toUpperCase();

// BRANDING: the display name for this instance. Surfaced to the client via
// /api/config and used as: the landing-page heading, the browser tab title,
// the sidebar header, the "About" modal title, and (lowercased) the default
// filename prefix for received files. Validated strictly so it can never break
// a filename or be used as an injection vector: 1-32 characters, only letters,
// digits, spaces, "-" or "_". An UNSET var falls back to "WebSend"; a value
// that is empty, too long, or contains other characters aborts startup.
const BRANDING = process.env.BRANDING === undefined ? 'WebSend' : process.env.BRANDING;
const BRANDING_RE = /^[A-Za-z0-9 _-]{1,32}$/;
if (!BRANDING_RE.test(BRANDING)) {
    console.error(`FATAL: BRANDING must be 1-32 characters of letters, digits, spaces, "-" or "_", got: ${JSON.stringify(BRANDING)}. Aborting startup.`);
    process.exit(1);
}

// ============ ICE Server Configuration ============
// STUN_SERVER: optional self-hosted STUN server (host:port)
const STUN_SERVER = process.env.STUN_SERVER || '';
// STUN_GOOGLE_FALLBACK: whether to include Google's public STUN as fallback (default: true)
const STUN_GOOGLE_FALLBACK = process.env.STUN_GOOGLE_FALLBACK !== 'false';
// TURN_SERVER: optional TURN relay server (host:port)
const TURN_SERVER = process.env.TURN_SERVER || '';
// TURN_SECRET: shared secret for time-based TURN credentials
const TURN_SECRET = process.env.TURN_SECRET || '';
// TURN_CREDENTIAL_TTL: how long TURN credentials are valid (default: 1 hour)
const TURN_CREDENTIAL_TTL = parseInt(process.env.TURN_CREDENTIAL_TTL, 10) || 3600;
// TURN_TIMEOUT: WebRTC connection timeout in seconds (default: 15s)
const TURN_TIMEOUT = parseInt(process.env.TURN_TIMEOUT, 10) || 15;
// TURNS_PORT: if set, a turns: (TURN-over-TLS) URL is added to ICE candidates,
// allowing WebRTC to traverse corporate firewalls that block non-HTTPS ports.
const TURNS_PORT = process.env.TURNS_PORT || '';
// RELAY_ENABLE: when truthy (default), expose the HTTP-relay fallback transport
// at /api/rooms/:id/relay (WebSocket) and the long-poll variants (commit 4).
// The relay forwards opaque encrypted bytes between two paired peers; the same
// end-to-end ECDH+AES-GCM crypto is used, so the server never sees plaintext.
// This is the corporate-network fallback path when both UDP and TURNS are
// blocked. Set RELAY_ENABLE=false to disable (back to WebRTC-only behavior).
// TODO: revisit default before production rollout once soak-tested.
const RELAY_ENABLE = (process.env.RELAY_ENABLE || 'true').toLowerCase() !== 'false';
// RELAY_LP_ONLY: operational knob that forces the long-poll relay to be
// the ONLY transport offered to clients. When true, WebRTC ICE servers are
// suppressed and the WebSocket relay endpoint returns 404, so the client
// is left with only the /relay/{handshake,up,down,close} long-poll path.
// Useful behind proxies that strip WS upgrades or for deployments that
// want a single, well-understood transport. Requires RELAY_ENABLE=true:
// an LP-only deployment with the relay disabled is unreachable, so we
// abort startup in that case rather than serve a broken config.
const RELAY_LP_ONLY = (process.env.RELAY_LP_ONLY || 'false').toLowerCase() === 'true';
if (RELAY_LP_ONLY && !RELAY_ENABLE) {
    console.error('FATAL: RELAY_LP_ONLY=true requires RELAY_ENABLE=true (LP-only mode with relay disabled is unreachable). Aborting startup.');
    process.exit(1);
}
// DEV_FORCE_CONNECTION: force a specific ICE transport for debugging.
// Valid values: DIRECT, STUN, GOOGLE_STUN, TURN, TURNS, ALL (default).
// DIRECT = no ICE servers (LAN host candidates only)
// STUN = self-hosted STUN only
// GOOGLE_STUN = Google's public STUN only
// TURN = TURN UDP+TCP relay only (forces iceTransportPolicy: relay)
// TURNS = TURN-over-TLS only (forces iceTransportPolicy: relay)
// RELAY_LP = long-poll-only (equivalent to RELAY_LP_ONLY=true)
// ALL or unset = normal behavior (all configured servers)
const DEV_FORCE_CONNECTION = (process.env.DEV_FORCE_CONNECTION || 'DEFAULT').toUpperCase();
// Collapsed LP-only flag: either the prod env var or the debug-mode
// DEV_FORCE_CONNECTION value gets you the same behaviour.
const LP_ONLY = RELAY_LP_ONLY || DEV_FORCE_CONNECTION === 'RELAY_LP';

// DEV_FORCE_CONNECTION filter table: each mode picks a subset of the configured
// iceServers for transport-isolation debugging. `forceRelay: true` triggers
// iceTransportPolicy:'relay' on the response so STUN discovery is skipped.
function filterStunString(predicate) {
    return (servers) => servers.filter(s => typeof s.urls === 'string' && predicate(s.urls));
}
function filterTurnArray(predicate) {
    return (servers) => servers
        .filter(s => Array.isArray(s.urls))
        .map(s => ({ ...s, urls: s.urls.filter(predicate) }))
        .filter(s => s.urls.length > 0);
}
const FORCE_FILTERS = {
    DIRECT:      { filter: () => [],                                                                forceRelay: false },
    STUN:        { filter: filterStunString(u => u.startsWith('stun:') && !u.includes('google')),   forceRelay: false },
    GOOGLE_STUN: { filter: filterStunString(u => u.includes('stun.l.google.com')),                  forceRelay: false },
    TURN:        { filter: filterTurnArray(u => u.startsWith('turn:') && !u.startsWith('turns:')),  forceRelay: true  },
    TURNS:       { filter: filterTurnArray(u => u.startsWith('turns:')),                            forceRelay: true  },
    // RELAY_HTTPS: forces the HTTP-relay fallback path (WS / LP) to win
    // the transport race by suppressing every ICE server so WebRTC has
    // no path to connect. The client side reads forceConnection in
    // /api/config and short-circuits the race-grace window.
    RELAY_HTTPS: { filter: () => [],                                                                forceRelay: false },
    // RELAY_LP: same ICE suppression as RELAY_HTTPS, but additionally
    // disables the WS relay endpoint server-side (via LP_ONLY), so the
    // client is left with only the long-poll relay path.
    RELAY_LP:    { filter: () => [],                                                                forceRelay: false },
};
FORCE_FILTERS.TURN_TLS = FORCE_FILTERS.TURNS;

/**
 * Debug logging helper - only logs when DEV=1
 * @param {string} context - Log context (e.g., 'ROOM', 'ICE', 'SIGNALING')
 * @param {string} message - Log message
 * @param {Object} [data] - Optional data to log
 */
function debugLog(context, message, data = null) {
    if (!DEV) return;
    const timestamp = new Date().toISOString();
    const dataStr = data ? ` | ${JSON.stringify(data)}` : '';
    console.log(`[${timestamp}] [DEBUG:${context}] ${message}${dataStr}`);
}

// ALLOWED_ORIGINS: comma-separated list of allowed origins for Origin header validation.
// If not set, defaults to https://{DOMAIN}. The cleartext http://{DOMAIN} origin is
// added ONLY for the local-dev sentinel DOMAIN=localhost; a real deployment never
// accepts a plaintext origin by default (WebSend is meant to run behind HTTPS).
// Example: ALLOWED_ORIGINS=https://share.example.com,https://backup.example.com
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
    : DOMAIN === 'localhost'
        ? [`https://${DOMAIN}`, `http://${DOMAIN}`]
        : [`https://${DOMAIN}`];

// ============ Asymmetric Auth (receiver-only SSO) ============
// AUTH_SCOPE selects who the oauth2-proxy SSO gate covers when the `auth`
// deployment is used. The gate itself lives in the reverse proxy, NOT here;
// these knobs only make the app cooperate with a receiver-only setup.
//   both     (default) every peer authenticates. The proxy gates the whole
//            app, so this server needs no per-role logic and the block below
//            is inert.
//   receiver only the receiver authenticates. The receiver host is gated by
//            oauth2-proxy; the sender reaches this same app over a SEPARATE
//            open host (SENDER_PUBLIC_ORIGIN) with no SSO. To keep the
//            "only authenticated staff may receive" guarantee, room creation
//            (POST /api/rooms) is the load-bearing boundary: it is refused
//            unless the request carries the trusted identity header that the
//            auth proxy injects into the UPSTREAM request after a successful
//            login (AUTH_IDENTITY_HEADER, default x-forwarded-user, which
//            oauth2-proxy sets via pass-user-headers when it reverse-proxies us).
//
// SECURITY: the in-app header check is DEFENSE-IN-DEPTH, and is only sound
// because the deployment guarantees that (a) the open sender host's proxy
// STRIPS any client-supplied AUTH_IDENTITY_HEADER (so a sender cannot forge an
// identity) and ideally (b) the open host returns 403 for POST /api/rooms
// outright. The non-forgeable gate is the proxy network path; this header
// check is the second layer that fails CLOSED (refuses room creation) if the
// proxy is misrouted or stops injecting the identity header. See ARCHITECTURE.md
// "SSO" / README "Receiver-only authentication".
const AUTH_SCOPE = (process.env.AUTH_SCOPE || 'both').toLowerCase();
if (!['both', 'receiver'].includes(AUTH_SCOPE)) {
    console.error(`FATAL: AUTH_SCOPE must be 'both' or 'receiver', got "${AUTH_SCOPE}". Aborting startup.`);
    process.exit(1);
}
// SENDER_PUBLIC_ORIGIN: the open origin (scheme://host[:port]) the receiver's
// QR / invite link must point the sender at, so an unauthenticated sender is
// not bounced to the SSO login page. Required when AUTH_SCOPE=receiver.
// Surfaced to the receiver page via /api/config (see senderOrigin) so
// receive.html builds the invite URL against it instead of its own (gated)
// origin. Trailing slashes trimmed so it concatenates cleanly with /send/...
const SENDER_PUBLIC_ORIGIN = (process.env.SENDER_PUBLIC_ORIGIN || '').replace(/\/+$/, '');
// AUTH_IDENTITY_HEADER: the request header the auth proxy injects carrying the
// authenticated user id. Default x-forwarded-user: when oauth2-proxy
// reverse-proxies us (the shipped `auth-split` topology), pass-user-headers
// (on by default) injects X-Forwarded-User into the UPSTREAM request. Note
// --set-xauthrequest does NOT help here: it sets X-Auth-Request-* on the
// RESPONSE only (for nginx auth_request *subrequest* mode), never on the
// upstream request, so the app would never see it. Lower-cased because Express
// header keys are lower-cased; only its PRESENCE is checked (no user/group
// mapping). Override it to match whatever identity header your proxy actually
// injects upstream (e.g. x-auth-request-user if nginx auth_request re-injects it).
const AUTH_IDENTITY_HEADER = (process.env.AUTH_IDENTITY_HEADER || 'x-forwarded-user').toLowerCase();

if (AUTH_SCOPE === 'receiver') {
    if (!SENDER_PUBLIC_ORIGIN) {
        console.error('FATAL: AUTH_SCOPE=receiver requires SENDER_PUBLIC_ORIGIN (the open host the sender uses, e.g. https://send.example.com). Aborting startup.');
        process.exit(1);
    }
    try {
        // Reject a value with a path/query/fragment: it must be a bare origin.
        const u = new URL(SENDER_PUBLIC_ORIGIN);
        if (u.origin !== SENDER_PUBLIC_ORIGIN) {
            console.error(`FATAL: SENDER_PUBLIC_ORIGIN must be a bare origin (scheme://host[:port]), got "${SENDER_PUBLIC_ORIGIN}" (parsed origin: ${u.origin}). Aborting startup.`);
            process.exit(1);
        }
    } catch {
        console.error(`FATAL: SENDER_PUBLIC_ORIGIN is not a valid URL: "${SENDER_PUBLIC_ORIGIN}". Aborting startup.`);
        process.exit(1);
    }
    if (!ALLOWED_ORIGINS.includes(SENDER_PUBLIC_ORIGIN)) {
        console.error(`FATAL: AUTH_SCOPE=receiver but SENDER_PUBLIC_ORIGIN (${SENDER_PUBLIC_ORIGIN}) is not in ALLOWED_ORIGINS (${ALLOWED_ORIGINS.join(', ')}). The sender's API calls would be rejected by origin validation. Add it to ALLOWED_ORIGINS. Aborting startup.`);
        process.exit(1);
    }
}

// Trust proxy headers only from loopback by default (Caddy runs on same host).
// This ensures X-Forwarded-For cannot be spoofed by external clients.
//
// TRUST_PROXY: comma-separated list of Express trust-proxy specifiers
// (https://expressjs.com/en/guide/behind-proxies.html). Defaults to 'loopback'.
// When running under the `auth` compose profile (oauth2-proxy in front of
// websend as a sibling Docker container), websend's peer is the Docker bridge
// IP (RFC1918), not loopback. The `auth` profile's websend-gated service in
// docker-compose.yml pre-sets TRUST_PROXY=loopback,linklocal,uniquelocal for
// that reason; otherwise the per-IP rate limiter collapses every caller into
// one shared bucket. See docker/env.example for the full profile reference.
const TRUST_PROXY = process.env.TRUST_PROXY
    ? process.env.TRUST_PROXY.split(',').map(s => s.trim()).filter(Boolean)
    : 'loopback';
app.set('trust proxy', TRUST_PROXY);

// ============ Defensive HTTP Headers ============
// Defense-in-depth headers applied to every response. These do not replace
// any existing protection (encryption, SRI, origin validation, CSRF-via-
// custom-header) but are the cheap belts-and-braces layer that buys us
// resilience against XSS / clickjacking / cross-origin leak vectors that
// future code changes could otherwise re-introduce silently.
//
// Notes:
//  - script-src includes 'unsafe-inline' because receive.html / send.html
//    still have large inline <script> blocks. Removing those is a separate
//    refactor (move them to dedicated .js files with SRI) that would let
//    us drop 'unsafe-inline'. Even with it, CSP still blocks remote script
//    injection (cross-origin), object/embed, framing, form posts, etc.
//  - 'wasm-unsafe-eval' is required so scribe.js-ocr's tesseract-core
//    WebAssembly modules can be compiled/instantiated. It permits WASM
//    compilation only, NOT general eval() (much narrower than 'unsafe-eval').
//  - style-src 'unsafe-inline' is needed because the HTML uses inline
//    style="..." attributes and a <style> block; same future cleanup path.
//  - blob: is allowed in img-src/media-src/worker-src because the
//    receiver builds blob: URLs from decrypted-then-octet-stream-wrapped
//    bytes, and scribe.js ships a worker bundle that loads via blob:.
//  - frame-ancestors 'none' replaces X-Frame-Options for browsers that
//    honour CSP; we still set X-Frame-Options for older clients.
//  - The COOP/CORP pair isolates this origin's window from cross-origin
//    openers and prevents other origins from embedding our resources.
// Extend script-src + connect-src + img-src with the Umami origin only
// when configured. Tracker loads from `${UMAMI_URL}/getinfo` (script) and
// POSTs events to the same origin (connect); some Umami themes also use
// 1px image beacons, so include img-src for safety.
const _umamiSrc = UMAMI_ORIGIN ? ` ${UMAMI_ORIGIN}` : '';
const CSP_DIRECTIVES = [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${_umamiSrc}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' blob: data:${_umamiSrc}`,
    "media-src 'self' blob:",
    `connect-src 'self'${_umamiSrc}`,
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    "font-src 'self' data:",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'none'",
].join('; ');

// Secure-context variant: tells the browser to upgrade any stray http:// /
// ws:// subresource or fetch to its https:// / wss:// form before it hits the
// network, so a single mistyped scheme cannot open a cleartext hop. Only sent
// on connections we already see as secure (see req.secure note below), so it
// never breaks plain-HTTP local dev.
const CSP_DIRECTIVES_SECURE = `${CSP_DIRECTIVES}; upgrade-insecure-requests`;

// HSTS_MAX_AGE: Strict-Transport-Security max-age in seconds (default 1 year).
// Set to 0 to disable the header entirely. WebSend does not enforce TLS itself
// (it trusts the reverse proxy to terminate HTTPS); HSTS is the belt-and-braces
// layer that makes a browser refuse plain-HTTP for this origin after the first
// secure visit, defeating an SSL-strip downgrade on later visits.
const _hstsRaw = process.env.HSTS_MAX_AGE;
const HSTS_MAX_AGE = (_hstsRaw !== undefined && Number.isFinite(parseInt(_hstsRaw, 10)))
    ? parseInt(_hstsRaw, 10)
    : 31536000;

app.use((req, res, next) => {
    // req.secure honours X-Forwarded-Proto, but ONLY from a peer in the
    // trust-proxy list (loopback by default = Caddy on the same host), so a
    // remote client cannot forge it. True for the normal HTTPS-behind-Caddy
    // deploy; false for direct plain-HTTP local dev, which is exactly when we
    // want to skip HSTS / upgrade-insecure-requests to avoid breaking it.
    const secure = req.secure;
    res.setHeader('Content-Security-Policy', secure ? CSP_DIRECTIVES_SECURE : CSP_DIRECTIVES);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    // Hash fragment carries the room secret; suppress full-URL leaks
    // even though most browsers already strip fragments from Referer.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'interest-cohort=(), browsing-topics=()');
    if (secure && HSTS_MAX_AGE > 0) {
        res.setHeader('Strict-Transport-Security', `max-age=${HSTS_MAX_AGE}`);
    }
    next();
});

// JSON body parser, mounted per route AFTER the auth/secret middleware and
// only on the routes that read req.body (SDP offer/answer, ICE candidates).
// Mounted app-wide it made every request, authenticated or not, buffer and
// parse up to 50 KB before validateRoomSecret could refuse it.
const jsonBody = express.json({ limit: '50kb' });

// In-memory room storage (in production, use Redis or similar)
const rooms = new Map();

// Live-room caps. Rooms only leave memory through the expiry sweep, so the
// creation rate limit alone still lets one client park rooms for a whole
// ROOM_TTL, and nothing bounded the instance total. ROOMS_MAX bounds the
// instance (503 when full); ROOMS_MAX_PER_CLIENT bounds one client key (an
// IPv4 or an IPv6 /64, see getClientIp; 429 when reached). It is generous
// because a hospital's desktops can all share one NAT address.
const ROOMS_MAX = parseInt(process.env.ROOMS_MAX, 10) > 0
    ? parseInt(process.env.ROOMS_MAX, 10)
    : 5000;
const ROOMS_MAX_PER_CLIENT = parseInt(process.env.ROOMS_MAX_PER_CLIENT, 10) > 0
    ? parseInt(process.env.ROOMS_MAX_PER_CLIENT, 10)
    : 100;
// creator key -> number of live rooms it created. Kept in step with `rooms`
// by addRoom/deleteRoom, the only places that touch the map's membership.
const liveRoomsByCreator = new Map();

function addRoom(id, room) {
    rooms.set(id, room);
    liveRoomsByCreator.set(room.creator, (liveRoomsByCreator.get(room.creator) || 0) + 1);
}

function deleteRoom(id) {
    const room = rooms.get(id);
    if (!room) return;
    rooms.delete(id);
    const n = (liveRoomsByCreator.get(room.creator) || 1) - 1;
    if (n > 0) liveRoomsByCreator.set(room.creator, n);
    else liveRoomsByCreator.delete(room.creator);
}
// Idle TTL. Signaling-only rooms expire ROOM_TTL after creation
// (anti-squatting); once a relay session exists, every relayed frame
// refreshes room.lastActivity, so a long transfer (a multi-GiB file on
// the long-poll path can run for tens of minutes) is never killed
// mid-flight while a stalled one still dies after ROOM_TTL of silence.
// Env override is a test-only escape hatch (TTL-expiry http tests).
const ROOM_TTL = parseInt(process.env.WEBSEND_ROOM_TTL_MS, 10) > 0
    ? parseInt(process.env.WEBSEND_ROOM_TTL_MS, 10)
    : 10 * 60 * 1000; // 10 minutes
const ROOM_CLEANUP_INTERVAL_MS = parseInt(process.env.WEBSEND_ROOM_CLEANUP_INTERVAL_MS, 10) > 0
    ? parseInt(process.env.WEBSEND_ROOM_CLEANUP_INTERVAL_MS, 10)
    : 60 * 1000;

// Server-side mirror of the protocol.js anti-DoS caps. These are enforced on
// the HTTP-relay transport (commits 2 + 4) so a hostile client cannot ignore
// the client-side bounds and force the relay container to forward unbounded
// bytes between paired peers. Keep these in sync with public/js/protocol.js.
// 8 GiB = one max-size file (4 GiB) plus wire overhead plus a full rewound
// resend of its tail.
const MAX_TOTAL_SESSION_BYTES = 8 * 1024 * 1024 * 1024; // 8 GiB
const MAX_CONTROL_MSG_BYTES = 16 * 1024; // 16 KiB

// Long-poll relay constants (commit 4). The LP transport uses two HTTP
// endpoints (POST /relay/up, GET /relay/down) per slot. Each slot is
// claimed by a one-shot token issued by the /relay/handshake endpoint.
const LP_DOWN_TIMEOUT_MS = 25_000;          // long-poll hold time
const LP_QUEUE_MAX_FRAMES = 32;             // bounded per-slot incoming queue
const LP_SLOT_TOKEN_BYTES = 16;             // 128-bit slot token
// Per-frame body cap on /relay/up. 320 KiB sits just above the LP
// CHUNK_SIZE (300 KiB, see lp-transport.js) with headroom. The
// WS/WebRTC paths still use 16 KiB chunks; the LP path is larger so a
// big file does not need thousands of round-trips on the long-poll
// transport. MAX_TOTAL_SESSION_BYTES is the session-level ceiling on
// top of this.
// Also the WS maxPayload (see wss below). A number: express.raw takes bytes.
const LP_FRAME_BODY_LIMIT = 320 * 1024;
const LP_SLOT_IDLE_TIMEOUT_MS = 60_000;     // close LP slot after this idle
// Backpressure cap on a WS peer's outbound socket buffer. When an LP (or WS)
// sender pushes frames faster than the receiving WS drains them, ws buffers
// the overflow in server memory with no upper bound short of the session
// byte cap. Same order of magnitude as the LP queue bound
// (LP_QUEUE_MAX_FRAMES x ~300 KiB ≈ 9 MiB).
const WS_PEER_BUFFER_MAX_BYTES = 8 * 1024 * 1024;
// Process-wide cap on bytes the relay holds for receivers: LP queued frames
// plus bytes handed to ws.send that ws has not flushed to the kernel yet.
// The per-peer caps above bound one pairing (~8-9 MiB) but not the sum over
// rooms, so a few dozen slow receivers could OOM the container and kill every
// transfer in it. Past the budget the relay backpressures every feeder, the
// same way it does for a full peer: /relay/up answers 429 with Retry-After: 1
// and WS feeders have their socket paused. Nothing is dropped. Receivers that
// hold budget without draining are reaped anyway (WS: no pong within the
// heartbeat, since the ping queues behind the backlog; LP: slot idle timeout).
// The 32 MiB default leaves room for the Node heap and everything else under
// the 128M container memory limit set in docker/docker-compose.yml.
const RELAY_QUEUE_BUDGET_BYTES = parseInt(process.env.RELAY_QUEUE_BUDGET_BYTES, 10) > 0
    ? parseInt(process.env.RELAY_QUEUE_BUDGET_BYTES, 10)
    : 32 * 1024 * 1024;
let relayHeldBytes = 0; // only touched via lpEnqueue/lpDequeue/wsSendCounted/wsReleaseHeld

// ============ Rate Limiting ============
// Simple sliding window rate limiter to prevent DoS and room enumeration attacks.
// Uses in-memory storage; in production, use Redis for distributed rate limiting.

// LRU-bounded rate limiter store. Uses Map insertion order: get() touches a key
// (delete + re-set) so it becomes most-recently-used; set() evicts the oldest
// key when at cap. O(1) per touch/insert/evict, vs. the previous O(n) scan that
// fired on every new key once the map saturated under a wide-source flood.
const RATE_LIMITERS_MAX = 10_000;

class LruMap {
    constructor(max) {
        this.max = max;
        this.map = new Map();
    }
    get size() { return this.map.size; }
    has(key) { return this.map.has(key); }
    get(key) {
        if (!this.map.has(key)) return undefined;
        const value = this.map.get(key);
        this.map.delete(key);
        this.map.set(key, value);
        return value;
    }
    set(key, value) {
        if (this.map.has(key)) {
            this.map.delete(key);
        } else if (this.map.size >= this.max) {
            const oldestKey = this.map.keys().next().value;
            this.map.delete(oldestKey);
        }
        this.map.set(key, value);
    }
    delete(key) { return this.map.delete(key); }
    entries() { return this.map.entries(); }
}

const rateLimiters = new LruMap(RATE_LIMITERS_MAX); // key=`${ip}:${limitType}` -> { timestamps: [], blockedUntil: null }

const RATE_LIMIT_CONFIG = {
    // Budgets are per client key (getClientIp), and a hospital's desktops
    // often share one NAT address, so they are sized for a whole site, not
    // one user. Enumeration is still hopeless: room ids are ~30 bits and
    // every room-scoped call also needs the 128-bit room secret.
    // Room creation: 30 rooms per minute per client (prevents room flooding;
    // ROOMS_MAX_PER_CLIENT bounds how many stay live)
    roomCreation: { windowMs: 60 * 1000, maxRequests: 30 },
    // Room lookup: 120 requests per minute per client (prevents enumeration)
    roomLookup: { windowMs: 60 * 1000, maxRequests: 120 },
    // General API: 400 requests per minute per client
    general: { windowMs: 60 * 1000, maxRequests: 400 }
};

/**
 * Real client address of a request, honouring the 'trust proxy' setting:
 * X-Forwarded-For is only believed when the peer is a trusted proxy.
 * Works on both Express requests and raw upgrade requests (which have no
 * req.ip), using the same compiled trust function Express uses for req.ip.
 * Use this for logs; use getClientIp() for keying limits.
 * @param {http.IncomingMessage} req
 * @returns {string|undefined}
 */
function getClientAddress(req) {
    return proxyaddr(req, app.get('trust proxy fn'));
}

/**
 * Key a client is counted under by per-client limits (rate limiter, live
 * room cap). IPv6 clients count as their whole /64 and IPv4-mapped IPv6
 * as the plain IPv4, see helpers.clientIpKey.
 * @param {http.IncomingMessage} req
 * @returns {string} e.g. '203.0.113.7' or '2001:db8:1:2::/64'
 */
function getClientIp(req) {
    return helpers.clientIpKey(getClientAddress(req));
}

/**
 * Check and update rate limit for a given IP and limit type
 * @param {string} ip - Client IP
 * @param {string} limitType - One of: 'roomCreation', 'roomLookup', 'general'
 * @returns {object} { allowed: boolean, retryAfter: number (seconds) }
 */
function checkRateLimit(ip, limitType) {
    const config = RATE_LIMIT_CONFIG[limitType];
    const now = Date.now();
    const key = `${ip}:${limitType}`;

    if (!rateLimiters.has(key)) {
        rateLimiters.set(key, { timestamps: [], blockedUntil: null });
    }

    const limiter = rateLimiters.get(key);

    // Check if currently blocked
    if (limiter.blockedUntil && now < limiter.blockedUntil) {
        const retryAfter = Math.ceil((limiter.blockedUntil - now) / 1000);
        return { allowed: false, retryAfter };
    }

    // Clear block if expired
    if (limiter.blockedUntil && now >= limiter.blockedUntil) {
        limiter.blockedUntil = null;
        limiter.timestamps = [];
    }

    // Remove timestamps outside the window
    const windowStart = now - config.windowMs;
    limiter.timestamps = limiter.timestamps.filter(ts => ts > windowStart);

    // Check if limit exceeded
    if (limiter.timestamps.length >= config.maxRequests) {
        // Block until the oldest in-window timestamp ages out (the actual
        // remainder of the sliding window). Previously this was `now +
        // windowMs`, which inflated a momentary overshoot into a full extra
        // window of 429s even after the oldest timestamps had expired.
        const oldest = limiter.timestamps[0];
        limiter.blockedUntil = oldest + config.windowMs;
        const retryAfter = Math.max(1, Math.ceil((limiter.blockedUntil - now) / 1000));
        return { allowed: false, retryAfter };
    }

    // Allow request and record timestamp
    limiter.timestamps.push(now);
    return { allowed: true, retryAfter: 0 };
}

/**
 * Express middleware factory for rate limiting
 * @param {string} limitType - Rate limit type to apply
 * @returns {Function} Express middleware
 */
// Test-only escape hatch: bypass rate limits when TEST_DISABLE_RATE_LIMIT=1.
// Not documented in env.example because it weakens DoS protection — tests only.
const RATE_LIMIT_DISABLED = process.env.TEST_DISABLE_RATE_LIMIT === '1';

function rateLimitMiddleware(limitType) {
    return (req, res, next) => {
        if (RATE_LIMIT_DISABLED) return next();
        const ip = getClientIp(req);
        const result = checkRateLimit(ip, limitType);

        if (!result.allowed) {
            res.set('Retry-After', result.retryAfter);
            return res.status(429).json({
                error: 'Too many requests',
                retryAfter: result.retryAfter
            });
        }

        next();
    };
}

/**
 * Clean up old rate limiter entries periodically
 */
function cleanupRateLimiters() {
    const now = Date.now();
    const maxAge = 2 * 60 * 1000; // Remove entries older than 2 minutes

    for (const [key, limiter] of rateLimiters.entries()) {
        // Remove if no recent timestamps and not blocked
        const hasRecentActivity = limiter.timestamps.some(ts => now - ts < maxAge);
        const isBlocked = limiter.blockedUntil && now < limiter.blockedUntil;

        if (!hasRecentActivity && !isBlocked) {
            rateLimiters.delete(key);
        }
    }
}

// Clean up rate limiters every 30 seconds (maxAge is 2 min, so entries expire
// at most 2.5 min after their last request — acceptable memory bound).
setInterval(cleanupRateLimiters, 30 * 1000);

// ============ Origin Validation ============
// Validates that requests come from expected origins to prevent malicious sites
// from connecting to the signaling server (CSRF-like protection for APIs).

/**
 * Middleware to validate Origin header against allowed origins.
 * Blocks requests from unexpected origins with 403 Forbidden.
 * Allows requests without Origin header (e.g., direct curl/Postman calls)
 * since those can't abuse browser credentials anyway.
 * @param {Request} req - Express request
 * @param {Response} res - Express response
 * @param {Function} next - Next middleware
 */
function validateOrigin(req, res, next) {
    const origin = req.headers.origin;

    // No Origin header = not a browser cross-origin request (e.g., curl, direct navigation)
    // These are safe since they can't access browser cookies/state
    if (!origin) {
        return next();
    }

    // Check if origin is in allowed list
    if (ALLOWED_ORIGINS.includes(origin)) {
        return next();
    }

    // Origin present but not allowed - reject
    console.warn(`Blocked request from unauthorized origin: ${origin} (allowed: ${ALLOWED_ORIGINS.join(', ')})`);
    return res.status(403).json({
        error: 'Forbidden',
        message: 'Request origin not allowed'
    });
}

// Apply origin validation to all API routes
app.use('/api', validateOrigin);

// /api/* responses are per-request signaling state (room offer/answer/ICE,
// active-room counts, TURN credentials) and must not be cached anywhere
// downstream. Without this a misbehaving CDN or browser cache could serve
// stale offers / re-issue expired TURN credentials, or surface another
// session's state to a different user. Setting it here (before the route
// handlers) ensures every /api/* response carries the directive even if a
// future handler forgets.
app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});

/**
 * Per-role room credentials. Each room holds TWO secrets so the one
 * printed in the QR code cannot impersonate the receiver:
 *   - room.hostSecret: returned only to the receiver that created the
 *     room (POST /api/rooms). Required to store the offer, post
 *     offer-side ICE, and read the answer + answer-side ICE.
 *   - room.secret: the sender's credential, carried in the QR URL
 *     fragment. It can only read the offer + offer-side ICE and post
 *     the answer + answer-side ICE.
 * Anyone who saw the QR therefore cannot replace the receiver's offer
 * or read the sender's answer.
 *
 * Returns 'host', 'sender' or null. Both comparisons always run
 * (against a dummy when the room is missing) so the response timing
 * reveals neither which role matched nor whether the room exists.
 */
const _DUMMY_SECRET = 'dummy-secret-for-constant-time-compare';
function roomRoleForSecret(room, providedSecret) {
    const provided = typeof providedSecret === 'string' ? providedSecret : '';
    const isHost = helpers.secureCompare(provided, room ? room.hostSecret : _DUMMY_SECRET);
    const isSender = helpers.secureCompare(provided, room ? room.secret : _DUMMY_SECRET);
    if (!room || !provided) return null;
    if (isHost) return 'host';
    if (isSender) return 'sender';
    return null;
}

/**
 * Middleware factory: admit the request only if the X-Room-Secret header
 * matches one of `roles` ('host' and/or 'sender').
 *
 * Defense-in-depth: returns the same 401 status and generic message for
 * every failure mode (room missing, secret missing, secret mismatch,
 * wrong role) so an attacker without the secret cannot enumerate which
 * roomIds are live by probing. The 22-char base64url secret is the real
 * defense; this just removes the cheap oracle in front of it.
 */
function requireRoomRole(...roles) {
    return (req, res, next) => {
        const room = rooms.get(req.params.id);
        const role = roomRoleForSecret(room, req.headers['x-room-secret']);
        if (!role || !roles.includes(role)) {
            return res.status(401).json({ error: 'Invalid or missing room secret' });
        }
        // Attach room + role to request for use in handler
        req.room = room;
        req.roomRole = role;
        next();
    };
}
const validateRoomSecret = requireRoomRole('host', 'sender');
const requireHost = requireRoomRole('host');
const requireSender = requireRoomRole('sender');

// Relay slots are bound to the role, not to arrival order: the host
// (receiver) always holds slot 'a' and the sender always holds slot 'b',
// on both the WS and the long-poll relay (and any LP/WS mix, since they
// share room.relay). A holder of the QR secret can therefore never take
// the receiver's slot, and a second connector for a role that is already
// seated gets 409 instead of squatting the other side's slot. A slot is
// freed by a clean close, the WS heartbeat (dead socket terminated within
// two RELAY_PING_INTERVAL_MS) or the LP idle timer, after which the
// clients' existing retry loops re-claim it.
const RELAY_SLOT_FOR_ROLE = Object.freeze({ host: 'a', sender: 'b' });

/**
 * Clean up expired rooms periodically.
 *
 * Two regimes: a room that never opened a relay session is pure
 * signaling state and dies a fixed ROOM_TTL after creation, so a
 * squatter cannot keep rooms alive by re-polling. Once a relay session
 * exists, expiry is based on lastActivity (refreshed per relayed frame):
 * an in-flight transfer lives as long as data moves, a dead pair still
 * expires after ROOM_TTL of silence.
 */
function cleanupRooms() {
    const now = Date.now();
    for (const [id, room] of rooms.entries()) {
        const reference = room.relay ? (room.lastActivity || room.created) : room.created;
        if (now - reference > ROOM_TTL) {
            // Drain pending long-pollers with 404 before deleting the room.
            // Each waiter's settle() decrements _totalWaiters, so the global
            // counter stays consistent across normal and TTL-expiry paths.
            if (room.answerWaiters && room.answerWaiters.length) {
                const waiters = room.answerWaiters.splice(0);
                for (const w of waiters) w.roomGone();
            }
            // Close any relay slots on TTL expiry so dangling WS or LP
            // peers do not outlive the room map entry they reference.
            if (room.relay) {
                for (const slotName of ['a', 'b']) {
                    const s = room.relay[slotName];
                    if (!s) continue;
                    if (s.kind === 'lp') {
                        closeLpSlot(s, 'Room expired');
                    } else if (s.readyState !== s.CLOSED) {
                        try { s.close(1001, 'Room expired'); } catch (_) {}
                    }
                }
                room.relay = null;
            }
            deleteRoom(id);
            console.log(`Room ${id} expired and removed`);
        }
    }
}

// Long-poll waiter caps. Each waiter on /api/rooms/:id/answer pins a TCP
// socket, an Express response, a setTimeout handle, and a closure for up to
// TIMEOUT_MS. Without a cap, any client holding a valid room secret can
// pipeline thousands of `?wait=true` requests over a single HTTP/2 connection
// and exhaust server memory and FDs. Three layered caps:
//   - MAX_WAITERS_PER_ROOM bounds a single attacker focusing on one room.
//   - MAX_TOTAL_WAITERS bounds a many-room or many-IP attacker.
//   - rateLimitMiddleware('general') bounds the request rate per IP.
// Legitimate use is at most one in-flight long-poll per peer, with a brief
// transient overlap during reconnect, so 4 per room is generous.
const MAX_WAITERS_PER_ROOM = 4;
const MAX_TOTAL_WAITERS = 10_000;
let _totalWaiters = 0;

// Run cleanup every minute (env-shrunk in TTL-expiry tests)
setInterval(cleanupRooms, ROOM_CLEANUP_INTERVAL_MS);

// ============ Umami Analytics Injection ============
// When Umami is configured, serve HTML files with the tracking script injected
// before </head>. This avoids modifying static HTML files and keeps analytics
// config server-side. Non-HTML static files are served normally below.
const fs = require('fs');

if (UMAMI_URL && UMAMI_WEBSITE_ID) {
    // Validate before HTML interpolation: these values are spliced raw into a
    // <script> tag served on every page, so a value containing `"`, `>`, or
    // whitespace would break the page or open a script-injection vector.
    const UMAMI_URL_RE = /^https?:\/\/[a-z0-9._\-]+(:\d+)?(\/[a-zA-Z0-9._~\-\/]*)?$/i;
    const UMAMI_ID_RE = /^[a-zA-Z0-9\-]{1,64}$/;
    const UMAMI_DNT_RE = /^(true|false)$/;
    if (!UMAMI_URL_RE.test(UMAMI_URL)) {
        console.error(`FATAL: UMAMI_URL is not a valid URL: ${JSON.stringify(UMAMI_URL)}`);
        console.error('Expected format: https://host[:port][/path] with no quotes or whitespace.');
        process.exit(1);
    }
    if (!UMAMI_ID_RE.test(UMAMI_WEBSITE_ID)) {
        console.error(`FATAL: UMAMI_WEBSITE_ID must match /^[a-zA-Z0-9-]{1,64}$/, got: ${JSON.stringify(UMAMI_WEBSITE_ID)}`);
        process.exit(1);
    }
    if (!UMAMI_DNT_RE.test(UMAMI_DNT)) {
        console.error(`FATAL: UMAMI_DNT must be "true" or "false", got: ${JSON.stringify(UMAMI_DNT)}`);
        process.exit(1);
    }

    const umamiScript = `    <script defer src="${UMAMI_URL}/getinfo" data-website-id="${UMAMI_WEBSITE_ID}" data-do-not-track="${UMAMI_DNT}"></script>\n`;

    // Read each HTML file once at startup, inject the analytics snippet,
    // and serve the cached string. Avoids a disk read per request.
    const htmlSources = {
        'index.html': path.join(__dirname, 'public', 'index.html'),
        'send.html': path.join(__dirname, 'public', 'send.html'),
        'receive.html': path.join(__dirname, 'public', 'receive.html'),
    };
    const cachedHtml = new Map();
    for (const [name, filePath] of Object.entries(htmlSources)) {
        let html;
        try {
            html = fs.readFileSync(filePath, 'utf8');
        } catch (e) {
            console.error(`FATAL: Umami enabled but could not read ${name} at ${filePath}: ${e.message}`);
            process.exit(1);
        }
        if (!html.includes('</head>')) {
            console.error(`FATAL: ${name} has no </head> — cannot inject Umami snippet`);
            process.exit(1);
        }
        cachedHtml.set(name, html.replace('</head>', umamiScript + '</head>'));
    }

    const routeToFile = {
        '/': 'index.html',
        '/index.html': 'index.html',
        '/send.html': 'send.html',
        '/receive.html': 'receive.html',
    };

    app.use((req, res, next) => {
        const file = routeToFile[req.path];
        if (!file) return next();
        res.type('html').send(cachedHtml.get(file));
    });
}

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

// Serve vendored libraries (scribe.js-ocr, client-zip, tessdata, etc.)
app.use('/vendor', express.static(path.join(__dirname, 'public', 'vendor')));
app.use('/scribe', express.static(path.join(__dirname, 'public', 'vendor', 'scribe.js-ocr')));
app.use('/tessdata', express.static(path.join(__dirname, 'public', 'vendor', 'tessdata')));

// Release notes for the "What's new" popup, parsed once at startup from
// changelog/<version>/changelog.md. A malformed file must not take the whole
// app down: log it and serve an empty list (the unit tests catch it earlier).
let CHANGELOG_RELEASES = [];
try {
    CHANGELOG_RELEASES = loadChangelogs(path.join(__dirname, 'changelog'));
    if (!CHANGELOG_RELEASES.some(r => r.version === APP_VERSION)) {
        console.warn(`WARNING: no changelog/${APP_VERSION}/changelog.md for the current version`);
    }
} catch (err) {
    console.error(`ERROR: could not load the changelogs: ${err.message}`);
}

// ?since=X.Y.Z keeps only the releases newer than X.Y.Z (the "what changed
// since your last visit" popup), so the client needs no version comparison.
app.get('/api/changelog', (req, res) => {
    const since = typeof req.query.since === 'string' && /^\d+\.\d+\.\d+$/.test(req.query.since)
        ? req.query.since : null;
    const releases = since
        ? CHANGELOG_RELEASES.filter(r => compareVersions(r.version, since) > 0)
        : CHANGELOG_RELEASES;
    res.json({ version: APP_VERSION, releases });
});

// Endpoint to get ICE server configuration
app.get('/api/config', (req, res) => {
    const iceServers = [];

    // Add self-hosted STUN server if configured
    if (STUN_SERVER) {
        iceServers.push({ urls: `stun:${STUN_SERVER}` });
        debugLog('CONFIG', `Using self-hosted STUN: ${STUN_SERVER}`);
    }

    // Add Google's public STUN as fallback if allowed
    if (STUN_GOOGLE_FALLBACK) {
        iceServers.push({ urls: 'stun:stun.l.google.com:19302' });
        debugLog('CONFIG', 'Google STUN fallback enabled');
    }

    // Add TURN server if configured (requires TURN_SECRET for credentials)
    if (TURN_SERVER && TURN_SECRET) {
        const { username, credential } = helpers.generateTurnCredentials(TURN_SECRET, TURN_CREDENTIAL_TTL);
        // Strip any :port from TURN_SERVER before composing the TURNS URL so
        // hostnames without an explicit port don't yield "turns:host?transport=tcp"
        // (a port-less URL that browsers either reject or default unpredictably).
        const turnHost = TURN_SERVER.replace(/:\d+$/, '');
        iceServers.push({
            urls: [
                `turn:${TURN_SERVER}?transport=udp`,
                `turn:${TURN_SERVER}?transport=tcp`,
                // TURNS (TURN-over-TLS) on a separate port, for networks blocking non-443/non-HTTPS traffic.
                // Drop ?transport=tcp: turns: is always TCP per RFC 7065, and the redundant param
                // has historically tripped some WebRTC stacks.
                ...(TURNS_PORT ? [`turns:${turnHost}:${TURNS_PORT}`] : [])
            ],
            username,
            credential
        });
        debugLog('CONFIG', `Using TURN server: ${TURN_SERVER}${TURNS_PORT ? ` (TURNS on port ${TURNS_PORT})` : ''}`, {
            credentialTTL: TURN_CREDENTIAL_TTL,
            username
        });
    } else if (TURN_SERVER && !TURN_SECRET) {
        // TURN_SERVER set but no secret - log warning
        console.warn('TURN_SERVER is set but TURN_SECRET is missing. TURN will not be available.');
    }

    // DEV_FORCE_CONNECTION: filter ICE servers to isolate a specific transport for debugging.
    // This lets you verify each connection method independently (e.g., confirm TURN works
    // before troubleshooting TURNS).
    let filteredServers = iceServers;
    let forceRelay = false;

    // LP-only mode suppresses every ICE server regardless of DEV_FORCE_CONNECTION,
    // so the client cannot even attempt WebRTC. This is the prod-grade flag;
    // the DEV_FORCE_CONNECTION=RELAY_LP branch below collapses to the same
    // effect via the RELAY_LP filter entry.
    if (LP_ONLY) {
        filteredServers = [];
    } else if (DEV_FORCE_CONNECTION !== 'DEFAULT') {
        debugLog('CONFIG', `DEV_FORCE_CONNECTION=${DEV_FORCE_CONNECTION}: filtering ICE servers`);

        const entry = FORCE_FILTERS[DEV_FORCE_CONNECTION];
        if (entry) {
            filteredServers = entry.filter(iceServers);
            forceRelay = entry.forceRelay;
        } else {
            console.warn(`Unknown DEV_FORCE_CONNECTION value: "${DEV_FORCE_CONNECTION}", using ALL`);
        }

        debugLog('CONFIG', `Filtered ICE servers (${DEV_FORCE_CONNECTION}):`, filteredServers);

        // Crash if the forced connection mode has no matching servers
        if (filteredServers.length === 0) {
            const serverRequirements = {
                'STUN': 'a self-hosted STUN server (TURN_SERVER)',
                'GOOGLE_STUN': 'Google STUN (should always be available — this is a bug)',
                'TURN': 'a TURN server (TURN_SERVER + TURN_SECRET)',
                'TURNS': 'a TURNS server (TURN_SERVER + TURN_SECRET + TURNS_PORT)',
                'TURN_TLS': 'a TURNS server (TURN_SERVER + TURN_SECRET + TURNS_PORT)',
            };
            const requirement = serverRequirements[DEV_FORCE_CONNECTION];
            if (requirement) {
                console.error(`FATAL: DEV_FORCE_CONNECTION=${DEV_FORCE_CONNECTION} but no matching ICE servers found.`);
                console.error(`This mode requires ${requirement}.`);
                process.exit(1);
            }
        }
    }

    // Warn if no ICE servers at all and we're not intentionally in a
    // WebRTC-disabling mode (DIRECT, RELAY_HTTPS, or LP-only).
    if (filteredServers.length === 0
        && DEV_FORCE_CONNECTION !== 'DIRECT'
        && DEV_FORCE_CONNECTION !== 'RELAY_HTTPS'
        && !LP_ONLY) {
        console.warn('No ICE servers configured! WebRTC connections will likely fail.');
    }

    // Note: domain is no longer returned; client uses window.location.origin
    res.json({
        iceServers: filteredServers,
        // iceTransportPolicy: 'relay' forces WebRTC to only use relay (TURN) candidates,
        // skipping direct and STUN-discovered paths. Only set when forcing TURN/TURNS.
        ...(forceRelay ? { iceTransportPolicy: 'relay' } : {}),
        forceConnection: DEV_FORCE_CONNECTION !== 'DEFAULT' ? DEV_FORCE_CONNECTION : undefined,
        dev: DEV,
        // Epoch ms this server process started; the DEV banner turns this into a
        // human "restarted X hours/days ago" string client-side.
        serverStartedAt: SERVER_START,
        turnTimeout: TURN_TIMEOUT,
        version: APP_VERSION,
        ocrLangs: OCR_LANGS.split(',').map(l => l.trim()),
        ocrPsm: OCR_PSM,
        allowedFileTypes: ALLOWED_FILE_TYPES,
        // Instance display name (landing heading, tab title, sidebar header,
        // About modal) and, lowercased, the default received-file name prefix.
        branding: BRANDING,
        // Asymmetric auth: when AUTH_SCOPE=receiver, the receiver page builds
        // the sender invite URL (QR + link) against this open origin so the
        // unauthenticated sender is not bounced to SSO. null in the default
        // 'both' mode, where the client keeps using its own origin.
        senderOrigin: AUTH_SCOPE === 'receiver' ? SENDER_PUBLIC_ORIGIN : null,
        // HTTP-relay fallback transport flag (commit 2). Clients open
        // a WebSocket to /api/rooms/:id/relay?secret=... when WebRTC
        // fails to connect within the 10s race window. The relay
        // forwards encrypted bytes verbatim; payload is still ECDH+
        // AES-GCM end-to-end encrypted.
        relayEnabled: RELAY_ENABLE,
        // LP-only mode: when true, the WS relay endpoint is disabled and
        // the client skips WebRTC + WS entirely, leaving only the long-poll
        // relay path. Set via RELAY_LP_ONLY or DEV_FORCE_CONNECTION=RELAY_LP.
        lpOnly: LP_ONLY
    });
});

// ============ Signaling API ============

/**
 * Create a new room
 * POST /api/rooms
 * Returns: { roomId: "ABC123" }
 * Rate limited: 30 rooms per minute per client
 */
app.post('/api/rooms', rateLimitMiddleware('roomCreation'), (req, res) => {
    // Receiver-only auth gate (AUTH_SCOPE=receiver). Creating a room is what
    // makes you a *receiver*, so this is where "only authenticated staff may
    // receive" is enforced in the app: the auth proxy injects
    // AUTH_IDENTITY_HEADER after a successful SSO login, and the open sender
    // host's proxy strips it, so the header's presence proves the request came
    // through the gated path. This is the in-app, fail-closed half of the
    // guarantee; the non-forgeable half is the open host's proxy refusing this
    // route outright (see the AUTH_SCOPE notes above). In 'both' mode the proxy
    // already gates every request, so this block is skipped.
    if (AUTH_SCOPE === 'receiver') {
        const identity = req.headers[AUTH_IDENTITY_HEADER];
        if (typeof identity !== 'string' || identity.trim() === '') {
            debugLog('AUTH', `Room creation refused: AUTH_SCOPE=receiver and no "${AUTH_IDENTITY_HEADER}" identity header`);
            return res.status(401).json({ error: 'Authentication required to create a room' });
        }
    }
    if (rooms.size >= ROOMS_MAX) {
        console.warn(`Refusing room creation: instance-wide cap of ${ROOMS_MAX} live rooms reached`);
        res.set('Retry-After', '60');
        return res.status(503).json({ error: 'Too many rooms, try again in a minute' });
    }
    const creator = getClientIp(req);
    // Bypassed with the other per-client limits by the test escape hatch:
    // every HTTP test runs from loopback, so they would all share one budget.
    if (!RATE_LIMIT_DISABLED && (liveRoomsByCreator.get(creator) || 0) >= ROOMS_MAX_PER_CLIENT) {
        debugLog('ROOM', 'Room creation refused: per-client live-room cap reached', { clientIp: getClientAddress(req) });
        res.set('Retry-After', '60');
        return res.status(429).json({ error: 'Too many rooms for this client', retryAfter: 60 });
    }
    let roomId;
    // Ensure unique room ID. Bounded by MAX_ROOM_ID_TRIES so a future
    // pathological state (huge live-room set, broken RNG, etc.) cannot
    // turn this into an unbounded loop that pegs the event loop and
    // takes the server down. The roomId space (32^6 ≈ 10^9) plus the
    // 10-minute TTL means we should never hit this in practice.
    const MAX_ROOM_ID_TRIES = 32;
    let tries = 0;
    do {
        if (++tries > MAX_ROOM_ID_TRIES) {
            console.warn(`Room ID collision after ${MAX_ROOM_ID_TRIES} tries, refusing`);
            return res.status(503).json({ error: 'Server temporarily unable to allocate room id' });
        }
        roomId = helpers.generateRoomId();
    } while (rooms.has(roomId));

    // Generate cryptographic secret for room access authorization
    const secret = helpers.generateRoomSecret();
    // Receiver-only credential (see roomRoleForSecret): never in the QR.
    const hostSecret = helpers.generateRoomSecret();

    addRoom(roomId, {
        created: Date.now(),
        // Client key of the creator, counted against ROOMS_MAX_PER_CLIENT.
        creator,
        // Refreshed by every relayed frame (LP up, WS message, LP down
        // delivery). cleanupRooms expires relay rooms on inactivity but
        // signaling-only rooms strictly on `created`.
        lastActivity: Date.now(),
        secret: secret,
        hostSecret,
        offer: null,
        answer: null,
        iceCandidatesOffer: [],
        iceCandidatesAnswer: [],
        // Pending long-poll resolvers waiting for `answer` to arrive.
        // Each entry: { send: (room) => void, timer: Timeout|null }.
        answerWaiters: [],
        // HTTP-relay fallback transport state. Lazily initialised by the
        // first /api/rooms/:id/relay WS upgrade (commit 2) or long-poll
        // handshake (commit 4). Shape: { a, b, sessionBytes, ... }.
        relay: null
    });

    console.log(`Room ${roomId} created`);
    debugLog('ROOM', `Room created`, { roomId, clientIp: getClientAddress(req) });
    // secret goes in the QR code URL (sender); hostSecret stays with the
    // creating receiver and authorises its side of the signaling.
    res.json({ roomId, secret, hostSecret });
});

// Max SDP body size (per side). The 50kb jsonBody limit is the outer cap;
// this stricter per-field check rejects bloat that would otherwise be echoed
// to the peer verbatim.
const MAX_SDP_LEN = 20_000;

// Cap stored ICE candidates per side. Without this, a peer with the room
// secret could push up to general-rate-limit candidates per minute (each up
// to the 50KB body cap) for the room's TTL — tens of MB per room. 50 is well
// above the typical handful of host/srflx/relay candidates a real client
// generates.
const MAX_ICE_CANDIDATES = 50;
const MAX_ICE_CANDIDATE_LEN = 1024;
const MAX_ICE_MID_LEN = 16;
const MAX_ICE_UFRAG_LEN = 256;
const MAX_ICE_MLINE_INDEX = 32;

/**
 * Validate and reconstruct an RTCIceCandidateInit body. Whitelists fields,
 * enforces length/type bounds, and returns a clean object — never the raw
 * req.body — to prevent storing arbitrary attacker-controlled JSON that
 * gets fed into new RTCIceCandidate() on the peer.
 *
 * Returns { ok: true, value } or { ok: false, error }.
 */
function validateIceBody(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'body must be a JSON object' };
    }
    if (typeof body.candidate !== 'string' || body.candidate.length === 0 ||
        body.candidate.length > MAX_ICE_CANDIDATE_LEN) {
        return { ok: false, error: `candidate must be a string 1..${MAX_ICE_CANDIDATE_LEN}` };
    }
    const out = { candidate: body.candidate };
    if (body.sdpMid !== undefined && body.sdpMid !== null) {
        if (typeof body.sdpMid !== 'string' || body.sdpMid.length > MAX_ICE_MID_LEN) {
            return { ok: false, error: `sdpMid must be a string ≤${MAX_ICE_MID_LEN}` };
        }
        out.sdpMid = body.sdpMid;
    }
    if (body.sdpMLineIndex !== undefined && body.sdpMLineIndex !== null) {
        if (!Number.isInteger(body.sdpMLineIndex) ||
            body.sdpMLineIndex < 0 || body.sdpMLineIndex > MAX_ICE_MLINE_INDEX) {
            return { ok: false, error: `sdpMLineIndex must be an integer 0..${MAX_ICE_MLINE_INDEX}` };
        }
        out.sdpMLineIndex = body.sdpMLineIndex;
    }
    if (body.usernameFragment !== undefined && body.usernameFragment !== null) {
        if (typeof body.usernameFragment !== 'string' ||
            body.usernameFragment.length > MAX_ICE_UFRAG_LEN) {
            return { ok: false, error: `usernameFragment must be a string ≤${MAX_ICE_UFRAG_LEN}` };
        }
        out.usernameFragment = body.usernameFragment;
    }
    return { ok: true, value: out };
}

/**
 * Extract the session's ICE username fragment from an SDP blob
 * ("a=ice-ufrag:abcd" line). Returns null when absent. Used to tell the
 * current offer's trickled candidates apart from a previous offer's.
 */
function sdpIceUfrag(sdp) {
    const m = /^a=ice-ufrag:(\S+)/m.exec(sdp || '');
    return m ? m[1] : null;
}

/**
 * ICE ufrag of a stored candidate: the explicit usernameFragment field when
 * the browser sent one, else the "ufrag X" token Chrome and Firefox put in
 * the candidate string. Returns null when neither is present.
 */
function candidateUfrag(c) {
    if (c && typeof c.usernameFragment === 'string') return c.usernameFragment;
    const m = / ufrag (\S+)/.exec((c && c.candidate) || '');
    return m ? m[1] : null;
}

/**
 * Validate an SDP description body. Returns null on success or an error
 * message on failure. Strict: rejects unknown top-level fields so a malicious
 * sender cannot smuggle extra properties into the peer's RTCSessionDescription.
 */
function validateSdpBody(body, expectedType) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return 'body must be a JSON object';
    }
    if (body.type !== expectedType) {
        return `type must be "${expectedType}"`;
    }
    if (typeof body.sdp !== 'string') {
        return 'sdp must be a string';
    }
    if (body.sdp.length === 0 || body.sdp.length > MAX_SDP_LEN) {
        return `sdp length must be 1..${MAX_SDP_LEN} (got ${body.sdp.length})`;
    }
    const allowed = new Set(['type', 'sdp']);
    for (const key of Object.keys(body)) {
        if (!allowed.has(key)) return `unexpected field: ${key}`;
    }
    return null;
}

/**
 * Store SDP offer for a room
 * POST /api/rooms/:id/offer
 * Body: { sdp: "...", type: "offer" }
 * Headers: X-Room-Secret required (host secret)
 * Rate limited: general (400/min)
 */
app.post('/api/rooms/:id/offer', rateLimitMiddleware('general'), requireHost, jsonBody, (req, res) => {
    const err = validateSdpBody(req.body, 'offer');
    if (err) return res.status(400).json({ error: err });
    req.room.offer = { type: req.body.type, sdp: req.body.sdp };
    // A host re-posts an offer on the SAME room when it reconnects (receiver
    // same-room reconnect, or a PC hosting in reverse mode). Everything the
    // joiner produced for the PREVIOUS offer is now stale: if the old answer
    // stayed, GET /answer would hand it straight back and the host would call
    // setRemoteDescription with an answer that belongs to a dead peer
    // connection (WebRTC then fails and only the relay rescues the session).
    // So drop the answer and the answer-side ICE list.
    req.room.answer = null;
    req.room.iceCandidatesAnswer = [];
    // The offer-side ICE list cannot simply be emptied: the host starts
    // trickling candidates right after setLocalDescription, i.e. BEFORE this
    // POST lands, so fresh candidates may already be stored. Instead drop the
    // ones whose ICE ufrag differs from the new offer's (they belong to the
    // old peer connection). Without this a room that reconnects ~10 times
    // fills MAX_ICE_CANDIDATES with dead candidates and new ones get a 429.
    // Candidates with no detectable ufrag are kept (the browser ignores
    // mismatching ones anyway, this is only list hygiene).
    const offerUfrag = sdpIceUfrag(req.body.sdp);
    if (offerUfrag) {
        req.room.iceCandidatesOffer = req.room.iceCandidatesOffer.filter((c) => {
            const u = candidateUfrag(c);
            return u === null || u === offerUfrag;
        });
    }
    console.log(`Room ${req.params.id}: offer stored`);
    debugLog('SIGNALING', `Offer stored for room ${req.params.id}`, {
        sdpLength: req.body.sdp?.length,
        type: req.body.type
    });
    res.json({ success: true });
});

/**
 * Get SDP offer for a room
 * GET /api/rooms/:id/offer
 * Headers: X-Room-Secret required (sender secret)
 * Rate limited: 120 lookups per minute per client
 */
app.get('/api/rooms/:id/offer', rateLimitMiddleware('roomLookup'), requireSender, (req, res) => {
    if (!req.room.offer) {
        debugLog('SIGNALING', `Offer not ready for room ${req.params.id}`);
        return res.status(404).json({ error: 'Offer not ready yet' });
    }

    debugLog('SIGNALING', `Offer retrieved for room ${req.params.id}`, {
        sdpLength: req.room.offer.sdp?.length
    });
    res.json(req.room.offer);
});

/**
 * Store SDP answer for a room
 * POST /api/rooms/:id/answer
 * Body: { sdp: "...", type: "answer" }
 * Headers: X-Room-Secret required (sender secret)
 * Rate limited: general (400/min)
 */
app.post('/api/rooms/:id/answer', rateLimitMiddleware('general'), requireSender, jsonBody, (req, res) => {
    const err = validateSdpBody(req.body, 'answer');
    if (err) return res.status(400).json({ error: err });
    req.room.answer = { type: req.body.type, sdp: req.body.sdp };
    console.log(`Room ${req.params.id}: answer stored`);
    debugLog('SIGNALING', `Answer stored for room ${req.params.id}`, {
        sdpLength: req.body.sdp?.length,
        type: req.body.type
    });
    // Wake any pending long-pollers immediately rather than letting them
    // discover the new answer on the next setTimeout tick.
    const waiters = req.room.answerWaiters;
    if (waiters && waiters.length) {
        req.room.answerWaiters = [];
        for (const w of waiters) {
            if (w.timer) clearTimeout(w.timer);
            w.send(req.room);
        }
    }
    res.json({ success: true });
});

/**
 * Get SDP answer for a room (long-polling)
 * GET /api/rooms/:id/answer
 * Headers: X-Room-Secret required (host secret)
 * Query: ?wait=true for long-polling (up to 30 seconds)
 */
app.get('/api/rooms/:id/answer', rateLimitMiddleware('general'), requireHost, (req, res) => {
    // Fast path: answer already available, or caller didn't ask to wait.
    if (req.room.answer) {
        return res.json(req.room.answer);
    }
    if (req.query.wait !== 'true') {
        return res.status(204).send();
    }

    // Defense-in-depth caps: bound the live waiter count both per-room and
    // process-wide. Refuse new long-polls (429 / 503) before allocating any
    // socket / closure / timer. The rate limit middleware above is the third
    // independent layer (per-IP request rate).
    if (req.room.answerWaiters.length >= MAX_WAITERS_PER_ROOM) {
        res.set('Retry-After', '5');
        return res.status(429).json({ error: 'Too many concurrent long-polls on this room' });
    }
    if (_totalWaiters >= MAX_TOTAL_WAITERS) {
        res.set('Retry-After', '5');
        return res.status(503).json({ error: 'Server temporarily overloaded' });
    }

    // Long-polling: register a one-shot waiter on the room. POST /answer
    // drains the queue immediately; cleanupRooms drains with 404 on
    // expiry. A 30s timer is the upper bound.
    const TIMEOUT_MS = 30000;
    let settled = false;
    const settle = (fn) => {
        if (settled) return;
        settled = true;
        const idx = req.room.answerWaiters.indexOf(waiter);
        if (idx !== -1) req.room.answerWaiters.splice(idx, 1);
        if (waiter.timer) clearTimeout(waiter.timer);
        _totalWaiters--;
        fn();
    };
    const waiter = {
        timer: null,
        send: (room) => settle(() => res.json(room.answer)),
        timeout: () => settle(() => res.status(204).send()),
        roomGone: () => settle(() => res.status(404).json({ error: 'Room not found' })),
    };
    waiter.timer = setTimeout(waiter.timeout, TIMEOUT_MS);
    req.room.answerWaiters.push(waiter);
    _totalWaiters++;

    // If the client disconnects, drop the waiter without writing a response.
    req.on('close', () => settle(() => {}));
});

/**
 * Add ICE candidate for offer side (receiver's candidates)
 * POST /api/rooms/:id/ice/offer
 * Headers: X-Room-Secret required (host secret)
 * Rate limited: general (400/min)
 */
app.post('/api/rooms/:id/ice/offer', rateLimitMiddleware('general'), requireHost, jsonBody, (req, res) => {
    if (req.room.iceCandidatesOffer.length >= MAX_ICE_CANDIDATES) {
        return res.status(429).json({ error: `ICE candidate cap reached (${MAX_ICE_CANDIDATES})` });
    }
    const result = validateIceBody(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    req.room.iceCandidatesOffer.push(result.value);
    debugLog('ICE', `Offer ICE candidate added for room ${req.params.id}`, {
        candidate: result.value.candidate.substring(0, 50),
        total: req.room.iceCandidatesOffer.length
    });
    res.json({ success: true });
});

/**
 * Get ICE candidates for offer side
 * GET /api/rooms/:id/ice/offer
 * Headers: X-Room-Secret required (sender secret)
 */
app.get('/api/rooms/:id/ice/offer', rateLimitMiddleware('general'), requireSender, (req, res) => {
    debugLog('ICE', `Offer ICE candidates retrieved for room ${req.params.id}`, {
        count: req.room.iceCandidatesOffer.length
    });
    res.json({ candidates: req.room.iceCandidatesOffer });
});

/**
 * Add ICE candidate for answer side (sender's candidates)
 * POST /api/rooms/:id/ice/answer
 * Headers: X-Room-Secret required (sender secret)
 * Rate limited: general (400/min)
 */
app.post('/api/rooms/:id/ice/answer', rateLimitMiddleware('general'), requireSender, jsonBody, (req, res) => {
    if (req.room.iceCandidatesAnswer.length >= MAX_ICE_CANDIDATES) {
        return res.status(429).json({ error: `ICE candidate cap reached (${MAX_ICE_CANDIDATES})` });
    }
    const result = validateIceBody(req.body);
    if (!result.ok) return res.status(400).json({ error: result.error });
    req.room.iceCandidatesAnswer.push(result.value);
    debugLog('ICE', `Answer ICE candidate added for room ${req.params.id}`, {
        candidate: result.value.candidate.substring(0, 50),
        total: req.room.iceCandidatesAnswer.length
    });
    res.json({ success: true });
});

/**
 * Get ICE candidates for answer side
 * GET /api/rooms/:id/ice/answer
 * Headers: X-Room-Secret required (host secret)
 */
app.get('/api/rooms/:id/ice/answer', rateLimitMiddleware('general'), requireHost, (req, res) => {
    debugLog('ICE', `Answer ICE candidates retrieved for room ${req.params.id}`, {
        count: req.room.iceCandidatesAnswer.length
    });
    res.json({ candidates: req.room.iceCandidatesAnswer });
});

/**
 * Check if room exists
 * GET /api/rooms/:id
 * Headers: X-Room-Secret required (host or sender secret)
 * Rate limited: 120 lookups per minute per client (prevents enumeration)
 */
app.get('/api/rooms/:id', rateLimitMiddleware('roomLookup'), validateRoomSecret, (req, res) => {
    res.json({
        exists: true,
        hasOffer: !!req.room.offer,
        hasAnswer: !!req.room.answer
    });
});

// ============ HTTP-relay long-poll fallback (commit 4) ============
// Used when even the WS upgrade is refused or torn down by a proxy. The
// client hits these three endpoints over plain HTTPS POST/GET. Frames
// are forwarded between paired peers exactly like the WS relay, and
// share the same room.relay state and 4 GiB / 16 KiB caps. A slot can
// be a WS or an LP slot interchangeably: deliverToPeer() dispatches on
// peer.kind so an LP sender can talk to a WS receiver and vice versa.

/**
 * Claim a long-poll relay slot for this room.
 * POST /api/rooms/:id/relay/handshake
 * Returns { slot: 'a'|'b', token: '<hex>' }. The token is required on
 * subsequent up/down calls and is compared with constant-time secureCompare.
 */
app.post('/api/rooms/:id/relay/handshake', rateLimitMiddleware('general'), validateRoomSecret, (req, res) => {
    if (!RELAY_ENABLE) return res.status(404).json({ error: 'Relay disabled' });
    const room = req.room;
    const r = room.relay || (room.relay = { a: null, b: null, sessionBytes: 0 });
    const slotName = RELAY_SLOT_FOR_ROLE[req.roomRole];
    if (r[slotName]) return res.status(409).json({ error: 'Relay slot busy' });

    const token = require('crypto').randomBytes(LP_SLOT_TOKEN_BYTES).toString('hex');
    const slot = {
        kind: 'lp',
        token,
        slotName,
        queue: [],
        queueBytes: 0,
        waiters: [],
        closed: false,
        idleTimer: null,
        // WeakRef so the cleanup timer doesn't prevent the room from being
        // GC'd if it expires through TTL while the LP slot is idle.
        roomRef: typeof WeakRef === 'function' ? new WeakRef(room) : { deref: () => room },
    };
    r[slotName] = slot;
    armLpIdleTimer(slot);
    debugLog('RELAY-LP', `Slot ${slotName} claimed for room ${req.params.id}`, {});
    res.json({ slot: slotName, token });
});

/**
 * Forward a frame from this slot to its peer.
 * POST /api/rooms/:id/relay/up
 * Headers: X-Room-Secret, X-Slot-Token, Content-Type
 *   application/octet-stream -> binary frame
 *   anything else            -> text/control frame
 * Body: the frame bytes (raw). Capped at LP_FRAME_BODY_LIMIT by express.raw.
 */
// No rateLimitMiddleware on /relay/up: the data path is already bounded by
// the per-frame body cap (LP_FRAME_BODY_LIMIT), the per-pairing byte cap
// (MAX_TOTAL_SESSION_BYTES), the bounded peer queue (LP_QUEUE_MAX_FRAMES),
// and the slot idle timeout (LP_SLOT_IDLE_TIMEOUT_MS). The slot token is
// constant-time-compared so an attacker without the token cannot drive
// this endpoint at all. The per-IP general bucket made multi-MB transfers
// impossible on corp networks where many users share one egress IP.
app.post(
    '/api/rooms/:id/relay/up',
    validateRoomSecret,
    express.raw({ type: '*/*', limit: LP_FRAME_BODY_LIMIT }),
    (req, res) => {
        if (!RELAY_ENABLE) return res.status(404).json({ error: 'Relay disabled' });
        const room = req.room;
        const r = room.relay;
        if (!r) return res.status(409).json({ error: 'No relay session' });
        const providedToken = req.headers['x-slot-token'] || '';
        let slot = null, slotName = null;
        for (const name of ['a', 'b']) {
            const s = r[name];
            if (s && s.kind === 'lp' && helpers.secureCompare(providedToken, s.token)) {
                slot = s; slotName = name; break;
            }
        }
        if (!slot || slot.closed) return res.status(401).json({ error: 'Invalid slot token' });

        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const isBinary = (req.headers['content-type'] || '').toLowerCase().includes('application/octet-stream');
        const len = data.length;
        if (!isBinary && len > MAX_CONTROL_MSG_BYTES) {
            closeLpSlot(slot, 'Control message too large');
            r[slotName] = null;
            return res.status(413).json({ error: 'Control message too large' });
        }
        const peer = slotName === 'a' ? r.b : r.a;
        // Backpressure: refuse the frame outright when the peer cannot
        // absorb it (LP queue at LP_QUEUE_MAX_FRAMES, or WS socket buffer
        // past WS_PEER_BUFFER_MAX_BYTES). deliverToPeer used to silently
        // drop the oldest queued frame instead, which corrupted any file
        // transfer whose receiver drained slower than the sender pushed:
        // chunks carry no sequence numbers, so the receiver only noticed
        // at the very end when AES-GCM authentication failed. The client
        // retries the same frame after a short delay. Checked before the
        // sessionBytes increment so rejected frames are not double-counted
        // when they are resent.
        // No Retry-After header here on purpose: the queue usually clears
        // within one receiver round trip (~100-300 ms) and lp-transport
        // retries on its own short gap, but it honours a Retry-After when
        // present (proxies send whole seconds, which would needlessly
        // halve LP throughput if we sent one too).
        // The relay-wide budget, by contrast, is shared by every room and
        // does not clear within one round trip, so that 429 asks for 1 s.
        if (peerBacklogFull(peer)) {
            if (relayBudgetFull()) {
                res.set('Retry-After', '1');
                return res.status(429).json({ error: 'Relay queue budget full' });
            }
            return res.status(429).json({ error: 'Peer backlog full' });
        }
        r.sessionBytes += len;
        if (r.sessionBytes > MAX_TOTAL_SESSION_BYTES) {
            closeLpSlot(slot, 'Session byte cap exceeded');
            r[slotName] = null;
            teardownPeer(peer, 'Session byte cap exceeded');
            return res.status(413).json({ error: 'Session byte cap exceeded' });
        }
        armLpIdleTimer(slot);
        room.lastActivity = Date.now();
        deliverToPeer(peer, data, isBinary);
        // Tell the sender how many bytes the peer has accepted but not yet
        // drained, so its progress display can show delivered bytes (the
        // LP analogue of the bufferedAmount correction on the RTC/WS paths).
        res.set('X-Peer-Backlog-Bytes', String(peerBacklogBytes(peer)));
        res.status(204).send();
    }
);

/**
 * Long-poll for the next incoming frame on this slot.
 * GET /api/rooms/:id/relay/down?wait=true
 * Headers: X-Room-Secret, X-Slot-Token
 * Response:
 *   200 application/octet-stream  -> binary frame in body
 *   200 application/json          -> control frame in body
 *   204                           -> no frame within LP_DOWN_TIMEOUT_MS
 *   410                           -> slot closed by server (peer gone, etc)
 */
// No rateLimitMiddleware on /relay/down: same reasoning as /relay/up.
// The per-room MAX_WAITERS_PER_ROOM cap and the global MAX_TOTAL_WAITERS
// ceiling already bound concurrent long-pollers; without them the
// per-IP bucket would also kill multi-corp-user transfers.
app.get('/api/rooms/:id/relay/down', validateRoomSecret, (req, res) => {
    if (!RELAY_ENABLE) return res.status(404).json({ error: 'Relay disabled' });
    const room = req.room;
    const r = room.relay;
    if (!r) return res.status(409).json({ error: 'No relay session' });
    const providedToken = req.headers['x-slot-token'] || '';
    let slot = null;
    for (const name of ['a', 'b']) {
        const s = r[name];
        if (s && s.kind === 'lp' && helpers.secureCompare(providedToken, s.token)) {
            slot = s; break;
        }
    }
    if (!slot) return res.status(401).json({ error: 'Invalid slot token' });
    if (slot.closed) return res.status(410).json({ error: 'Slot closed' });

    armLpIdleTimer(slot);

    const sendFrame = (frame) => {
        // Delivery of an actual frame counts as activity; an empty poll
        // does not, so polling alone cannot keep a room alive.
        room.lastActivity = Date.now();
        if (frame.isBinary) {
            res.set('Content-Type', 'application/octet-stream');
            res.status(200).send(Buffer.isBuffer(frame.data) ? frame.data : Buffer.from(frame.data));
        } else {
            // Forward as-is. The client side treats text frames as JSON
            // control messages identical to the WS path.
            const body = Buffer.isBuffer(frame.data) ? frame.data.toString('utf8') : String(frame.data);
            res.set('Content-Type', 'application/json');
            res.status(200).send(body);
        }
    };

    // Fast path: a frame is already queued.
    if (slot.queue.length > 0) {
        return sendFrame(lpDequeue(slot));
    }
    if (req.query.wait !== 'true') return res.status(204).send();

    // Long-poll path: bound the live waiter count per-room AND globally,
    // mirroring the /answer waiter caps. An LP peer should only have one
    // in-flight down request; we allow a small overlap for the reconnect
    // case.
    if (slot.waiters.length >= MAX_WAITERS_PER_ROOM) {
        res.set('Retry-After', '5');
        return res.status(429).json({ error: 'Too many concurrent down-polls on this slot' });
    }
    if (_totalWaiters >= MAX_TOTAL_WAITERS) {
        res.set('Retry-After', '5');
        return res.status(503).json({ error: 'Server temporarily overloaded' });
    }
    let settled = false;
    const settle = (fn) => {
        if (settled) return;
        settled = true;
        const idx = slot.waiters.indexOf(waiter);
        if (idx !== -1) slot.waiters.splice(idx, 1);
        if (waiter.timer) clearTimeout(waiter.timer);
        _totalWaiters--;
        fn();
    };
    const waiter = {
        timer: null,
        send: (frame) => settle(() => sendFrame(frame)),
        timeout: () => settle(() => res.status(204).send()),
        gone: (reason) => settle(() => res.status(410).json({ error: reason || 'Slot closed' })),
    };
    waiter.timer = setTimeout(waiter.timeout, LP_DOWN_TIMEOUT_MS);
    slot.waiters.push(waiter);
    _totalWaiters++;
    req.on('close', () => settle(() => {}));
});

/**
 * Explicitly tear down this slot.
 * POST /api/rooms/:id/relay/close
 * Lets the client signal a clean shutdown so the peer is closed
 * immediately instead of waiting for the LP idle timeout.
 */
app.post('/api/rooms/:id/relay/close', rateLimitMiddleware('general'), validateRoomSecret, (req, res) => {
    if (!RELAY_ENABLE) return res.status(404).json({ error: 'Relay disabled' });
    const r = req.room.relay;
    if (!r) return res.status(204).send();
    const providedToken = req.headers['x-slot-token'] || '';
    for (const name of ['a', 'b']) {
        const s = r[name];
        if (s && s.kind === 'lp' && helpers.secureCompare(providedToken, s.token)) {
            closeLpSlot(s, 'Client closed');
            r[name] = null;
            const peer = name === 'a' ? r.b : r.a;
            teardownPeer(peer, 'Peer closed');
            break;
        }
    }
    res.status(204).send();
});

// Invite deep links: /send/:roomId opens the sender page (normal flow, the
// receiver hosts the room), /receive/:roomId opens the receiver page (reverse
// flow, a PC without camera hosts the room from send.html and the scanning
// phone receives). The room id and the #secret:K fragment are read by the
// page itself, so the server only has to pick the right HTML file.
app.get(['/send/:roomId', '/receive/:roomId'], (req, res) => {
    const page = req.path.startsWith('/receive/') ? 'receive.html' : 'send.html';
    res.sendFile(path.join(__dirname, 'public', page));
});

// Final 404 handler: keep the response body generic so a probe of
// unknown paths cannot fingerprint our routing tree (which would
// otherwise leak through Express's default text/html "Cannot GET /x"
// page). Logging here is deliberately low-noise: noise on 404 is the
// path of least resistance for log-injection too.
app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
});

// Final error handler: Express 4's default handler returns the full
// stack trace in the response body whenever NODE_ENV is not exactly
// "production". We do NOT set NODE_ENV anywhere (Docker, CI, local),
// so a thrown exception or `next(err)` from any current or future
// handler would leak server-side paths, dependency versions, and our
// in-memory data shape to the network. This middleware forces a
// generic 500 JSON regardless of env, while still logging the real
// error server-side for operators. The 4-arg signature (err, req,
// res, next) is what tells Express this is the error path.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    console.error(`[error] ${req.method} ${req.path}:`, err && err.stack ? err.stack : err);
    if (res.headersSent) {
        return res.end();
    }
    // Preserve well-formed status codes set by middleware (body-parser
    // raises PayloadTooLargeError with statusCode 413 for bodies over
    // the 50kb cap, and similar for malformed JSON). Anything outside
    // 400..499 collapses to a generic 500 so internal bugs cannot leak
    // arbitrary status text.
    const status = (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500)
        ? err.status
        : (err && Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500)
            ? err.statusCode
            : 500;
    if (status === 500) {
        return res.status(500).json({ error: 'Internal server error' });
    }
    // For 4xx originating in middleware, surface a short generic
    // message tied to the status code, never `err.message` (which can
    // include "SyntaxError: Unexpected token } in JSON at position 17"
    // and similar parser fingerprints).
    const messages = {
        400: 'Bad request',
        401: 'Unauthorized',
        403: 'Forbidden',
        404: 'Not found',
        413: 'Payload too large',
        415: 'Unsupported media type',
        429: 'Too many requests',
    };
    res.status(status).json({ error: messages[status] || 'Request error' });
});

// ============ HTTP-Relay Fallback Transport (commit 2) ============
// When TURNS gets blocked or stripped on hostile corporate networks, the
// client races a WebSocket to /api/rooms/:id/relay against WebRTC. The
// relay forwards opaque encrypted bytes between two paired peers; the
// payload remains ECDH+AES-GCM end-to-end encrypted, so the server never
// sees plaintext. Two slots per room, bound to the role
// (RELAY_SLOT_FOR_ROLE): 'a' for the host, 'b' for the sender; a second
// connector for an already seated role is refused with 409. Bounded by the
// mirrored MAX_TOTAL_SESSION_BYTES / MAX_CONTROL_MSG_BYTES caps.

const RELAY_PATH_RE = /^\/api\/rooms\/([A-Z0-9]{6})\/relay$/;
// maxPayload: without it ws accepts single frames up to 100 MiB, all
// buffered in relay memory before the message handler (and its 16 KiB
// control cap) ever runs. Legit WS frames are at most 16 KiB (ws-transport
// CHUNK_SIZE, MAX_CONTROL_MSG_BYTES); the cap reuses the LP per-frame limit
// so both transports refuse the same sizes and a future WS chunk bump up to
// the LP chunk size cannot break. Oversized frames close the socket (1009).
const wss = new WebSocketServer({ noServer: true, maxPayload: LP_FRAME_BODY_LIMIT });
// Track the relay rooms with at least one open socket so the heartbeat
// interval (ping/pong) only walks live entries.
const relayPings = new Set();

// Bytes the peer has accepted from us but not yet drained: queued LP frames
// or the WS socket's outbound buffer. Reported to LP senders via the
// X-Peer-Backlog-Bytes header so they can display delivered (not merely
// uploaded) progress.
function peerBacklogBytes(peer) {
    if (!peer) return 0;
    if (peer.kind === 'lp') return peer.queueBytes || 0;
    return peer.bufferedAmount || 0;
}

// True when the peer can still receive frames (LP slot not closed, WS open).
function peerAccepting(peer) {
    if (!peer) return false;
    return peer.kind === 'lp' ? !peer.closed : peer.readyState === peer.OPEN;
}

function relayBudgetFull() {
    return relayHeldBytes >= RELAY_QUEUE_BUDGET_BYTES;
}

// True when the peer cannot absorb another frame and the feeder must hold
// off (429 on /relay/up, socket pause on the WS path): either its own
// backlog is full or the relay-wide RELAY_QUEUE_BUDGET_BYTES is spent. A
// missing or closed peer is not "full": its frames cost no memory
// (pre-handshake frames are dropped on the floor by design and
// renegotiated by the client).
function peerBacklogFull(peer) {
    if (!peerAccepting(peer)) return false;
    if (relayBudgetFull()) return true;
    if (peer.kind === 'lp') return peer.queue.length >= LP_QUEUE_MAX_FRAMES;
    return peer.bufferedAmount > WS_PEER_BUFFER_MAX_BYTES;
}

// Low-water counterpart of peerBacklogFull: a paused WS feeder resumes
// only once the peer has drained to half the cap, so the pause/resume
// cycle doesn't flap on every single frame, and the relay budget is no
// longer spent. A gone/closed peer reads as "low" so the feeder is
// resumed and the normal teardown path runs.
function peerBacklogLow(peer) {
    if (!peerAccepting(peer)) return true;
    if (relayBudgetFull()) return false;
    if (peer.kind === 'lp') return peer.queue.length < LP_QUEUE_MAX_FRAMES / 2;
    return peer.bufferedAmount < WS_PEER_BUFFER_MAX_BYTES / 2;
}

// How often a paused WS feeder re-checks its peer's backlog. Neither the
// LP queue nor ws bufferedAmount emits a drain event, so polling is the
// only resume signal; 50 ms is far below a receiver round trip.
const WS_FEEDER_RESUME_POLL_MS = 50;

// Minimum gap between relay-backlog reports to a WS feeder. The report is
// the WS analogue of the X-Peer-Backlog-Bytes header on /relay/up: bytes
// the relay accepted from the feeder that its peer has not drained yet
// (up to WS_PEER_BUFFER_MAX_BYTES plus socket buffers). Without it the
// sending browser only sees its own ws.bufferedAmount and its progress
// display runs up to a whole peer buffer (8 MiB) ahead of the receiver,
// which read as roughly a 2x rate gap on asymmetric links.
const WS_BACKLOG_REPORT_INTERVAL_MS = 250;

// WS-path backpressure, the analogue of the 429 on /relay/up: when this
// socket's peer cannot absorb more frames, stop reading from the sender's
// TCP socket so the kernel window fills and the sending browser throttles
// on its own ws.bufferedAmount. Without this the server either buffered
// the overflow in process memory without bound (WS peer) or overflowed
// the LP queue (WS sender -> LP receiver), which used to drop frames and
// corrupt the file. Frames already received by the ws parser still flow
// after pause(), so the peer queue can exceed its bound by that in-flight
// sliver only.
function maybePauseWsFeeder(ws, room, slot) {
    if (ws._backpressureTimer) return; // already paused
    // Re-resolve the peer on every check: the peer slot can be replaced
    // by a re-handshake while we are paused, and holding a stale ref
    // would watch (and resume on) the wrong object.
    const peerNow = () => room.relay && (slot === 'a' ? room.relay.b : room.relay.a);
    if (!peerBacklogFull(peerNow())) return;
    const sock = ws._socket;
    if (!sock || typeof sock.pause !== 'function') return;
    sock.pause();
    ws._backpressureTimer = setInterval(() => {
        if (ws.readyState === ws.OPEN && !peerBacklogLow(peerNow())) return;
        clearInterval(ws._backpressureTimer);
        ws._backpressureTimer = null;
        // Resume a CLOSING socket too: the peer's teardown closes this
        // feeder while it is still paused, and the close handshake needs
        // us to read the client's close frame. Left paused, it only ended
        // when ws's 30 s close timeout destroyed the socket.
        if (ws.readyState === ws.OPEN || ws.readyState === ws.CLOSING) {
            try { sock.resume(); } catch (_) {}
        }
    }, WS_FEEDER_RESUME_POLL_MS);
    ws._backpressureTimer.unref && ws._backpressureTimer.unref();
}

function frameBytes(data) {
    return Buffer.isBuffer(data) ? data.length : (data && data.byteLength) || 0;
}

// Push/pop an LP slot's queue, keeping queueBytes and the relay-wide
// relayHeldBytes in sync. Every enqueue/dequeue must go through these or
// the backlog accounting drifts.
function lpEnqueue(slot, frame) {
    slot.queue.push(frame);
    slot.queueBytes += frame.bytes;
    relayHeldBytes += frame.bytes;
}

function lpDequeue(slot) {
    const frame = slot.queue.shift();
    if (frame) {
        slot.queueBytes -= frame.bytes;
        relayHeldBytes -= frame.bytes;
    }
    return frame;
}

// ws.send with the frame counted in relayHeldBytes until ws flushes it to
// the kernel (send callback) or the socket closes (wsReleaseHeld), i.e. the
// relay's share of bufferedAmount.
function wsSendCounted(ws, data, isBinary) {
    const n = frameBytes(data);
    ws._heldBytes = (ws._heldBytes || 0) + n;
    relayHeldBytes += n;
    const release = () => {
        if (ws._heldReleased) return; // already given back wholesale on close
        ws._heldBytes -= n;
        relayHeldBytes -= n;
    };
    try { ws.send(data, { binary: isBinary }, release); } catch (_) { release(); }
}

function wsReleaseHeld(ws) {
    if (ws._heldReleased) return;
    ws._heldReleased = true;
    relayHeldBytes -= ws._heldBytes || 0;
    ws._heldBytes = 0;
}

function deliverToPeer(peerSlot, data, isBinary) {
    if (!peerSlot) return;
    if (peerSlot.kind === 'lp') {
        if (peerSlot.closed) return;
        // No bounded-queue drop here: silently discarding a frame corrupts
        // any in-flight file (chunks have no sequence numbers, so the loss
        // only surfaces as an AES-GCM failure at file-end). Both feeders
        // enforce the LP_QUEUE_MAX_FRAMES bound *before* calling us:
        // /relay/up answers 429 and the WS message handler pauses the
        // sender's socket, so the queue can only exceed the bound by the
        // few frames already in flight when backpressure engaged.
        lpEnqueue(peerSlot, { data, isBinary, bytes: frameBytes(data) });
        const w = peerSlot.waiters.shift();
        if (w) {
            w.send(lpDequeue(peerSlot));
        }
        return;
    }
    // ws slot
    if (peerSlot.readyState === peerSlot.OPEN) {
        wsSendCounted(peerSlot, data, isBinary);
    }
}

function teardownPeer(peer, reason) {
    if (!peer) return;
    if (peer.kind === 'lp') {
        closeLpSlot(peer, reason);
        // Also null out the LP slot's room.relay reference so a fresh
        // /relay/handshake can reclaim it immediately. Without this the
        // closed LP slot lingers in room.relay until the idle timer
        // (LP_SLOT_IDLE_TIMEOUT_MS, 60s) fires, which makes the room
        // appear "slots full" (409) and rejects up/down with 410 for
        // up to a minute after a cross-kind disconnect (e.g. a WS half
        // closing while its LP peer is still nominally present).
        const room = peer.roomRef && peer.roomRef.deref && peer.roomRef.deref();
        if (room && room.relay && peer.slotName && room.relay[peer.slotName] === peer) {
            room.relay[peer.slotName] = null;
        }
    } else if (peer.readyState !== peer.CLOSED) {
        try { peer.close(1000, reason); } catch (_) {}
    }
}

function closeLpSlot(slot, reason) {
    if (slot.closed) return;
    slot.closed = true;
    if (slot.idleTimer) { clearTimeout(slot.idleTimer); slot.idleTimer = null; }
    // Nobody can poll a closed slot (/relay/down answers 410), so give its
    // queued bytes back to the relay budget.
    while (slot.queue.length > 0) lpDequeue(slot);
    // Drain pending waiters with a 410 Gone signal so the client knows
    // the slot is dead and can stop polling.
    const waiters = slot.waiters.splice(0);
    for (const w of waiters) w.gone(reason);
}

function armLpIdleTimer(slot) {
    if (slot.idleTimer) clearTimeout(slot.idleTimer);
    slot.idleTimer = setTimeout(() => {
        // The peer has gone silent for LP_SLOT_IDLE_TIMEOUT_MS, which is
        // long after any reasonable retry window. Tear down to free
        // resources; if the client comes back it can re-handshake.
        const room = slot.roomRef && slot.roomRef.deref && slot.roomRef.deref();
        closeLpSlot(slot, 'idle');
        if (room && room.relay && room.relay[slot.slotName] === slot) {
            room.relay[slot.slotName] = null;
            const peer = slot.slotName === 'a' ? room.relay.b : room.relay.a;
            teardownPeer(peer, 'Peer idle');
        }
    }, LP_SLOT_IDLE_TIMEOUT_MS);
    slot.idleTimer.unref && slot.idleTimer.unref();
}

function attachRelay(room, ws, slot) {
    if (!room.relay) {
        room.relay = { a: null, b: null, sessionBytes: 0 };
    }
    const r = room.relay;
    ws.kind = 'ws';
    r[slot] = ws;
    relayPings.add(ws);
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', (data, isBinary) => {
        const len = frameBytes(data);
        if (!isBinary && len > MAX_CONTROL_MSG_BYTES) {
            // Mirrors the client-side handleMessage cap in webrtc.js so
            // a hostile peer cannot force the relay container to forward
            // multi-MB control messages.
            try { ws.close(4413, 'Control message too large'); } catch (_) {}
            return;
        }
        r.sessionBytes += len;
        if (r.sessionBytes > MAX_TOTAL_SESSION_BYTES) {
            // Cap shared with the receiver-side cap (protocol.js
            // MAX_TOTAL_SESSION_BYTES). Tear down both sides so the
            // session is over end-to-end, not just on the hostile peer.
            const peer = slot === 'a' ? r.b : r.a;
            try { ws.close(4413, 'Session byte cap exceeded'); } catch (_) {}
            teardownPeer(peer, 'Session byte cap exceeded');
            return;
        }
        room.lastActivity = Date.now();
        const peer = slot === 'a' ? r.b : r.a;
        deliverToPeer(peer, data, isBinary);
        // If the peer hasn't joined yet, the frame is dropped on the
        // floor. We don't buffer because the protocol is interactive:
        // dropped pre-handshake frames are renegotiated by the client.
        maybePauseWsFeeder(ws, room, slot);
        // Tell the feeder how far its peer is lagging (the WS analogue
        // of X-Peer-Backlog-Bytes) so its progress display can subtract
        // undelivered bytes. Throttled, and only while there is (or just
        // was) a backlog, so a fast pipe sees no extra frames and the
        // client's stored value still decays to zero once the peer
        // catches up. Piggybacks on inbound traffic; reports stop when
        // the feeder stops sending, which is fine: the value only feeds
        // the sender's rate display.
        const nowMs = Date.now();
        const backlog = peerBacklogBytes(peer);
        if (peer && (backlog > 0 || ws._lastBacklogSent > 0)
            && nowMs - (ws._lastBacklogReportAt || 0) >= WS_BACKLOG_REPORT_INTERVAL_MS) {
            ws._lastBacklogReportAt = nowMs;
            ws._lastBacklogSent = backlog;
            try {
                ws.send(JSON.stringify({ type: 'relay-backlog', bytes: backlog }));
            } catch (_) {}
        }
    });

    ws.on('close', () => {
        relayPings.delete(ws);
        wsReleaseHeld(ws);
        if (ws._backpressureTimer) {
            clearInterval(ws._backpressureTimer);
            ws._backpressureTimer = null;
        }
        if (room.relay) {
            room.relay[slot] = null;
            // Tear down the peer too: the pair is symmetric; once one
            // half is gone the connection is dead. The receiver will
            // re-pair via createForReceiver if it wants to try again.
            const peer = slot === 'a' ? room.relay.b : room.relay.a;
            teardownPeer(peer, 'Peer disconnected');
        }
    });

    ws.on('error', () => {
        try { ws.close(1011, 'Server error'); } catch (_) {}
    });
}

// Heartbeat: any client that fails to pong within one interval is treated
// as dead and force-closed. Without this, a proxy that silently drops a
// connection leaves the peer holding an open socket for the room TTL.
const RELAY_PING_INTERVAL_MS = 20_000;
setInterval(() => {
    for (const ws of relayPings) {
        if (ws.isAlive === false) {
            try { ws.terminate(); } catch (_) {}
            relayPings.delete(ws);
            continue;
        }
        ws.isAlive = false;
        try { ws.ping(); } catch (_) {}
    }
}, RELAY_PING_INTERVAL_MS).unref();

const httpServer = http.createServer(app);

httpServer.on('upgrade', (req, socket, head) => {
    // LP-only mode refuses WS upgrades for the same reason RELAY_ENABLE=false
    // does: the client must not be able to use the WebSocket relay. The LP
    // routes (/relay/handshake, /relay/up, /relay/down, /relay/close) remain
    // gated only by RELAY_ENABLE so they stay reachable here.
    if (!RELAY_ENABLE || LP_ONLY) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
    }
    // Parse URL with a synthetic base so URL() works for the relative path.
    let url;
    try {
        url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (_) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
    }

    const match = RELAY_PATH_RE.exec(url.pathname);
    if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
    }

    // Origin validation mirrors validateOrigin() for the HTTP API. No
    // Origin header = not a browser; we let it through (curl / test
    // clients). The room-secret check below is the real defense; this
    // just enforces the same surface area for free.
    const origin = req.headers.origin;
    if (origin && !ALLOWED_ORIGINS.includes(origin)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
    }

    // Per-client rate limit. Reuses the existing 'general' category (400/min)
    // so a hostile client cannot pin slots by reconnecting in a tight
    // loop. We can't go through the Express middleware on upgrade so we
    // call checkRateLimit directly. Keyed like the HTTP routes (trust
    // proxy honoured, IPv6 /64), so a WS upgrade and the LP fallback
    // share one bucket and clients behind Caddy are not all 'loopback'.
    const ip = getClientIp(req);
    if (!RATE_LIMIT_DISABLED) {
        const rl = checkRateLimit(ip, 'general');
        if (!rl.allowed) {
            socket.write(`HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${rl.retryAfter}\r\n\r\n`);
            socket.destroy();
            return;
        }
    }

    const roomId = match[1];
    const room = rooms.get(roomId);
    // Same constant-time per-role check as validateRoomSecret (either role
    // may open a relay socket), including the dummy compare when the room
    // is missing so response timing does not reveal whether it exists.
    const role = roomRoleForSecret(room, url.searchParams.get('secret'));
    if (!role) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
    }

    // Slot assignment is role-bound (RELAY_SLOT_FOR_ROLE): host -> 'a',
    // sender -> 'b'; a second connector for a seated role gets 409. We have to commit to the slot BEFORE handleUpgrade
    // resolves so a concurrent third upgrade can't slip in.
    const r = room.relay || { a: null, b: null, sessionBytes: 0 };
    const slot = RELAY_SLOT_FOR_ROLE[role];
    if (r[slot]) {
        socket.write('HTTP/1.1 409 Conflict\r\n\r\nRelay slot busy');
        socket.destroy();
        return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
        attachRelay(room, ws, slot);
    });
});

httpServer.listen(PORT, '0.0.0.0', () => {
    console.log('='.repeat(60));
    console.log('  WebSend - Startup Configuration');
    console.log('='.repeat(60));

    const envVars = [
        { name: 'DOMAIN',               value: process.env.DOMAIN,               used: DOMAIN },
        { name: 'DEV',                   value: process.env.DEV,                  used: DEV ? '1' : '0' },
        { name: 'STUN_SERVER',           value: process.env.STUN_SERVER,          used: STUN_SERVER || '(none)' },
        { name: 'STUN_GOOGLE_FALLBACK',  value: process.env.STUN_GOOGLE_FALLBACK, used: String(STUN_GOOGLE_FALLBACK) },
        { name: 'TURN_SERVER',           value: process.env.TURN_SERVER,          used: TURN_SERVER || '(none)' },
        { name: 'TURN_SECRET',           value: process.env.TURN_SECRET,          used: TURN_SECRET ? '(set)' : '(not set)' },
        { name: 'TURN_CREDENTIAL_TTL',   value: process.env.TURN_CREDENTIAL_TTL,  used: String(TURN_CREDENTIAL_TTL) },
        { name: 'TURN_TIMEOUT',          value: process.env.TURN_TIMEOUT,         used: String(TURN_TIMEOUT) },
        { name: 'ALLOWED_ORIGINS',       value: process.env.ALLOWED_ORIGINS,      used: ALLOWED_ORIGINS.join(', ') },
        { name: 'ALLOWED_FILE_TYPES',    value: process.env.ALLOWED_FILE_TYPES,   used: ALLOWED_FILE_TYPES },
        { name: 'TRUST_PROXY',           value: process.env.TRUST_PROXY,          used: Array.isArray(TRUST_PROXY) ? TRUST_PROXY.join(', ') : TRUST_PROXY },
        { name: 'HSTS_MAX_AGE',          value: process.env.HSTS_MAX_AGE,         used: HSTS_MAX_AGE > 0 ? `${HSTS_MAX_AGE}s` : '(disabled)' },
        { name: 'TURNS_PORT',            value: process.env.TURNS_PORT,           used: TURNS_PORT || '(none)' },
        { name: 'RELAY_ENABLE',          value: process.env.RELAY_ENABLE,         used: String(RELAY_ENABLE) },
        { name: 'RELAY_LP_ONLY',         value: process.env.RELAY_LP_ONLY,        used: String(RELAY_LP_ONLY) },
        { name: 'RELAY_QUEUE_BUDGET_BYTES', value: process.env.RELAY_QUEUE_BUDGET_BYTES, used: String(RELAY_QUEUE_BUDGET_BYTES) },
        { name: 'ROOMS_MAX',             value: process.env.ROOMS_MAX,            used: String(ROOMS_MAX) },
        { name: 'ROOMS_MAX_PER_CLIENT',  value: process.env.ROOMS_MAX_PER_CLIENT, used: String(ROOMS_MAX_PER_CLIENT) },
        { name: 'DEV_FORCE_CONNECTION',  value: process.env.DEV_FORCE_CONNECTION, used: DEV_FORCE_CONNECTION },
        { name: 'UMAMI_URL',             value: process.env.UMAMI_URL,            used: UMAMI_URL || '(none)' },
        { name: 'UMAMI_WEBSITE_ID',      value: process.env.UMAMI_WEBSITE_ID,     used: UMAMI_WEBSITE_ID || '(none)' },
        { name: 'UMAMI_DNT',             value: process.env.UMAMI_DNT,            used: UMAMI_DNT },
        { name: 'OCR_LANGS',             value: process.env.OCR_LANGS,            used: OCR_LANGS },
        { name: 'OCR_PSM',               value: process.env.OCR_PSM,              used: OCR_PSM },
        { name: 'BRANDING',              value: process.env.BRANDING,             used: BRANDING },
        { name: 'AUTH_SCOPE',            value: process.env.AUTH_SCOPE,           used: AUTH_SCOPE },
        { name: 'AUTH_IDENTITY_HEADER',  value: process.env.AUTH_IDENTITY_HEADER, used: AUTH_IDENTITY_HEADER },
        { name: 'SENDER_PUBLIC_ORIGIN',  value: process.env.SENDER_PUBLIC_ORIGIN, used: SENDER_PUBLIC_ORIGIN || '(none)' },
    ];

    for (const v of envVars) {
        const status = v.value === undefined ? ' [NOT SET]' : '';
        console.log(`  ${v.name}${status}`);
        console.log(`    -> ${v.used}`);
    }

    console.log('-'.repeat(60));
    console.log(`  Listening on 0.0.0.0:${PORT}`);

    // Warnings
    if (!STUN_SERVER && !STUN_GOOGLE_FALLBACK && !TURN_SERVER) {
        console.log('  WARNING: No ICE servers configured! Connections will likely fail.');
    }
    if (TURN_SERVER && !TURN_SECRET) {
        console.log('  WARNING: TURN_SERVER is set but TURN_SECRET is missing - TURN disabled.');
    }
    if (DEV) {
        console.log('  DEV MODE ENABLED - verbose debug logging active');
    }
    if (AUTH_SCOPE === 'receiver') {
        console.log('-'.repeat(60));
        console.log('  AUTH_SCOPE=receiver: only the RECEIVER authenticates.');
        console.log(`    Sender invite origin (open host): ${SENDER_PUBLIC_ORIGIN}`);
        console.log(`    Room creation requires the "${AUTH_IDENTITY_HEADER}" header from the auth proxy.`);
        console.log('    DEPLOYMENT MUST, or the guarantee is void:');
        console.log('      1. gate the receiver host via oauth2-proxy so it injects');
        console.log(`         "${AUTH_IDENTITY_HEADER}" into the upstream request (pass-user-headers,`);
        console.log('         on by default, sets X-Forwarded-User; adjust if you changed the header);');
        console.log(`      2. on the OPEN sender host: STRIP any client-sent ${AUTH_IDENTITY_HEADER}`);
        console.log('         header AND return 403 for POST /api/rooms.');
    }

    // Print the exact ICE URL list that /api/config will hand out (without
    // credentials). Without this the operator has to mentally compose the
    // URLs from STUN_SERVER / TURN_SERVER / TURNS_PORT and can miss e.g.
    // TURNS not being offered because TURNS_PORT was unset.
    const previewUrls = { stun: [], turn: [], turns: [] };
    if (STUN_SERVER) previewUrls.stun.push(`stun:${STUN_SERVER}`);
    if (STUN_GOOGLE_FALLBACK) previewUrls.stun.push('stun:stun.l.google.com:19302');
    if (TURN_SERVER && TURN_SECRET) {
        previewUrls.turn.push(`turn:${TURN_SERVER}?transport=udp`);
        previewUrls.turn.push(`turn:${TURN_SERVER}?transport=tcp`);
        if (TURNS_PORT) {
            const turnHost = TURN_SERVER.replace(/:\d+$/, '');
            previewUrls.turns.push(`turns:${turnHost}:${TURNS_PORT}`);
        }
    }
    console.log('-'.repeat(60));
    console.log(`  ICE URLs offered to clients: STUN=${previewUrls.stun.length}, TURN=${previewUrls.turn.length}, TURNS=${previewUrls.turns.length}`);
    for (const u of previewUrls.stun)  console.log(`    STUN:  ${u}`);
    for (const u of previewUrls.turn)  console.log(`    TURN:  ${u}`);
    for (const u of previewUrls.turns) console.log(`    TURNS: ${u}`);
    if (TURN_SERVER && TURN_SECRET && !TURNS_PORT) {
        console.log('  Note: TURNS_PORT not set, so no turns: URL will be offered. Networks that block UDP and TCP-3478 will fail.');
    }

    // HTTP-relay fallback transport (commit 2): the client races a
    // WebSocket against WebRTC and switches over after a 10s grace
    // window if WebRTC has not connected. Surface the URL operators
    // should expect to see at Caddy / reverse-proxy time.
    if (RELAY_ENABLE) {
        const wsScheme = DOMAIN === 'localhost' ? 'ws' : 'wss';
        const httpScheme = DOMAIN === 'localhost' ? 'http' : 'https';
        if (LP_ONLY) {
            console.log('  HTTP-relay fallback: LP-ONLY MODE (WebRTC + WS disabled)');
            console.log(`    LP:  ${httpScheme}://${DOMAIN}/api/rooms/:id/relay/{handshake,up,down,close}`);
            console.log(`    WS:  ${wsScheme}://${DOMAIN}/api/rooms/:id/relay (returns 404)`);
        } else {
            console.log('  HTTP-relay fallback: ENABLED');
            console.log(`    WS:  ${wsScheme}://${DOMAIN}/api/rooms/:id/relay`);
            console.log(`    LP:  ${httpScheme}://${DOMAIN}/api/rooms/:id/relay/{handshake,up,down,close}`);
        }
    } else {
        console.log('  HTTP-relay fallback: DISABLED (RELAY_ENABLE=false)');
    }

    console.log('='.repeat(60));
});
