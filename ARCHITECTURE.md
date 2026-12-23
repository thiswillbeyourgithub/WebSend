# Architecture

> Written with the help of [Claude Code](https://claude.ai/claude-code).

## Table of Contents

- [Overview](#overview)
- [Directory Structure](#directory-structure)
- [Data Flow](#data-flow)
- [Server API Endpoints](#server-api-endpoints)
- [Threat Model](#threat-model)
- [Security Layers](#security-layers)
- [SSO](#sso)
- [Testing](#testing)
- [Deployment](#deployment)

## Overview

WebSend is a webapp for securely transferring files (photos, PDFs, and other documents)
from a phone (sender) to a computer (receiver). It uses WebRTC for peer-to-peer data
transfer and ECDH + AES-GCM for end-to-end encryption. The server's only role is
signaling (SDP relay) and serving static files — it never sees file data or encryption
keys. The `ALLOWED_FILE_TYPES` env var controls which file types are accepted
(`ONLY_IMAGES`, `IMAGE_OR_PDF`, or `ANY` — default: `ANY`). PDFs can be exported as
a ZIP of page images or as a searchable OCR PDF using the bundled scribe.js engine (its own PDF renderer + Tesseract WASM).
Other server-tunable knobs surfaced via `/api/config` and the startup env-var dump:
`PORT` (HTTP listen port, default `8080`), `OCR_LANGS` (Tesseract languages, default
`eng,fra`), `OCR_PSM` (page-segmentation mode, default `12`), `TURN_TIMEOUT` (WebRTC
connection-establishment timeout, seconds, default `15`), `DEV_FORCE_CONNECTION` (force `DIRECT` /
`RELAY_HTTPS` / `RELAY_LP` for testing, default `DEFAULT`), `RELAY_ENABLE` (expose the
HTTP-relay fallback transport, default `true`), `RELAY_LP_ONLY` (long-poll-only
transport: suppresses WebRTC ICE servers and disables the WS relay endpoint so only
the long-poll path is exposed, default `false`), `RELAY_QUEUE_BUDGET_BYTES` (relay-wide
budget for bytes held for receivers, LP queues plus unflushed WS send buffers across all
rooms, default 32 MiB; past it senders are backpressured), `ROOMS_MAX` (instance-wide cap on live rooms, `POST /api/rooms` answers 503 past it, default `5000`), `ROOMS_MAX_PER_CLIENT` (cap on live rooms per creator client key, an IPv4 or an IPv6 /64, `POST /api/rooms` answers 429 with `Retry-After: 60` past it, default `100`), `WEBSEND_ROOM_TTL_MS` /
`WEBSEND_ROOM_CLEANUP_INTERVAL_MS` (room TTL and cleanup-sweep interval in ms,
defaults 10 min / 1 min; mainly a test escape hatch), `TEST_DISABLE_RATE_LIMIT`
(test escape hatch), `BRANDING` (the instance display name shown on the landing
page, browser tab title, sidebar header and About modal, and used lowercased as
the default received-file name prefix; default `WebSend`, validated to 1-32 chars
of `[A-Za-z0-9 _-]` and aborting startup otherwise), and the receiver-only-auth
trio `AUTH_SCOPE`
(`both` default / `receiver`), `SENDER_PUBLIC_ORIGIN` (the open sender host,
surfaced to the receiver page as `senderOrigin`), and `AUTH_IDENTITY_HEADER`
(the proxy header the room-creation gate checks; see
[SSO](#sso)).

## Directory Structure

```
WebSend/
├── CLAUDE.md               # Project spec and instructions for AI-assisted development
├── TODO.md                 # Task tracking
├── README.md               # User-facing docs: features, security, deployment
├── deploy.sh               # Deployment script
│
├── docker/
│   ├── Dockerfile          # Node 26 Alpine image, non-root user, production build
│   ├── docker-compose.yml  # Service definition with security hardening (read-only FS,
│   │                       #   dropped capabilities, resource limits, health check).
│   │                       #   Defines four opt-in profiles selected via
│   │                       #   COMPOSE_PROFILES: `direct` (websend on 127.0.0.1:7395),
│   │                       #   `auth` (websend with no host port + oauth2-proxy on
│   │                       #   127.0.0.1:4180), `auth-split` (receiver-only SSO: open
│   │                       #   :7395 for the sender + oauth2-proxy for the receiver),
│   │                       #   `turn` (bundled coturn relay).
│   │                       #   Shared config lives in x-websend-* and x-oauth2-* YAML
│   │                       #   anchors; the direct/auth/auth-split websend variants all
│   │                       #   set container_name=websend so Compose enforces their
│   │                       #   mutual exclusion automatically.
│   └── env.example         # Documented env vars: COMPOSE_PROFILES, DOMAIN, ICE servers, TURN credentials, ALLOWED_FILE_TYPES, AUTH_SCOPE/SENDER_PUBLIC_ORIGIN
│
├── .githooks/pre-push      # check_js + npm test before every push (see Testing)
├── tools/
│   ├── check_js.py         # Unbound-name lint for browser JS (copy of neurarium's)
│   └── tour_walk.py        # Playwright walk of every guided tour (uv inline script, see Testing)
│
└── src/
    ├── cli/                # Optional Node CLI receiver (advanced; not for end users).
    │   ├── receive.js      # Pairs as a receiver from a terminal; drives a headless
    │   │                   #   Playwright Chromium (already a devDep) that loads the
    │   │                   #   production crypto.js + protocol.js + pairing.js from the
    │   │                   #   live server, so the wire protocol cannot drift. File
    │   │                   #   saves are bridged to Node via page.exposeFunction. No
    │   │                   #   interactive prompt: pairing binds automatically when
    │   │                   #   the sender's key-confirm opens. No new dependencies.
    │   ├── shim.js         # In-browser driver injected into the Playwright page;
    │   │                   #   runs the full receive flow and calls back into Node.
    │   │                   #   createSession() holds a receiver Pairing and gates
    │   │                   #   file-start/file-end/batch-end (and binary data) on
    │   │                   #   pairing.isBound(); unit-tested in cli-shim.test.mjs.
    │   └── README.md       # Usage doc
    │
    ├── server.js           # Express server: signaling API, ICE config, static serving,
    │                       #   serves vendored libs at /vendor/, /scribe/, /tessdata/.
    │                       #   Also exposes GET /send/:roomId and /receive/:roomId (reverse
    │                       #   invite) as pretty URLs for the invites. Startup banner prints the exact
    │                       #   STUN / TURN / TURNS URL list /api/config will hand out
    │                       #   (credentials masked) so missing TURNS_PORT is obvious
    ├── server-helpers.js   # Pure server-side helpers (origin parsing, rate-limit
    │                       #   sliding-window logic, TURN HMAC-SHA1 credential
    │                       #   derivation, clientIpKey: the per-client key, IPv4
    │                       #   as is, IPv4-mapped IPv6 as IPv4, other IPv6 as its
    │                       #   /64). Unit-tested
    ├── changelog-loader.js # Strict parser for changelog/<X.Y.Z>/changelog.md (EN bullet,
    │                       #   "fr:" twin on the next line, optional [sha, ...] commit
    │                       #   list, sections New features / Improvements / Bug fixes /
    │                       #   Security / Documentation). server.js loads it once at
    │                       #   startup for GET /api/changelog. Unit-tested
    ├── changelog/          # Release notes, one <X.Y.Z>/changelog.md per release
    │                       #   (1.0.0 to 6.0.0 backfilled from git history). Lives under
    │                       #   src/ because src/ is the docker build context.
    │                       #   test/unit/changelog.test.mjs fails if package.json's
    │                       #   version has no entry, so a bump needs its notes
    ├── healthcheck.js      # Tiny HTTP health probe used by the Dockerfile HEALTHCHECK
    ├── .dockerignore       # Deny-all allow-list of the docker build context: only the
    │                       #   paths the Dockerfile COPYs (add one there when adding a COPY)
    ├── package.json        # Runtime dep: express ^5. Dev deps: @playwright/test,
    │                       #   canvas, jsdom (used by unit / e2e tests only)
    ├── update-sri.js       # SRI hash generator for script/link integrity attributes:
    │                       #   recomputes SHA-384 for every js/* and css/* file and
    │                       #   patches the integrity="..." values in the HTML files.
    │                       #   First writes public/js/version.js from package.json
    │                       #   (so the stale-tab check always matches the release)
    ├── check-sri.js        # Verifier counterpart to update-sri.js: recomputes hashes
    │                       #   and fails CI / pre-push if any HTML integrity attribute
    │                       #   is stale
    ├── sri-hashes.json     # Generated SRI hashes (used by update-sri.js / check-sri.js)
    │
    └── public/             # Static frontend (vanilla HTML/CSS/JS, no build step)
        ├── index.html      # Landing page: "Receive" and "Send" buttons, About modal
        ├── receive.html    # Receiver flow: key generation, room creation, QR display,
        │                   #   WebRTC answer polling, decryption, image display,
        │                   #   perspective crop tool, Otsu B&W binarization,
        │                   #   PDF generation, export modal (ZIP/PDF/B&W/OCR).
        │                   #   Join mode (served at /receive/ROOM#SECRET:K, the
        │                   #   reverse invite of a camera-less PC): no QR, the page
        │                   #   JOINS the PC's room (Transport.createForSender) but
        │                   #   keeps pairing role 'receiver'; a drop rejoins the
        │                   #   same room (rejoinHostedRoom, bounded retries, stops
        │                   #   on RoomGoneError), "new pairing" goes to send.html
        │                   #   to scan the PC's new QR.
        ├── send.html       # Sender flow: QR scanning (jsQR), room joining, key exchange,
        │                   #   camera capture or file picker, encryption, chunked sending.
        │                   #   Reverse mode (#host-mode-btn, step-host): a PC without
        │                   #   camera hosts the room and shows a /receive/ QR
        │                   #   (qrcode.min.js) that the phone scans to RECEIVE; hidden
        │                   #   on the open host of a split-auth deploy (room creation
        │                   #   is gated there). When SenderCamera.hasCamera() finds no
        │                   #   camera, promoteHostMode() makes that button primary,
        │                   #   moves it above the (still usable) scan button and
        │                   #   swaps the subtitle to send.host.noCamera.
        │                   #   Scrubs the invite fragment (#SECRET:K) from the address bar
        │                   #   as soon as it is parsed (screen / share / bookmark hygiene;
        │                   #   it cannot erase the history entry, see Security §4).
        │                   #   showStep() hides the page header (#page-back-link,
        │                   #   #page-title) while step-camera is open: the capture
        │                   #   viewer is immersive and the step has its own Back/Done
        │                   #   buttons
        ├── manifest.json   # PWA manifest (installable as app on mobile)
        ├── service-worker.js # PWA service worker: network-first with cache fallback
        │                   #   for static assets; API calls bypass the cache. Because
        │                   #   the network is always tried first, a fresh deploy is
        │                   #   picked up automatically without any cache-name bump
        │
        ├── css/
        │   └── style.css   # All styles: light + dark theme tokens (--bg, --accent #8a5cf0
        │                   #   in both themes, ...; dark values as --d-* remapped by the OS
        │                   #   preference or data-theme; --on-fill is white text on accent
        │                   #   fills, --on-status the text on status fills, near-black in
        │                   #   dark), large touch targets for accessibility,
        │                   #   responsive layout, crop modal, logs panel; @font-face
        │                   #   for the vendored Atkinson Hyperlegible Next UI font
        │
        ├── js/
        │   ├── collections.js # Receive page "collections" (one per sender batch,
        │   │               #   shown as a Document N section). Owns the collections
        │   │               #   array, activeCollectionId, and DOM rendering / drag-
        │   │               #   and-drop wiring. New sections APPEND at the bottom
        │   │               #   (Document 1 stays on top) so visual order = arrival
        │   │               #   order = export order; image badges renumber
        │   │               #   top-to-bottom (#1 first) on every move/reorder.
        │   │               #   Cross-page state injected via
        │   │               #   Collections.attach({...}). discardIfEmpty(id) drops a
        │   │               #   collection that never received an image, called on
        │   │               #   batch-end so a sender batch that failed before any
        │   │               #   file arrived leaves no blank Document N behind.
        │   │               #   The drag-and-drop "＋ New Document" zone is re-appended
        │   │               #   at the very bottom on every drag (sections created
        │   │               #   since the last drag would otherwise sit below it),
        │   │               #   and dropping on it creates document n+1 WITHOUT
        │   │               #   stealing activeCollectionId, so photos still arriving
        │   │               #   in the ongoing batch keep landing in their own
        │   │               #   collection. Exposes window.Collections
        │   ├── crypto.js   # Hybrid key exchange (ECDH P-384 via Web Crypto + ML-KEM-1024
        │   │               #   via the vendored noble-ml-kem1024.js, suite P384+MLKEM1024)
        │   │               #   + AES-GCM-256. generateKeyPair / exportReceiverShare build the
        │   │               #   receiver's 1665 B share (point || ML-KEM ek); senderSession
        │   │               #   encapsulates to it and returns the sender's share (point ||
        │   │               #   ML-KEM ct); receiverSession decapsulates. decodeKeyShare
        │   │               #   validates a share's shape before any WebCrypto / ML-KEM call.
        │   │               #   deriveSessionKeys turns ECDH bits || ML-KEM secret into an
        │   │               #   HKDF master (K in the salt, suite id + SHA-256 transcript of
        │   │               #   both shares in the info) so each file gets its own subkey
        │   │               #   (deriveFileKey on a random 16 B salt), and returns
        │   │               #   sealKeyConfirm/openKeyConfirm for the encrypted key-confirm
        │   │               #   (MITM detection, see Security §4). sealSegment/openSegment
        │   │               #   implement the STREAM-style chunked AEAD (counter nonce + final
        │   │               #   flag); composite-hash helpers digest per-segment plaintexts
        │   │               #   into the file identity hash. generateQrSecret/isQrSecret
        │   │               #   handle the 32 B QR secret K.
        │   ├── protocol.js # Data-channel message schemas, validation, and builders.
        │   │               #   Exposes window.Protocol.validate(msg) → {ok,error} and
        │   │               #   Protocol.build.* typed builder functions (one per wire
        │   │               #   message type). Every builder stamps protocolVersion:4
        │   │               #   (PROTOCOL_VERSION; isCompatibleVersion rejects any other
        │   │               #   value, surfaced as a "reload the page" error). Includes
        │   │               #   the key-confirm {ct} message.
        │   │               #   v2 chunked-transfer messages: file-start {v:2, segSize,
        │   │               #   segCount, salt}, segment-nack {seq}, segment-rewind
        │   │               #   {seq, salt}, file-resume-offer {nextSeq},
        │   │               #   file-resume-ack {nextSeq, salt}. Bounded validation
        │   │               #   (segCount <= MAX_SEG_COUNT derived from the 4 GiB
        │   │               #   MAX_FILE_SIZE, 16 B salts, seq ranges) so a hostile
        │   │               #   peer cannot trigger huge allocations.
        │   │               #   Must be loaded before webrtc.js
        │   ├── pairing.js  # Pairing state machine shared by receive.html, the sender
        │   │               #   (sender-connect.js) and the CLI shim. acceptPeerKey
        │   │               #   derives the session keys (hybrid ECDH + ML-KEM + K + both key shares)
        │   │               #   and returns our key-confirm; handleKeyConfirm binds the
        │   │               #   session only when the peer's confirm opens (30 s
        │   │               #   timeout). getSessionKeys() returns null until bound, so
        │   │               #   "bound" is the single gate for decrypting / sending.
        │   │               #   A different peer key drops the binding synchronously
        │   │               #   and forces a fresh key-confirm. Exposes window.Pairing
        │   │               #   (frozen)
        │   ├── webrtc.js   # WebRTC peer connection management: room creation/joining,
        │   │               #   SDP offer/answer exchange via server API, trickle ICE
        │   │               #   candidate relay, data channel setup, chunked file transfer,
        │   │               #   connection type detection (direct vs TURN relay).
        │   │               #   Receive state machine (file-start/binary/file-end/file-ack/
        │   │               #   file-nack assembly + anti-DoS bounds) is delegated to
        │   │               #   transport-assembler.js so WS, LP, and WebRTC share one
        │   │               #   implementation.
        │   │               #   Validates all inbound/outbound JSON messages via Protocol.
        │   │               #   Diagnostics: onicecandidateerror maps errorCode to a
        │   │               #   cause hint per STUN/TURN/TURNS server (401 = coturn auth,
        │   │               #   701 = DNS, >=700 = network/TLS); _logConnectionFailure
        │   │               #   splits STUN/TURN/TURNS counts, buckets local relay
        │   │               #   candidates by relayProtocol (udp/tcp/tls), and dumps
        │   │               #   every candidate-pair with reqSent/respRcvd/RTT.
        │   │               #   diagnoseIceServers({force:true}) runs per-server
        │   │               #   reachability probes even outside DEV mode on failure.
        │   │               #   Disconnect handling is visibility-aware
        │   │               #   (_scheduleDisconnectGrace): a "disconnected" ICE
        │   │               #   state fires whenever the page is backgrounded
        │   │               #   (native file/photo picker, app switch), so while
        │   │               #   document.hidden the terminal teardown is deferred
        │   │               #   and a one-shot visibilitychange listener is armed;
        │   │               #   the 5s recovery grace only starts once the page is
        │   │               #   visible again, letting ICE self-heal on resume
        │   │               #   instead of tearing the pairing down mid-picker.
        │   ├── transport.js # RacingTransport: races WebRTC against the HTTP-relay
        │   │               #   transports under one duck-typed Transport surface
        │   │               #   (init/createRoom/joinRoom/sendMessage/sendFile +
        │   │               #   onConnected/onDisconnected/onMessage callbacks) so
        │   │               #   receive.html and sender-connect.js never branch on
        │   │               #   transport type. WebRTC is preferred via a
        │   │               #   RACE_GRACE_MS (10 s) window; the loser is closed when
        │   │               #   a winner locks in. Reconnect loop with cap-5 s backoff
        │   │               #   re-claims a fresh slot forever on a transient drop.
        │   │               #   Inbound messages that arrive on an inner BEFORE a
        │   │               #   winner is locked are buffered per-inner (bounded by
        │   │               #   MAX_PENDING_MSGS) and replayed in _lockWinner once
        │   │               #   that inner wins (losers' queues discarded). Without
        │   │               #   this the peer's once-sent public-key could land in
        │   │               #   the ~1-RTT gap before the winner locked and be
        │   │               #   silently dropped, hanging the ECDH handshake so the
        │   │               #   key-confirm never happened and pairing never bound. The receiver also
        │   │               #   re-sends its public-key (startPublicKeyResend, ~2 s x5)
        │   │               #   until sender-public-key arrives, as belt-and-braces
        │   │               #   for the winner-divergence variant
        │   ├── transport-assembler.js # PayloadAssembler: shared, crypto-free
        │   │               #   streaming record parser for the v2 binary plane
        │   │               #   ([4B seq][4B ctLen][ct] records that may span
        │   │               #   transport chunks; at most one bounded partial record
        │   │               #   buffered) plus control-plane handling (file-ack /
        │   │               #   file-nack / segment-nack waiters) and anti-DoS bounds
        │   │               #   (MAX_TOTAL_SESSION_BYTES, MAX_CONTROL_MSG_BYTES,
        │   │               #   record ctLen bounds, seq monotonicity). Emits
        │   │               #   {type:'file-segment', seq, ct} upward; decryption
        │   │               #   happens in receive-flow.js behind the pairing
        │   │               #   (key-confirm) gate. resetParser() clears the partial buffer on
        │   │               #   reconnect/rewind; armV2Parser() on a resume seeds the
        │   │               #   wire-byte progress counter with the per-record estimate
        │   │               #   for the already-delivered prefix so byte-based ETA stays
        │   │               #   absolute across reconnects. Operates on a host instance
        │   │               #   (the transport itself) so WebRTC, WS, and LP share
        │   │               #   one implementation instead of three copies that can
        │   │               #   drift. Exposes window.PayloadAssembler
        │   ├── ws-transport.js # HTTP-relay fallback transport over WebSocket
        │   │               #   (/api/rooms/:id/relay). Distinguishes transient close
        │   │               #   (onTransientDisconnect) from explicit teardown so the
        │   │               #   RacingTransport can reconnect mid-transfer without
        │   │               #   re-doing the ECDH handshake. relay-hello handshake
        │   │               #   on top of the wire gates onConnected on both peers
        │   │               #   actually joining the slot. Receive state via
        │   │               #   PayloadAssembler. Payloads remain end-to-end
        │   │               #   encrypted; the relay forwards opaque bytes only
        │   ├── lp-transport.js # HTTP-relay fallback transport over pure HTTPS
        │   │               #   POST/GET (/relay/handshake, /relay/up, /relay/down,
        │   │               #   /relay/close) for corporate proxies that strip WS.
        │   │               #   Wire format identical to ws-transport.js. The
        │   │               #   per-slot token returned by /handshake authenticates
        │   │               #   subsequent up/down calls in addition to the room
        │   │               #   secret. 300 KiB CHUNK_SIZE (vs. 16 KiB on WS/WebRTC,
        │   │               #   under the server's 320kb frame body limit) because
        │   │               #   every chunk is a full HTTPS round-trip, paced at a
        │   │               #   50 ms minimum gap (~6 MB/s) so a corp proxy in
        │   │               #   front of us cannot trip us with its own bucket;
        │   │               #   honours Retry-After on 429. ALL /relay/up POSTs
        │   │               #   (control + binary) ride one FIFO promise chain so
        │   │               #   in-band ordering holds (segment-rewind must arrive
        │   │               #   before the records resent under its salt). Same DoS
        │   │               #   bounds and PayloadAssembler reuse as ws-transport.js
        │   ├── logger.js   # In-memory log buffer with UI panel (slide-up overlay).
        │   │               #   Supports info/success/warn/error/debug levels.
        │   │               #   DEV mode (toggled via server config) enables verbose output
        │   ├── i18n.js     # Internationalization: English + French. Detects browser locale (first supported entry of navigator.languages),
        │   │               #   applies translations via data-i18n (textContent) plus
        │   │               #   data-i18n-placeholder / -title / -aria-label / -alt attributes.
        │   │               #   Assigns window.i18n so window.i18n-guarded callers
        │   │               #   (crop-modal.js, sidebar.js) can re-apply translations / set brand.
        │   │               #   Owns the instance brand: t() substitutes {brand} in every
        │   │               #   string (default "WebSend"); setBrand() (called from
        │   │               #   updateDevBadge after /api/config) re-renders the headings,
        │   │               #   tab title and About title, toggles the #about-instance-line,
        │   │               #   and exposes getBrandSlug() for the default filename prefix
        │   ├── crop-modal.js # Shared perspective-crop modal (injects its own DOM).
        │   │               #   Exposes window.CropModal.open({ sourceBlob, initialCorners,
        │   │               #   detectCorners, onApply, onCancel }); used by both send.html
        │   │               #   and receive.html so the ~450 LOC crop logic is not duplicated
        │   ├── doc-detect.js # Pure-JS document edge detection: downscale → grayscale
        │   │               #   → blur → Sobel → Otsu → two foreground masks (border
        │   │               #   flood-fill + brightness Otsu). Each mask is CLEANED with a
        │   │               #   morphological opening (erode→dilate, severing the thin
        │   │               #   tendrils that fuse the page to background texture) and
        │   │               #   reduced to its largest connected component, so the page is
        │   │               #   the sole blob and its hull no longer blows out to the image
        │   │               #   corners. Per contour it generates 3 candidate quads in
        │   │               #   parallel (Douglas-Peucker on the raw contour, DP on the
        │   │               #   convex hull, min-area rotated rectangle via rotating
        │   │               #   calipers) and scores each by **perimeter edge alignment**
        │   │               #   against the Sobel edge map AND **coverage** of the union
        │   │               #   page mask (so a brightness blob truncated by an on-page
        │   │               #   shadow can't win by collapsing a corner inward). Sides are
        │   │               #   then snapped to the strongest local edge. Corners are
        │   │               #   emitted in a consistent CW order (TL→TR→BR→BL) and
        │   │               #   segmentation is hardened against degenerate contours.
        │   │               #   Used by the sender camera live overlay, the auto-crop on
        │   │               #   capture (re-run at full resolution on the still), and the
        │   │               #   crop modal's auto-corner-detection on both pages via
        │   │               #   detectFromImage(imgEl). Exposes DocDetect
        │   ├── image-transforms.js # Shared image-transform utilities (applyOtsu,
        │   │               #   perspectiveTransform, distance, rotateImage, flipImage,
        │   │               #   binarize, cropPerspective). applyOtsu is global Otsu
        │   │               #   plus a coarse adaptive shadow correction: 4x4 chunk
        │   │               #   means lower the local threshold (never raise it) in
        │   │               #   chunks darker than the global threshold, bilinear-
        │   │               #   interpolated per pixel, so shadows/dark surround tone
        │   │               #   down instead of binarizing to solid black. applyOp(input, transform) and
        │   │               #   applyOps(input, ops) are the single source of truth for the
        │   │               #   op vocabulary (rotateCW/flipH/bw/crop), shared by the sender
        │   │               #   gallery and the receiver replay handler so the switch isn't
        │   │               #   duplicated. All transform results go through a central
        │   │               #   toBlob() normalizer. Exposes window.ImageTransforms
        │   ├── ocr-rescale.js # Pure helper: rescales scribe-OCR coordinates from the
        │   │               #   downscaled OCR-input dims back to the original image dims.
        │   │               #   Used by both the cached-assembly path and the on-demand
        │   │               #   fallback in receive.html (single source of truth)
        │   ├── pdf-builder.js # Hand-rolled minimal PDF 1.4 builder. Exposes
        │   │               #   window.PdfBuilder.buildPdf(images) — one page per JPEG,
        │   │               #   page sized exactly to the image. Extracted from receive.html
        │   │               #   so the byte-level xref/trailer logic can be unit-tested
        │   ├── scribe-handle.js # Single owner of the scribe.js API. Loads and configures
        │   │               #   the module once (self-hosted /tessdata langPath, invisible
        │   │               #   text layer). A ScribeHandle wraps one ScribeDoc: import /
        │   │               #   recognize / export, `doc` for per-page OCR state,
        │   │               #   setPageImage() (swap in the original-quality image),
        │   │               #   reset()/dispose(). Static renderPdfPages() rasterizes a
        │   │               #   PDF with a throwaway ScribeDoc. Used for preloaded,
        │   │               #   background-queue, per-export and per-PDF scribe lifecycles
        │   ├── segment-stream.js # v2 chunked-file streaming, loaded on both
        │   │               #   pages. createSender turns a Blob into sealed wire
        │   │               #   records one segment at a time (blob.slice, constant
        │   │               #   memory, per-segment gzip when it shrinks, final-
        │   │               #   segment padding); createReceiver verifies records in
        │   │               #   order and accumulates plaintext as Blob parts.
        │   │               #   transfer() drives a sender over any transport's io
        │   │               #   primitives and owns the segment-nack → rewind →
        │   │               #   resend retry tail (budget 3) so the three transports
        │   │               #   share one state machine. Any rewind re-keys with a
        │   │               #   fresh salt. Exposes window.SegmentStream
        │   ├── receive-flow.js # Decrypt-and-display pipeline for incoming v2
        │   │               #   chunked transfers: handleFileStart/handleFileSegment/
        │   │               #   handleFileEnd own the SegmentReceiver lifecycle (all
        │   │               #   decryption behind receive.html's pairing gate),
        │   │               #   the segment-nack/rewind retry state (budget 3, then
        │   │               #   file-nack), reconnect resume state, and the display
        │   │               #   flow (addNewReceivedImage / applyImageReplacement).
        │   │               #   Files above the 64 MiB materialize threshold stay
        │   │               #   Blob-backed and present as plain downloads. Cross-page
        │   │               #   state (sessionKeys, receivedImages, pendingReplaceHash,
        │   │               #   …) passed via ReceiveFlow.attach({...}). Exposes
        │   │               #   window.ReceiveFlow
        │   ├── receive-export.js # Export pipeline for the receive page: ZIP,
        │   │               #   plain PDF (via pdf-builder.js), OCR PDF (scribe.js
        │   │               #   with cached/fallback paths), and the per-card
        │   │               #   PDF→images / PDF→OCR actions (scribe PDF renderer). Owns the
        │   │               #   export modal wiring (including the editable download
        │   │               #   filename field: prefilled with the default, tracks
        │   │               #   format/OCR changes while untouched, keeps a typed
        │   │               #   base and only adopts the new extension) and the
        │   │               #   preloaded client-zip and scribe handles; bridges
        │   │               #   scribePreloaded to bg-ocr.js. Exposes window.ReceiveExport
        │   ├── bg-ocr.js   # Background OCR queue for the receive page. Walks
        │   │               #   receivedImages one at a time, downscales to <=2000px,
        │   │               #   runs scribe.js OCR, caches the page data on the image
        │   │               #   for later cached-assembly into a searchable PDF. Renders
        │   │               #   the OCR ⏳ / OCR… / OCR ✓ status badge on each card.
        │   │               #   Each queued image gets img.pendingOcr awaited by exporters.
        │   │               #   Exposes window.BgOcr (queue/cancel/waitFor/refreshBadge/
        │   │               #   isQueued/isProcessing/takeScribeIfIdle/reset)
        │   ├── eruda-loader.js # Shared on-demand loader for the vendored eruda
        │   │               #   mobile devtools console. Defines window.loadEruda
        │   │               #   (used by sidebar.js's 5-tap gesture and the DEV-mode
        │   │               #   bootstrap in send/receive) and auto-loads eruda when
        │   │               #   the URL contains ?debug=1 OR a sticky localStorage flag
        │   │               #   ("eruda-persist") is set (persists across reloads once
        │   │               #   eruda has been opened; clear with ?debug=0).
        │   │               #   Loaded by index/send/receive
        │   ├── peer-ui.js  # Shared sidebar helpers (onConnectionTypeDetected,
        │   │               #   showVerifiedInSidebar; re-exports loadEruda from
        │   │               #   eruda-loader) used identically by send.html and
        │   │               #   receive.html. Exposes window.PeerUI
        │   ├── host-connect.js # Signaling-HOST helpers shared by every page that
        │   │               #   creates a room and shows an invite QR: wire (copy
        │   │               #   known rtc callbacks), publishOffer (new room or
        │   │               #   same-room re-offer), awaitJoiner (RoomGone vs other
        │   │               #   errors), buildInviteUrl (/send/ or /receive/ +
        │   │               #   #secret:K), renderInvite (QR canvas + copy link),
        │   │               #   sendWithRetry (backoff on a not-yet-open channel,
        │   │               #   also used by sender-connect.js). Exposes
        │   │               #   window.HostConnect. Never logs K or the fragment
        │   ├── receive-card.js # Builds the per-file card DOM (image / pdf / other)
        │   │               #   shown in the receiver's gallery. Pure DOM construction
        │   │               #   via createElement + textContent so peer-controlled
        │   │               #   filenames cannot execute. Exposes
        │   │               #   window.ReceiveCard.renderCard(opts) → HTMLElement.
        │   │               #   Caller (receive.html#addReceivedFile) owns parent
        │   │               #   lookup, appendChild, drag-event setup
        │   ├── sender-connect.js # Sender connection lifecycle: WebRTC state callbacks,
        │   │               #   ECDH key exchange + key-confirm via a sender Pairing,
        │   │               #   reconnect-after-disconnect, transform-nack retry, and
        │   │               #   the inbound message dispatcher. Owns rtc/keyPair/
        │   │               #   pairing. Exposes window.SenderConnect (frozen) with
        │   │               #   getRtc / getSessionKeys (null until bound) / isVerified
        │   │               #   (= pairing bound) consumed by the other modules. The
        │   │               #   receiver's `ready` is deferred until the pairing binds.
        │   │               #   On recovery (state back to 'connected', relay
        │   │               #   onReconnected, or a re-key that re-binds) it removes
        │   │               #   the stale back-to-scan retry button, restores the
        │   │               #   capture step if the UI was stuck on step-connecting,
        │   │               #   and kicks SenderSend.drain(); reconnect() preserves
        │   │               #   the send queue via SenderSend.resetForReconnect().
        │   │               #   host() is reverse mode: same pairing role ('sender'),
        │   │               #   but this page is the signaling HOST (createForReceiver
        │   │               #   + HostConnect.publishOffer). The invite URL goes to
        │   │               #   deps.onInviteReady; on a phone drop or failure it
        │   │               #   re-offers on the SAME room with the same K (QR stays
        │   │               #   valid) and calls deps.onShowInvite instead of sending
        │   │               #   the user back to scanning; join() leaves host mode
        │   ├── sender-camera.js # Sender camera concerns: hasCamera() probe
        │   │               #   (enumerateDevices, works without permission; no
        │   │               #   'videoinput' or no API means no camera, an error
        │   │               #   assumes one), QR scanner, photo-capture
        │   │               #   camera, flash/torch + ImageCapture fallback, live
        │   │               #   document-corner detection overlay, pinch-to-zoom,
        │   │               #   per-frame capture. Capture stream is QHD (2560x1440
        │   │               #   ideal, ~309 DPI on a full A4, the OCR sweet spot) not
        │   │               #   4K, so the per-tap draw+JPEG encode stays cheap.
        │   │               #   capturePhoto() paints the shutter flash before the
        │   │               #   encode (immediate tap feedback) and self-debounces via
        │   │               #   a `capturing` flag so a laggy encode can't be turned
        │   │               #   into duplicate photos by impatient re-taps.
        │   │               #   isDetectEnabled() lets send.html
        │   │               #   decide whether to auto-crop a capture, and
        │   │               #   consumeDetectedCorners() hands off the last live
        │   │               #   overlay quad as a fallback. Exposes window.SenderCamera
        │   ├── qr-parse.js # Pure parsing helper for invite URLs (scanned, pasted,
        │   │               #   or the page's own URL), shared by send.html and
        │   │               #   receive.html, unit-tested without WebRTC / camera.
        │   │               #   consumePageInvite(page) parses the page's own
        │   │               #   /PAGE/ROOM#... URL and scrubs the fragment from the
        │   │               #   address bar; errorMessage(r, i18n, logger) maps a
        │   │               #   failure reason to its send.invalidQR.* message.
        │   │               #   QrParse.parseInvite(data, currentOrigin) returns
        │   │               #   {ok,page,roomId,secret,qrSecret} or {ok:false,reason:...}.
        │   │               #   page is 'send' (normal /send/ invite) or 'receive'
        │   │               #   (reverse /receive/ invite shown by a camera-less PC;
        │   │               #   send.html's scanner navigates to it).
        │   │               #   A link without the QR secret K (pre-v2 QR) or with a
        │   │               #   K of the wrong length (e.g. a pre-v3 16-byte K) is
        │   │               #   refused with reason 'outdated-link' and a clear
        │   │               #   message. K's format is checked by
        │   │               #   WebSendCrypto.isQrSecret (crypto.js loads first).
        │   │               #   Foreign-origin URLs (a phishing QR pointing at
        │   │               #   attacker.example) are rejected; bare relative paths
        │   │               #   for manual entry still work; secret length is
        │   │               #   bounded so a crafted QR cannot smuggle CR/LF or
        │   │               #   oversized junk into the X-Room-Secret header
        │   ├── sender-send.js # Sender outgoing photo queue: enqueue, serial drain,
        │   │               #   encryption + transmit (sendOnePhoto), per-photo
        │   │               #   gallery status updates, sticky progress banner, and
        │   │               #   deferred batch-start/batch-end signals. The drain loop
        │   │               #   pauses (queue intact) while the pairing is not bound,
        │   │               #   so files picked while the connection is down are sent
        │   │               #   after the reconnect instead of refused;
        │   │               #   resetForReconnect() keeps queued blobs across a full
        │   │               #   reconnect, dropping only their session-bound
        │   │               #   SegmentSenders. markGalleryPhotoSent() also converges
        │   │               #   the receiver at send completion: rotate/flip/B&W applied
        │   │               #   while the photo was still queued or in flight only live
        │   │               #   in photo.transforms, so the pending ops are replayed via
        │   │               #   transform-image against the just-acked hash. Exposes
        │   │               #   window.SenderSend
        │   ├── changelog.js # "What's new" popup (window.changelog): open(since) renders
        │   │               #   GET /api/changelog in a modal reusing the About modal styles
        │   │               #   (textContent only, commit links to GitHub, EN or FR per locale).
        │   │               #   maybeAutoOpen(version), called from index.html after
        │   │               #   /api/config: first visit stores websend.changelogSeen
        │   │               #   silently, a newer version opens the notes since the stored one
        │   │               #   (skipped while window.__TOUR_ACTIVE__). Also opened by the
        │   │               #   sidebar "What's new" action on every page
        │   ├── error-banner.js # Red error banners (classic script loaded right after theme.js):
        │   │               #   window.showBanner(msg, {kind, action}) / showErrorBanner(msg).
        │   │               #   Catches uncaught errors, unhandled rejections and failed
        │   │               #   same-origin <script>/<link> loads; ignores ResizeObserver
        │   │               #   noise, AbortError and third-party / image failures. Repeats
        │   │               #   collapse into one banner with a (×N) counter, max 6 banners
        │   ├── sidebar.js # Shared sidebar (kebab button, day/night toggle button, overlay, language selector,
        │   │               #   connection info, logs / what's new / about actions, DEV badge, app version)
        │   │               #   used by index/receive/send. Exposes buildSidebar(),
        │   │               #   initSidebar(), updateDevBadge() (also on window) so each
        │   │               #   page only wires once. updateDevBadge() accepts the full
        │   │               #   /api/config object, fills the sidebar version line and every
        │   │               #   [data-app-version] (the landing byline "v6.x · by Olivier Cornelis"), and
        │   │               #   applies the instance brand via i18n.setBrand(config.branding).
        │   │               #   In DEV mode it shows the maintenance banner, turning
        │   │               #   config.serverStartedAt into a "restarted X hours/days ago"
        │   │               #   notice (via formatStartAge) so users know the instance was
        │   │               #   recently restarted and may be temporarily broken. The
        │   │               #   banner is only shown for restarts younger than 1 hour
        │   │               #   (shouldShowMaintenanceBanner / MAINTENANCE_BANNER_MAX_AGE_MS);
        │   │               #   a long-running DEV instance shows the DEV badge but no
        │   │               #   banner. A missing serverStartedAt fails open (banner shown)
        │   ├── theme.js   # Day / night theme (classic sync script in <head>, before first paint):
        │   │               #   stored choice (localStorage websend.theme) else prefers-color-scheme,
        │   │               #   sets data-theme + meta theme-color, flips on any [data-theme-toggle].
        │   │               #   Copy of psymap's web/theme.js with another storage key.
        │   ├── tour.js    # Guided tour engine (classic script): window.Tour.start(steps,
        │   │               #   {labels, alive, onEnd}). Dimmed ring around the target, a
        │   │               #   bubble with Back / Skip / Next, skips steps whose target is
        │   │               #   hidden, interactive steps wait for a real click on the target
        │   │               #   (shields block everything else), Esc skips, the ring follows
        │   │               #   moving targets for 800 ms after each step. Stops by itself when
        │   │               #   alive() turns false (page changed screen) or the target vanishes.
        │   │               #   Sets window.__TOUR_ACTIVE__ so the changelog popup and the
        │   │               #   update check stay quiet while it runs
        │   ├── tour-steps.js # WebSend tours per page (landing, send scan screen, receive QR
        │   │               #   screen) as window.WebSendTour. Auto-starts once per page
        │   │               #   (localStorage websend.tourSeen.<page>), never on invite links
        │   │               #   (/send/ROOM, /receive/ROOM) or once the page left its first
        │   │               #   screen; an invite arrival also suppresses auto-tours for the
        │   │               #   rest of the tab session (sessionStorage websend.tourSuppress)
        │   │               #   so the tutorial cannot pop up mid-session on a page reached
        │   │               #   afterwards (Back link from the camera view). ?tour=1 forces
        │   │               #   it. Replayed from the sidebar and the About modal.
        │   │               #   Emits tour-start / tour-end umami events
        │   ├── track.js   # Guarded umami events: window.trackEvent(name, data) is a no-op
        │   │               #   unless the server injected the tracker. Delegated click
        │   │               #   tracking labels buttons by data-track / id / aria-label only
        │   │               #   (never text or href: received files carry user file names),
        │   │               #   trailing indices stripped. Semantic events: pair {role},
        │   │               #   photo-sent (sender-send.js)
        │   ├── update-check.js # Stale-tab check: fetches /js/version.js (no-store) on load,
        │   │               #   when the tab becomes visible again, on bfcache restore and on
        │   │               #   `online`, and compares it with window.__APP_VERSION__. The
        │   │               #   landing page (script tag with data-auto-reload) reloads once
        │   │               #   per new version (sessionStorage websend.updateTried, retried
        │   │               #   after 10 min or when back online); send / receive never reload
        │   │               #   by themselves (a transfer may be running), they show one
        │   │               #   Reload banner. Skipped while window.__TOUR_ACTIVE__
        │   ├── version.js # Generated by update-sri.js: window.__APP_VERSION__ = '<package.json version>'
        │   ├── transfer-stats.js # Pure helpers to format transfer progress (rate,
        │   │               #   percent, ETA) into "42%  1.2 MB/s  14s" labels, plus
        │   │               #   createRateTracker(), the attempt-local rate tracker both
        │   │               #   pages share: it rebases on backward progress jumps
        │   │               #   (segment rewind / parser re-arm) and on stalls > 3 s
        │   │               #   (reconnect, backpressure), so a resumed transfer shows
        │   │               #   the same rate on sender and receiver instead of the
        │   │               #   sender inflating (full byte credit over a fresh clock)
        │   │               #   while the receiver deflates (restarted byte counter over
        │   │               #   the original clock). Used by both send.html and
        │   │               #   receive.html
        │   ├── transform-replay.js # Receiver-side handler for `transform-image`
        │   │               #   messages: looks up image by oldHash, replays the transform
        │   │               #   list against stored originalData via ImageTransforms.applyOps,
        │   │               #   swaps the card blob URL, restarts BgOcr, and clears the
        │   │               #   card's lastCropCorners (the remembered crop handles no
        │   │               #   longer match the new pixels). Sends `transform-nack` on
        │   │               #   failure. State injected via attach(). Exposes
        │   │               #   window.TransformReplay
        │   ├── wake-lock.js # Shared Screen Wake Lock manager (acquire/release +
        │   │               #   re-acquisition after visibilitychange). Used by both
        │   │               #   send.html and receive.html to keep the screen on during
        │   │               #   active transfers. Exposes wakeLockMgr
        │   ├── sender-gallery.js # Genius-Scan-like gallery for the sender page.
        │   │               #   Owns galleryPhotos state, thumbnail grid, per-photo
        │   │               #   edit (rotate/flip/BW/crop), drag-and-drop reorder,
        │   │               #   and batch finalization. Each photo keeps a pristine
        │   │               #   originalBlob (the full image) as the crop source plus
        │   │               #   its last cropCorners; applyCropResult crops from the
        │   │               #   full image, bakes the non-BW post-crop transforms into
        │   │               #   the re-sent bytes and RE-SENDS the whole image
        │   │               #   (replace-image, or SenderSend.updateQueuedBlob if still
        │   │               #   queued) rather than a transform-image, because the
        │   │               #   receiver only ever holds the cropped pixels. B&W ops are
        │   │               #   NOT baked (binarization is destructive): they stay in
        │   │               #   photo.transforms as replay ops on the baked baseline,
        │   │               #   with preBWBlob as the undo baseline; rotate/flip keep
        │   │               #   preBWBlob in sync (they commute with binarization) and
        │   │               #   B&W cancel removes the bw op wherever it sits in the
        │   │               #   list. Cross-page state injected via
        │   │               #   Gallery.attach({...}). Exposes window.Gallery
        │   ├── qrcode.min.js # QR code generator library (vendored, used by receiver)
        │   ├── noble-ml-kem1024.js # @noble/post-quantum ML-KEM-1024 only (vendored esbuild IIFE,
        │   │               #   loaded before crypto.js on both pages and in the CLI shim).
        │   │               #   Exposes a frozen window.NobleMlKem {ml_kem1024: {keygen,
        │   │               #   encapsulate, decapsulate, lengths}}
        │   └── jsqr.min.js # QR code scanner library (vendored, used by sender)
        │
        ├── vendor/             # Vendored third-party libraries (committed to repo)
        │   ├── client-zip.js   # ZIP generator (ESM, ~6KB, preloaded in background)
        │   ├── scribe.js-ocr/  # OCR engine (AGPL-3.0): scribe.js + Tesseract WASM,
        │   │                   #   fonts, own PDF parser/renderer; preloaded in background.
        │   │                   #   The npm tarball minus what WebSend never loads (cli/,
        │   │                   #   docs/, examples/, mcp/, scribe-ui/, the demo index.html),
        │   │                   #   so those are not served under /scribe/. scrollview-web/
        │   │                   #   must stay: recognizeConvert.js imports it lazily
        │   ├── atkinson-hyperlegible-next/ # UI font (OFL-1.1, @fontsource-variable):
        │   │                   #   variable-weight woff2, Latin + Latin Extended only
        │   ├── tessdata/       # Tesseract language models (eng + fra .traineddata),
        │   │                   #   served locally to avoid CDN dependency
        │   └── eruda/          # Mobile devtools console (loaded in DEV mode, via
        │                       #   5-tap on the DEV badge, or by appending ?debug=1
        │                       #   to any page URL — served locally, no CDN)
        │
        └── icons/
            ├── icon.svg     # Master vector icon (used as favicon and sidebar brand)
            ├── icon-192.png # PWA icon (192x192)
            └── icon-512.png # PWA icon (512x512)
```

## Data Flow

```
  Receiver (computer)                    Server                     Sender (phone)
  ─────────────────                    ────────                   ───────────────
  1. Generate P-384 + ML-KEM key pair
  2. POST /api/rooms ───────────────▶ Create room ◀─────────────── (scans QR later)
     ◀── roomId + secret + hostSecret
  3. Create WebRTC offer
  4. POST /api/rooms/:id/offer ─────▶ Store SDP offer
     (posted immediately, trickle
      ICE, no gathering wait)
  5. Generate QR secret K (32 B)
     Display QR code
     (URL with roomId + secret + K in
      hash fragment, never sent to the
      server; the room is already
      joinable at this point)
                                                                  6. Scan QR code
                                                                  7. GET /api/rooms/:id/offer
                                                                     (polls briefly if the
                                                                      offer isn't stored yet)
                                                                     ◀── SDP offer ──────────
                                                                  8. Create WebRTC answer
                                                                  9. POST /api/rooms/:id/answer
                                                                     (also posted immediately)
  10. GET /api/rooms/:id/answer ────▶ Relay SDP answer ──────────
      (long-polling)
      ◀── SDP answer ──────────────
                                      Trickle ICE: candidates are
                                      relayed via /api/rooms/:id/ice/*
                                      as they are gathered (this is the
                                      primary candidate exchange; the
                                      SDPs carry few or none embedded)

  ════════════ WebRTC P2P data channel established ════════════

  11. Send key share (P-384 + ek)──────────────────────────────────▶ 12. Derive session keys
                                                                     (ECDH + ML-KEM + K + shares)
  ◀──────────────────────────────── Send key share back (P-384 + ML-KEM ct)
                                                  + key-confirm (sender-to-receiver)
  13. Derive the same session keys
  14. Send key-confirm (receiver-to-sender) ────────────────────▶
  15. Each side opens the peer's key-confirm:
      opens → pairing bound ("Pairing confirmed"), receiver sends ready
      fails / 30 s timeout → pairing aborted, no file accepted

  ◀──────────────────────────────────── Seal file as chunked AEAD records
                                        (per-file subkey, 256 KiB segments)
                                        Send records via data channel chunks
  16. Verify each record as it arrives
      (bad/missing record → segment-nack,
       sender rewinds + re-keys + resends)
      Display, offer download
      Send file-ack {composite hash} ─────────────────────────────────▶
                                                                       17. Compare composite hashes
                                                                           Match → "Verified!", clear photo
                                                                           Mismatch → error, offer retry
```

### v2 chunked wire format (STREAM construction)

Since v4.6.0 a file travels as independently authenticated AEAD records
instead of one whole-file AES-GCM message, so the relay path never has to be
trusted for integrity, a corrupted or dropped record is detected and retried
at segment granularity, and both sides run in near-constant memory (raising
the file cap to 4 GiB).

- **Key schedule**: `deriveSessionKeys` derives a 256-bit HKDF master key from the P-384 ECDH bits, the ML-KEM-1024 shared secret, the QR secret K and both key shares (exact inputs in Security §4). Per file the sender draws a random 16 B `fileSalt` and derives a non-extractable AES-GCM-256 `fileKey` = HKDF(master, salt = fileSalt, `info="WebSend-v4|segment|sender-to-receiver"`). The salt travels in plaintext in `file-start`; without the master key it is useless to an observer.
- **Wire records**: `[4B BE seq][4B BE ctLen][ct]`. Record 0 seals the
  metadata (JSON `{name, mimeType, originalSize}`, padded to a fixed 2 KiB so
  the name length is not observable); records 1..segCount seal `SEG_SIZE`
  (256 KiB) plaintext windows of the file.
- **Segment plaintext**: `[1B flags][4B dataLen][data][random padding]`;
  flags bit 0 = gzipped (per-segment `CompressionStream`, used only when it
  shrinks). Only the final segment is padded (up to the nearest of 16 KiB /
  64 KiB / 256 KiB); the segment count already reveals the size to SEG_SIZE
  granularity on the wire.
- **Nonce** (never on the wire): `7×0x00 || 4B BE seq || 1B isFinal`. The
  counter defeats reordering/replay within the file, the final flag defeats
  truncation.
- **File identity / ack hash**: SHA-256 over the concatenation of the
  per-segment plaintext SHA-256 digests (a composite hash; WebCrypto has no
  streaming digest and the digest list is rewind-safe). Still hex64, so the
  gallery `sentHash` / replace / delete / transform flows are unchanged
  token comparisons.
- **Retry and resume are one mechanism, and every rewind re-keys.** Because
  per-segment gzip output is not guaranteed deterministic, a (key, nonce)
  pair is never reused with possibly different plaintext: any rewind draws a
  fresh salt that reaches the receiver strictly before the resent records
  (`segment-rewind {seq, salt}` in-connection, `file-resume-ack {nextSeq,
  salt}` across reconnects). In-connection: the receiver detects a bad record
  (AEAD auth failure) or a short `file-end`, sends `segment-nack {seq}`, and
  drops everything until the matching rewind; both sides budget 3 rounds,
  then the receiver gives up with `file-nack` (`decrypt-failed` /
  `incomplete`). Across reconnects: the receiver offers
  `file-resume-offer {nextSeq}` and the sender either resumes from there
  (rewinding its SegmentSender, which re-reads plaintext via `blob.slice()`;
  no ciphertext is ever cached) or answers `{nextSeq: 0}` for a fresh start.
- **Receiver memory**: each verified segment becomes its own Blob part; the
  file is assembled with `new Blob(parts)` so the browser can spill to disk.
  Files at or below 64 MiB are additionally materialized as a `Uint8Array`
  for thumbnails / transforms / OCR / PDF rendering; larger files stay
  Blob-only and present as plain downloads (ZIP export streams the stored
  Blob).

### Image Edit Protocol (Transform Replay)

When the sender edits an already-sent image (rotate, flip, crop, B&W), instead of
re-encrypting and resending the full image, lightweight transform commands are sent:

```
Sender                                                        Receiver
──────                                                        ────────
Apply transform(s) locally
Send {type:'transform-image',                ──────────────▶  Find image by oldHash
      oldHash, transforms[]}                                  Replay transforms on stored originalData
                                                              Update image, restart OCR
```

Transform ops: `rotateCW`, `flipH`, `bw` (adaptive Otsu binarization), `crop` (with normalized
corner coordinates for perspective transform), all dispatched through the shared
`ImageTransforms.applyOps` vocabulary. The receiver stores `originalData` (the
as-first-received image) so transforms always replay from the pristine source. This is
an alias of the live `data` buffer, not a copy: since `data` is only ever reassigned to
a fresh buffer (never mutated in place), the two can share one allocation, avoiding a
doubling of receiver resident memory per file.

**Crop is the exception and is never sent as a `transform-image`.** Because the sender
sends the cropped bytes first by design (a gallery crop, and the auto-crop applied on
capture when document detection is on, both transmit the cropped page so the receiver
gets the smaller, faster image), the receiver only ever holds the cropped pixels and
cannot replay a re-crop from a fuller source. So a crop is **baked into the bytes and
re-sent in full**: the sender keeps the pristine full image locally as the crop source
(`originalBlob` in the gallery), and `applyCropResult` crops from it, bakes any
post-crop `rotateCW`/`flipH`/`bw` back in, clears the photo's `transforms` array, and
re-sends via `replace-image` (or swaps the still-queued bytes via
`SenderSend.updateQueuedBlob`). The remembered handle position (`cropCorners` on the
sender, `lastCropCorners` on the receiver) lets a re-crop reopen on the stored original
(the sender's pristine full image; on the receiver, the as-first-received image, which
is already the cropped page) with the handles where they last were, so a crop can be
dragged back out to undo it. The receiver's own crop is therefore reversible only down
to what it received, not the sender's full frame. A replayed rotate/flip/bw clears
`lastCropCorners` since the remembered handles no longer match the new pixels.

The happy path is fire-and-forget (no positive ack). On failure (unknown `oldHash`,
missing `originalData`, or replay exception) the receiver sends `{type:'transform-nack',
oldHash, reason}`. The sender recovers by re-queueing the already-transformed bytes
through the existing `replace-image` / `encrypted-file` flow (`drainQueue` with
`replaceHash`), and resets the photo's local `transforms` array since the receiver's
new `originalData` baseline is the post-transform image. If the sender no longer has
the matching photo, it surfaces an error toast and gives up.

## Server API Endpoints

| Method | Path                         | Purpose                              | Auth        | Rate Limit      |
|--------|------------------------------|--------------------------------------|-------------|-----------------|
| GET    | `/send/:roomId`              | Pretty-URL redirect into the sender flow | None    | None            |
| GET    | `/receive/:roomId`           | Reverse invite deep link: serves receive.html, which joins the room as file receiver | None | None |
| GET    | `/api/config`                | ICE server list + DEV flag + OCR / file-type config | None | None     |
| GET    | `/api/changelog`             | Release notes, newest first (`?since=X.Y.Z` keeps only newer ones) | None | None |
| POST   | `/api/rooms`                 | Create a room (returns ID + sender `secret` + `hostSecret`) | None (or proxy identity header when `AUTH_SCOPE=receiver`) | 30/min per client |
| GET    | `/api/rooms/:id`             | Check room existence                 | Either secret | 120/min per client |
| POST   | `/api/rooms/:id/offer`       | Store SDP offer (a re-offer on the same room clears the stale answer + answer ICE and prunes offer ICE from the previous ufrag) | Host secret | 400/min per client |
| GET    | `/api/rooms/:id/offer`       | Retrieve SDP offer                   | Sender secret | 120/min per client |
| POST   | `/api/rooms/:id/answer`      | Store SDP answer                     | Sender secret | 400/min per client |
| GET    | `/api/rooms/:id/answer`      | Retrieve SDP answer (long-poll)      | Host secret | 400/min per client |
| POST   | `/api/rooms/:id/ice/offer`   | Add receiver ICE candidate           | Host secret | 400/min per client |
| GET    | `/api/rooms/:id/ice/offer`   | Get receiver ICE candidates          | Sender secret | 400/min per client |
| POST   | `/api/rooms/:id/ice/answer`  | Add sender ICE candidate             | Sender secret | 400/min per client |
| GET    | `/api/rooms/:id/ice/answer`  | Get sender ICE candidates            | Host secret | 400/min per client |
| WS     | `/api/rooms/:id/relay`       | HTTP-relay fallback (WebSocket; returns 404 when `RELAY_ENABLE=false` or `RELAY_LP_ONLY=true`) | `?secret=...` query (either secret) | 400/min per client |
| POST   | `/api/rooms/:id/relay/handshake` | Claim a long-poll relay slot     | Either secret | 400/min per client |
| POST   | `/api/rooms/:id/relay/up`    | Push a frame on the long-poll relay (429 when the peer's queue is full, or with `Retry-After: 1` when the relay-wide `RELAY_QUEUE_BUDGET_BYTES` is spent; 204 carries `X-Peer-Backlog-Bytes`) | Either secret + `X-Slot-Token` | None (byte caps only) |
| GET    | `/api/rooms/:id/relay/down`  | Long-poll the next frame on this slot | Either secret + `X-Slot-Token` | None (waiter caps only) |
| POST   | `/api/rooms/:id/relay/close` | Clean teardown of a long-poll slot   | Either secret + `X-Slot-Token` | 400/min per client |

All `/api/*` endpoints validate the `Origin` header against `ALLOWED_ORIGINS`.
Room endpoints require an `X-Room-Secret` header (constant-time comparison).
Each room has two credentials: `hostSecret`, returned only to the creating
receiver by `POST /api/rooms` and never put in the QR, and `secret`, the sender
secret carried in the QR hash fragment. Each signaling route accepts only the
role that legitimately calls it (see the Auth column); routes both sides use
accept either. A wrong-role secret gets the same 401 body as a bad secret, so
the response never reveals which credential was presented. A leaked QR
therefore cannot be used to overwrite the receiver's offer or read the
sender's answer.
The HTTP-relay endpoints additionally require a per-slot token issued by
`/relay/handshake` so the room secret alone cannot be used to hijack a live
relay slot.
Relay slots are bound to the role on both the WS and the long-poll relay
(and any LP/WS mix): the host secret always gets slot `a`, the sender secret
always gets slot `b`. A second connector for a role whose slot is still held
gets 409 (the clients already retry on 409 until the stale holder is freed by
its close, the WS heartbeat or the 60 s LP idle timer), so a QR holder can
never occupy the receiver's slot.

## Threat Model

The 36 numbered entries in [Security Layers](#security-layers) below are individual mitigations. This section names the adversaries those mitigations exist to defeat, the attacks that are explicitly in scope, the attacks that are explicitly out of scope (with rationale), and the trust assumptions the design rests on. Each in-scope item cross-references the numbered Security Layers entry (or entries) that addresses it, so a reviewer can trace any claim in this section to the code that backs it.

### Adversaries considered

1. **Passive network eavesdropper** on any link the traffic crosses: local Wi-Fi, ISP, signaling, TURN/TURNS relay.
2. **Active signaling-channel MITM**, including a fully malicious WebSend server operator, a compromised reverse proxy in front of the server, or any on-path attacker between the two peers and the signaling endpoint. The same model covers a malicious WebSocket / long-poll relay on the HTTP-fallback transport.
3. **Compromised or curious TURN / TURNS relay operator**, including a relay that logs all bytes.
4. **Hostile peer before the pairing binds**: a stranger who learns the room ID and secret but not the QR secret K (e.g. a leaked room secret, or a signaling MITM), joins the room, and pushes malformed wire messages, oversized chunks, or invalid transforms before (and instead of) producing a valid key-confirm.
5. **Hostile peer after the pairing binds**: a phone whose user was socially engineered into scanning the QR, or anyone who obtained the full QR URL. Once bound, this peer can send real files, but it can still try to deliver oversized payloads, malicious filenames / MIME types, malformed transforms, or pathological PDFs.
6. **Compromised content delivery**: a tampered WebSend server, a hostile CDN, or any other path that could swap in modified JavaScript or CSS at load time.
7. **Phishing QR codes**: an attacker prints or shares a QR that encodes a URL on an attacker-controlled origin, hoping the user scans it from the legitimate WebSend page.
8. **Hostile script reaching the page** (e.g. an XSS escape, a malicious browser extension, or a future tampered third-party load) that tries to monkey-patch security-critical globals.

### In scope (defended)

- **Confidentiality and integrity of every file payload, end-to-end, even with hostile server and hostile relay.** Hybrid ECDH P-384 + ML-KEM-1024 (FIPS 203) + HKDF + AES-256-GCM, fresh ephemeral keys per session (forward secrecy). A recording stays undecryptable unless the attacker breaks both P-384 and ML-KEM-1024 and also learns K. The server only ever sees ciphertext. (Layers §1, §2)
- **Detection of signaling-channel MITM, with no human comparison step.** The QR carries a 256-bit secret K in the URL fragment (never sent to the server). Both sides derive the session keys from the hybrid ECDH + ML-KEM secret, K and both key shares and must exchange an encrypted key-confirm that opens under the peer's derived key. A signaling MITM who substitutes key shares does not know K, so its confirms never open and the pairing aborts with a clear error before any file is accepted. (Layers §4, §23, §24)
- **Room enumeration and unauthorized room access.** A 128-bit room secret in the URL hash fragment is required for every room API call and compared in constant time. (Layers §3)
- **Resource-exhaustion DoS from a peer before the pairing binds** (key-confirm still pending or failing, but message handlers are already running). Caps on receive buffer, per-file size, per-session bytes, control-message size, and log-panel growth all apply before verification. (Layers §16, §19, §27)
- **Resource-exhaustion DoS from a peer after the pairing binds.** Transform-replay caps, octet-stream blob URLs, PDF page-render cap, image-transform pixel cap, sender transform-nack retry cap, and background-OCR pixel cap all bound a bound-but-hostile peer. (Layers §17, §20, §28, §29, §30, §31)
- **Resource exhaustion against the server.** Per-IP rate limits, long-poll waiter caps (per-room and process-wide), and bounded relay-slot queues. (Layers §11, §18, §36)
- **Cross-origin and CSRF-style abuse.** Origin header validation on all `/api/*` endpoints; `X-Forwarded-For` only trusted from loopback. (Layers §12, §13)
- **XSS via peer-controlled filenames or MIME types.** All receiver-facing `blob:` URLs are forced to `application/octet-stream`, the per-file card uses `createElement` + `textContent` only, and a defensive Content-Security-Policy plus other hardening headers constrain even an inline-script escape. (Layers §20, §21)
- **Silent tampering of static assets.** Vanilla HTML/CSS/JS with no bundler or CDN, all third-party libraries vendored, Subresource Integrity on every script and link tag, plus a service worker that only caches same-origin `basic`-type responses. (Layers §9, §10, §25)
- **Cross-session data leakage on re-pair.** Both devices shred all in-memory user data (decrypted images, OCR text, preBW buffers, blob URLs, scribe WASM state, crypto keys) before establishing a new session. (Layers §32)
- **Re-key attack on an already-bound session.** The sender refuses a different receiver key mid-session outright (and a changed key during the reconnect window drops the session and sends the user back to scan). The receiver accepts a different sender key but drops the binding synchronously (before any await) and forces a fresh key-confirm, which an attacker without K cannot produce. A duplicate of the current key keeps the binding and just re-sends our confirm. (Layers §24, §23)
- **Phishing QR pointing at an attacker origin.** The sender's scan / paste path rejects any URL whose origin is not the current origin, with a user-facing toast. (Layers §26)
- **Long-poll abuse of the signaling API.** Three layered caps (per-IP rate limit, per-room waiters, process-wide waiters) and per-slot tokens on the HTTP-relay fallback. (Layers §18, §36)
- **Information leakage via error responses.** A custom 4-arg error middleware scrubs Express's default stack-trace body; a custom 404 handler refuses to echo the requested path. (Layers §34)
- **Monkey-patching of security-critical globals from a hostile script.** `Object.freeze` is applied at export time to `WebSendCrypto`, `Protocol` (and `Protocol.build`), `QrParse`, `Pairing`, `SenderConnect`, `SenderSend`, and `ReceiveCard`. (Layers §33)

### Out of scope (explicitly NOT defended)

- **A fully compromised endpoint device** (rooted phone, malware on the receiver computer, hostile browser, hostile browser extension). Rationale: any application-layer protection is bypassable by code running inside the same browser context as the page. WebSend assumes both endpoints are honest.
- **K lingering in the sender browser's history after a camera-app scan.** Rationale: the browser stores the navigated URL before page code runs and pages cannot delete history, so the `replaceState` scrub cannot remove it. The room expires within 10 minutes and K is only the third layer on top of the hybrid key exchange; the in-app scanner avoids it entirely. Details in Layers §4.
- **An attacker who sees the full QR URL** (shoulder-surfing or photographing the QR, a screen share, the link pasted into a chat). Rationale: K is the out-of-band authenticator. Anyone holding roomId + secret + K before the legitimate sender pairs can pair in its place (first valid key-confirm wins) or, combined with a signaling MITM, relay the session. Treat the QR like a one-time password: show it only to the intended phone.
- **Targeted denial-of-service at the network / IP layer.** Rationale: WebSend mitigates application-layer DoS (giant chunks, pipelined long-polls, malformed messages) at the Node and browser layers; mitigating packet floods is the job of the upstream reverse proxy / CDN / firewall.
- **Forensic recovery of decrypted bytes from device RAM after a transfer.** Rationale: we drop references on shred so the garbage collector can reclaim the pages, but JavaScript cannot zero memory deterministically and we do not run in a TEE.
- **Compromise of the user's HTTPS certificate authority.** Rationale: a forged certificate breaks the TLS layer underneath everything; K never reaches the server, so the key-confirm still catches an active ECDH MITM on top of that, but confidentiality of the room ID and timing metadata is gone.
- **Side-channel attacks against the browser's Web Crypto implementation.** Rationale: Web Crypto is the trusted cryptographic primitive; reimplementing it in user-space would expose worse side channels, not better ones.
- **Timing side channels in the JavaScript ML-KEM-1024.** Rationale: browsers do not ship ML-KEM in Web Crypto yet (Chrome's is still "proposed" as of December 2026), so the vendored `@noble/post-quantum` runs in JS, which cannot guarantee constant-time execution. Every ML-KEM key pair is ephemeral (one per pairing, never reused), so an attacker gets at most one decapsulation per key, which is far from what a timing attack needs. The P-384 half still runs in Web Crypto, and the hybrid master falls only if both halves fall.
- **Vulnerabilities inside coturn or oauth2-proxy themselves.** Rationale: these are external components; WebSend's threat model assumes they are correct. `misc/check_turn.py` is provided as a manual probe.
- **Traffic analysis beyond final-segment padding.** Rationale: padding the final segment (and the fixed-size metadata record) hides the *exact* file size, but an observer can still see that some transfer happened, roughly when, and its size to 256 KiB segment-count granularity. Hiding the timing pattern would require constant-rate padding traffic, which is not implemented.
- **Online guessing of K during the 30 s key-confirm window.** Rationale: not a practical attack. K is 256 bits and each pairing attempt allows exactly one guess (a wrong confirm aborts the pairing), so there is nothing to grind offline or online; the old 96-bit code-grinding concern no longer applies.

### Trust assumptions

- Both endpoint devices, their operating systems, and their browsers behave honestly. A compromised browser can defeat any in-page protection by definition.
- The QR code (and so K) is seen only by the intended sender device. The server never receives K (it lives in the URL fragment), so a malicious server cannot learn it. The four-list structure of this threat model exists precisely to make that requirement visible.
- HTTPS is correctly terminated in front of the server (typically Caddy + Let's Encrypt) and the TLS stack is sound.
- The vendored third-party libraries were honest at the time they were vendored. Subresource Integrity (§10) re-verifies the bytes at runtime, so a later swap is detected; a backdoor present at vendoring time is not.
- `NODE_ENV` is not relied on for security posture: the custom error / 404 handlers (§34) make the server safe to deploy even when `NODE_ENV` is unset, which it is in the shipped Docker image.

## Security Layers

1. **End-to-end encryption**: hybrid key exchange, ECDH P-384 (Web Crypto) + ML-KEM-1024
   (FIPS 203, vendored `@noble/post-quantum`), then HKDF + AES-GCM-256. Server never
   sees keys or plaintext. Fresh ephemeral key pairs per session provide forward secrecy.
   Why hybrid and why these sizes: the NSA's 2026-12-02 advisory calls for an immediate
   move to post-quantum key establishment and flags elliptic curves below P-384; P-384 +
   ML-KEM-1024 are the CNSA 2.0 sizes. The session stays safe as long as either half holds
   (ML-KEM is young, ECDH is well studied), and K on top keeps a recording undecryptable
   without the QR even if both fall.
2. **Zero server trust**: The server is a signaling relay only — it never sees encryption
   keys, plaintext photos, or file metadata. Rooms are ephemeral and in-memory: a
   signaling-only room dies a fixed 10 minutes after creation (anti-squatting), a room
   with a relay session expires after 10 minutes of inactivity (refreshed only when a
   frame actually moves, so an in-flight transfer lives as long as data flows but a
   poller cannot keep a dead room alive).
3. **Room secrets**: two 16-byte random tokens per room, one per role (`hostSecret` for the
   receiver, `secret` for the sender, see the API table). Each signaling route requires the
   matching role. Passed in URL hash
   fragment (never sent to server in HTTP requests). Constant-time comparison prevents
   timing attacks. Prevents room enumeration even if the short room ID is guessed.
4. **QR secret + encrypted key-confirm (replaces the human verification code)**: the
   receiver draws K = 32 random bytes (`WebSendCrypto.generateQrSecret`, base64url, 43
   chars; 16 bytes before protocol 3) and puts it in the QR URL fragment, `/send/<roomId>#<secret>:<K>`. The fragment
   is never sent in HTTP requests, so the server and any relay never see K. Both sides
   then run the hybrid handshake (suite `P384+MLKEM1024`, `WebSendCrypto.SUITE`):

   ```
   receiverShare = P-384 point (97 B, 0x04 uncompressed) || ML-KEM-1024 ek (1568 B)   = 1665 B
   senderShare   = P-384 point (97 B)                    || ML-KEM-1024 ct (1568 B)   = 1665 B
                   (ct = Encaps(ek), so the sender's share depends on the receiver's)
   ikm        = ECDH-P384(privOurs, pointTheirs) (48 B) || ML-KEM shared secret (32 B)
   transcript = SHA-256(receiverShare || senderShare)
   master     = HKDF-SHA256(ikm, salt = "WebSend-v4" || K,
                            info = "WebSend-v4|P384+MLKEM1024|master|" || transcript)  -> 256 bits
   confirm(dir) = HKDF(master, salt = "", info = "WebSend-v4|key-confirm|" + dir)  -> AES-GCM-256
   fileKey      = HKDF(master, salt = fileSalt(16 B), info = "WebSend-v4|segment|sender-to-receiver")
   ```

   The suite id in the info is the crypto-agility hook: a future suite (say, a pure
   ML-KEM one once Web Crypto ships it) gets its own label and can never derive the same
   keys as this one. The transcript is hashed because the raw shares (3330 B) exceed
   HKDF's 1024-byte info limit in Node; the hash binds them just as tightly.

   Hybrid means an attacker needs both secrets: breaking P-384 (e.g. with a quantum
   computer) leaves the ML-KEM secret, and a flaw in ML-KEM leaves the ECDH bits. K is
   a third, independent layer against "harvest now, decrypt later": it never crossed the
   network, so even with both halves broken a recording stays undecryptable. That is why
   K is 32 bytes (128 bits left even under Grover's speedup on a brute force).

   Where K can linger: when the phone's camera app opens the QR, the browser records
   that navigation, full URL with room secret and K, in its history *before* any page
   script runs. Checked on Chromium (December 2026, persistent profile): `History` gets
   `urls = [".../send/ROOM#SECRET:K" (typed_count 1), ".../send/ROOM"]`, and the
   `Sessions` and `Favicons` files keep the original URL too. The sender page's
   `history.replaceState` scrub only adds the clean second entry and clears the address
   bar; no web page can delete history. With history sync on (Chrome Sync, Firefox
   Sync), that entry is uploaded to the vendor, encrypted with a vendor-held key unless
   the user set a sync passphrase. The camera / Lens app may also keep its own scan
   history. Impact is limited: the room dies 10 minutes after creation, so a stale room
   secret + K cannot pair, and since protocol 4 K is the third layer on top of hybrid
   P-384 + ML-KEM-1024, so a later reader of the history would still have to break
   both to read a recorded session. The in-app scanner on the sender page
   (`processScannedQR`) parses the QR in place and never navigates, so it keeps K out
   of history entirely; it is the recommended path when that matters, as is a
   private / incognito tab. ML-KEM decapsulation uses
   implicit rejection: a tampered ciphertext does not throw, it yields an unrelated
   secret, so the key-confirm simply fails to open. A receiver key that fails the
   FIPS 203 modulus check is refused by the sender before encapsulating.

   with `dir` in {`receiver-to-sender`, `sender-to-receiver`}. Each side sends
   `{type:'key-confirm', ct}` where `ct = base64(IV(12 B) || AES-GCM(confirm(ourDir),
   plaintext = "WebSend-v4|key-confirm|" + ourDir))`, and opens the peer's under
   `confirm(peerDir)`. The session is *bound* only when the peer's confirm opens and the
   plaintext matches; `Pairing.getSessionKeys()` returns null until then, so nothing can
   be decrypted or sent. Concretely, with a correct K both sides compute the same 32-byte
   master and the confirms open; with a wrong K (or a MITM that swapped either key share,
   since both shares are bound by the transcript hash) the masters differ, AES-GCM authentication fails,
   the pairing aborts with a "pairing failed" error and no file is accepted. A missing
   confirm aborts after 30 s. Directions are domain-separated, so a peer cannot reflect
   our own confirm back. Links without K (pre-v2 QRs) are refused by `QrParse` with an
   "outdated link" message, and a `protocolVersion` other than 4 on a peer key yields a
   "reload the page" error. The UI shows "Pairing confirmed" (status line + sidebar "verified" line) once
   bound; there is no modal and no human comparison step.
5. **Size obfuscation**: The exact file size lives only inside the encrypted metadata
   record; the final segment is padded with random bytes (to the nearest of 16 / 64 /
   256 KiB) so an observer learns the size only to segment-count granularity, which the
   record stream reveals anyway. The metadata record is padded to a fixed 2 KiB so the
   filename length is not observable either.
6. **Pre-encryption compression**: each data segment attempts `gzip` via
   `CompressionStream` before sealing and uses the compressed bytes only if they
   shrink the segment (so JPEG/PNG/MP4 fall through unchanged). The gzip flag
   travels inside the sealed segment, so an on-path observer cannot tell whether
   a given segment was compressed.
7. **Metadata encryption**: Filename, MIME type, and original size are encrypted inside the
   metadata record (seq 0), not sent in plaintext over the data channel.
8. **Transfer integrity verification**: every record is independently authenticated
   (AES-GCM with a counter nonce and final-record flag), so corruption, reordering,
   truncation, and stale-key records are all detected at the segment where they happen —
   the relay never has to be trusted for integrity. A bad or missing record triggers the
   segment-nack → rewind → re-key → resend retry path (budget 3) instead of failing the
   file; budget exhaustion nacks with a failure class (`decrypt-failed` / `incomplete`)
   that the sender maps to an informative toast. After the last record, the receiver
   acks with the composite hash (SHA-256 over per-segment plaintext digests) which the
   sender compares against its own to confirm end-to-end identity.
9. **No phone storage**: Photos are captured directly in the browser and stay in memory only —
   never written to the phone's gallery, filesystem, or local storage. Photos are kept in
   memory until the receiver confirms successful receipt.
10. **Supply chain attack resistance**: No frameworks, bundlers, or build tools — the frontend
   is vanilla HTML/CSS/JS with zero `node_modules` in the browser. All third-party
   client-side libraries (jsQR, qrcode.js, client-zip, scribe.js-ocr, Tesseract WASM +
   language models, eruda) are vendored directly in the repository — no CDN fetches at runtime.
   The server-side dependency footprint is minimal (Express.js plus `ws`
   for the HTTP-relay fallback transport added in v3.7.0; `ws` is the
   canonical Node WebSocket library, zero transitive deps, ~200 KB).
11. **SRI**: All `<script>` and `<link>` tags use `integrity` attributes (Subresource
   Integrity), ensuring even a compromised server cannot silently swap in tampered files.
   *Planned*: adopt [WEBCAT](https://github.com/freedomofpress/webcat/) (Web-based Code
   Assurance and Transparency, from the Freedom of the Press Foundation) once it matures —
   it layers enforced code signing plus a public transparency log on top of SRI, so a
   compatible browser refuses any WebSend frontend whose signed manifest is absent from the
   log, closing the "backdoor present at vendoring/build time" gap SRI alone cannot catch.
12. **Rate limiting**: Per-client sliding window limits on room creation (30/min), room
    lookup (120/min), and general API (400/min). They are sized for a
    whole site behind one NAT address (hospitals), not one user;
    enumeration stays hopeless because every room-scoped call also needs
    the 128-bit room secret. A client is keyed by
    `getClientIp(req)` = `clientIpKey` of the trusted client address (the
    `proxy-addr` resolution Express uses for `req.ip`, so the WebSocket
    upgrade path honours `trust proxy` too): an IPv4 address as is,
    `::ffff:a.b.c.d` as `a.b.c.d`, and any other IPv6 address as its /64, so
    a host rotating addresses inside its /64 cannot get a fresh bucket per
    request. Logs keep the real address (`getClientAddress`). Live rooms are
    capped too, since they only leave memory through the expiry sweep:
    `ROOMS_MAX` (default 5000) for the instance (503) and
    `ROOMS_MAX_PER_CLIENT` (default 100, generous for hospital NATs) per
    creator key (429, `Retry-After: 60`). The creator key is stored on the
    room (`room.creator`) and counted in `liveRoomsByCreator`, kept in step
    with the `rooms` map by `addRoom` / `deleteRoom`, the only functions
    that change its membership. The per-client cap shares the
    `TEST_DISABLE_RATE_LIMIT` escape hatch. The HTTP-relay data path (`/relay/up`,
    `/relay/down`) is intentionally exempt: a single LP transfer is many POSTs,
    and corp NATs share one egress IP across many users, so a per-IP cap on the
    data path made multi-MB transfers impossible. The relay endpoints are still
    bounded by the per-frame body cap, the per-pairing 8 GiB session cap, the
    bounded peer queue, the slot idle timeout, and the constant-time slot-token
    check that gates every up/down call.
13. **Origin validation**: API rejects requests from unauthorized origins (CSRF protection).
14. **Proxy trust**: Express trusts `X-Forwarded-For` only from loopback (Caddy).
15. **Docker hardening**: Read-only filesystem, no-new-privileges, all capabilities dropped,
    non-root user, memory/CPU limits.
16. **TURN relay security**: Time-based HMAC-SHA1 credentials with configurable TTL. Even
    when relayed through TURN, photos remain end-to-end encrypted — the TURN server only
    sees encrypted blobs.
17. **Receiver-side payload bounding (anti-DoS)**: the binary plane is a streaming
    record parser (`transport-assembler.js handleBinaryV2`) that buffers at most one
    partial record, hard-bounds every record's declared ciphertext length (16 bytes to
    one sealed segment), refuses a record seq that skips ahead of the expected one
    (framing desync), and refuses bytes that would push the cumulative session total
    past `Protocol.MAX_TOTAL_SESSION_BYTES` (8 GiB; sized as one 4 GiB max file plus
    overhead plus a fully rewound tail resend). On any of those, the data channel and
    peer connection are torn down immediately and the application is notified via
    `onDisconnected`. Records from a peer whose pairing is not bound are parsed and
    dropped in constant memory (decryption only happens behind the pairing gate in
    receive-flow.js), so a not-yet-bound peer cannot OOM the receiver tab while the
    key-confirm is pending. These caps apply before verification by design. The CLI
    shim (`src/cli/shim.js`) mirrors the same parser bounds plus a pairing-bound gate
    on `file-start`/`file-end`/`batch-end` and binary chunks (binary data from an
    unbound peer aborts the connection), so the optional Node CLI receiver path enjoys the same protection
    as the browser path.
18. **Transform-replay hardening (anti-DoS)**: `Protocol.isTransformArray` caps
    `transforms[]` length at `MAX_TRANSFORMS_PER_MSG` (32) and, for `op:'crop'`,
    requires `corners` to be `{tl,tr,br,bl}` with each `{x,y}` being a finite number
    in `[0, 1]`. `cropPerspective` defensively clamps its output dimensions to
    `min(srcDim * 2, CROP_MAX_DIM=8192)` so even a validator bypass cannot drive a
    multi-GiB `createImageData` allocation or freeze the main thread on the inverse
    mapping loop. Peer-mutating handlers in `receive.html` (`encrypted-file`,
    `transform-image`, `replace-image`, `delete-image`, `batch-*`) are gated behind
    `pairing.isBound()` (`VERIFIED_GATED_HANDLERS`) so a peer whose key-confirm has
    not opened cannot push files, replay transforms, or rearrange the gallery.
19. **Long-poll waiter caps (anti-DoS)**: `GET /api/rooms/:id/answer?wait=true`
    is layered behind three independent caps so a peer holding a valid room
    secret cannot exhaust server memory or file descriptors by pipelining
    `?wait=true` requests over HTTP/2: (a) `rateLimitMiddleware('general')`
    caps per-client request rate at 400/min, the same policy already applied to
    every other room-scoped endpoint; (b) `MAX_WAITERS_PER_ROOM = 4` rejects
    excess concurrent long-polls per room with 429 before allocating any
    socket / closure / timer; (c) a process-wide `MAX_TOTAL_WAITERS = 10000`
    counter caps total in-flight waiters across all rooms with 503. Each
    settle path (timeout, send, roomGone, client-abort) decrements the
    counter so it stays consistent across normal and TTL-expiry paths.
20. **Receiver UI DoS hardening (anti-DoS)**: Two independent caps prevent a
    verified-but-hostile peer (or any pre-verification flooder) from growing
    receiver-side DOM/state without bound. (a) `Collections.createNew()`
    refuses past `MAX_COLLECTIONS_PER_SESSION = 64`, so flooding `batch-start`
    cannot allocate unbounded collection sections. The cap resets on
    `Collections.reset()` (cross-session shred). (b) `logger.js` no longer
    appends DOM nodes to `#logs-panel` while it is hidden, and when visible
    trims `panel.children` to `logger.maxLogs = 500`; on next open
    `renderLogs()` rebuilds from the bounded in-memory buffer. This blocks
    the pre-verification log-flood OOM where each invalid wire message
    triggered `logger.warn`/`error` and grew the panel forever.
21. **Octet-stream blob URLs (anti-XSS)**: Every `blob:` URL the receiver
    hands to an `<img>`, the download `<a>`, the lightbox, or the crop
    modal is allocated with `application/octet-stream`, regardless of the
    peer-supplied `metadata.mimeType`. Without this, a verified peer could
    deliver a file with `mimeType: 'text/html'` (or `image/svg+xml`) and a
    user middle-click / right-click "Open in New Tab" on the download
    link or thumbnail would bypass the `download` attribute and navigate
    to the `blob:` URL — which inherits the document's origin — letting
    the peer execute JavaScript in the receiver origin and exfiltrate the
    room secret, other received files, or the WebRTC peer. Forcing
    octet-stream tells the browser to download instead of render. `<img>`
    tags content-sniff so thumbnails still display. The single source of
    truth is `ReceiveCard.makeSafeBlobUrl()` (`js/receive-card.js`); all
    receiver paths (decrypted files, transform replay, in-place rotate /
    B&W / crop) flow through it.
22. **Defensive HTTP headers**: Every response carries a baseline header
    set so a future code mistake (or compromised third-party asset) is
    constrained by the browser even if it slips past application-level
    checks: a Content-Security-Policy with `default-src 'self'`,
    `object-src 'none'`, `frame-ancestors 'none'`, `form-action 'none'`,
    `base-uri 'self'` and a `connect-src 'self'` confined to our own
    origin; `X-Content-Type-Options: nosniff`; `X-Frame-Options: DENY`;
    `Referrer-Policy: no-referrer` (defends the room secret in the URL
    hash); `Cross-Origin-Opener-Policy: same-origin` and
    `Cross-Origin-Resource-Policy: same-origin` to isolate our window
    from cross-origin openers and embedders; and a `Permissions-Policy`
    that disables the FLoC / Topics tracking surfaces. Inline
    `<script>`/`<style>` in the HTML are still allowed via
    `'unsafe-inline'` because the page logic is currently inline; moving
    that out is a follow-up that lets us drop the exception.
    On connections the server already sees as secure (`req.secure`, which
    honours `X-Forwarded-Proto` only from the trusted proxy, i.e. Caddy on
    loopback) two further headers fire: a `Strict-Transport-Security`
    header (`HSTS_MAX_AGE` seconds, default one year; `0` disables it) so a
    browser refuses plain HTTP for this origin after the first secure visit
    and an SSL-strip downgrade on later visits fails, and an
    `upgrade-insecure-requests` CSP directive so a stray `http:` / `ws:`
    subresource or fetch is upgraded before it leaves the browser. Both are
    skipped on a non-secure connection so plain-HTTP local dev still works.
    WebSend does not terminate TLS itself; these are the belt-and-braces
    layer on top of the reverse proxy that owns HTTPS. The default
    `ALLOWED_ORIGINS` likewise drops the cleartext `http://{DOMAIN}` origin
    unless `DOMAIN` is the local-dev sentinel `localhost`.
22. **Signaling-API hardening**: every `/api/*` response carries
    `Cache-Control: no-store` so a misbehaving CDN or browser cache
    cannot replay another session's offer / TURN credentials / room
    state to a different user. Both ICE-poll endpoints
    (`GET /api/rooms/:id/ice/offer` and `.../ice/answer`) sit behind the
    same per-IP rate limiter as their POST counterparts so a peer
    cannot turn the room secret into an unbounded read amplifier. Room
    creation re-tries collisions at most `MAX_ROOM_ID_TRIES` (32) times
    before returning 503, capping the worst-case allocation cost so a
    pathological state (huge live-room set, broken RNG) cannot peg the
    event loop.
23. **Sender-side pairing gate**: the sender refuses to advance into
    capture mode (or transmit any photo) until its Pairing is bound,
    i.e. the receiver's key-confirm opened. A `ready` that arrives
    before that is deferred (`pendingReady`) and only flushed on bind,
    so a hostile receiver cannot fast-forward the sender UI by sending
    `ready` without proving it holds K. `sender-send.sendOnePhoto`
    adds a second independent gate via `SenderConnect.isVerified()`
    (= pairing bound) and `getSessionKeys()` returns null until bound,
    so a future code path that reaches the queue without going through
    pairing still cannot leak plaintext. The gates mirror the
    receiver's `VERIFIED_GATED_HANDLERS`.
24. **Re-key handling**: once the sender holds a receiver key,
    `handlePublicKey` refuses a *different* `public-key` from the
    receiver (toast `send.unexpectedRekey`); during the reconnect
    window a changed key drops the pairing and returns to the scan
    step instead of silently re-pairing. A duplicate of the same key
    keeps the binding and re-sends `sender-public-key` + key-confirm.
    The legitimate re-key path is `SenderConnect.reconnect()`, which
    generates a fresh key pair and resets the Pairing synchronously
    before the new handshake. On the receiver, `Pairing.acceptPeerKey`
    drops the binding synchronously before its first await when a
    different sender key arrives, so a mid-session public key always
    forces a fresh key-confirm before any further file is accepted.
25. **Service-worker scope hardening**: the SW intercepts ONLY same-
    origin GET requests, and only writes responses to the cache when
    `response.type === 'basic'` (200, same-origin, non-opaque). Cross-
    origin requests (e.g. an admin-configured Umami tracker) pass
    straight through to the browser without SW involvement so a future
    upstream compromise cannot persist a malicious response in every
    user's PWA cache. Browser-level SRI on `<script integrity>` still
    rejects any tampered cached body at execution time; the SW filter
    is the belt-and-braces layer that avoids storing it in the first
    place. The cache version is bumped on releases that change cached
    assets (`websend-v6` as of the protocol 4 hybrid key exchange, which added `noble-ml-kem1024.js`) so the activate handler evicts
    stale entries, including any cross-origin junk that pre-filter SW
    versions may have stored.
26. **QR foreign-origin refusal**: the sender's scan / paste path runs
    every input through `QrParse.parseInvite(data, currentOrigin)`
    in `js/qr-parse.js`. If the input parses as a URL whose origin is
    not `window.location.origin`, the join is refused with a clear
    user-facing toast (i18n key `send.invalidQR.foreignOrigin`). This
    blocks a phishing variant in which an attacker prints or social-
    engineers a QR encoding `https://attacker.example/send/ABC123#xxx`
    expecting the user to scan it on the legitimate WebSend page: the
    visible-URL signal is now enforced, not ornamental. Bare relative
    paths (manual entry) still work, and an oversized secret is
    rejected so a crafted QR cannot smuggle junk into the
    `X-Room-Secret` header. It also extracts the QR secret K from the fragment
    and refuses a link without it (`outdated-link`, a pre-v2 QR) with a
    clear message. Note: the foreign-origin check is a defense-in-depth
    layer on top of the K-based key-confirm, which remains the primary
    safeguard against ending up in a hostile peer's room.
27. **Data-channel control-message size cap**: `webrtc.js handleMessage`
    refuses any JSON string whose byte size exceeds
    `Protocol.MAX_CONTROL_MSG_BYTES` (16 KiB) BEFORE calling
    `JSON.parse`. The largest legitimate control message
    (sender-public-key carrying a 2220-char base64 hybrid key share) is
    about 2.3 KB; the cap is comfortable headroom while denying a
    hostile peer the ability to force a multi-MB allocation in
    `JSON.parse` by sending a giant string. UTF-16 byte size is
    approximated as `string.length * 2` so an attacker cannot use
    astral codepoints to balloon memory at half the apparent character
    cost. This is the control-plane analogue of the existing
    `MAX_TOTAL_SESSION_BYTES` cap on the binary path.
28. **PDF page-render cap**: `receive-export.renderPdfPages` refuses
    to render more than `MAX_PDF_RENDER_PAGES` (1000) pages from any
    peer-supplied PDF. The "Export as images" and "Export as OCR PDF"
    per-card actions feed `file.data` directly into scribe.js's PDF
    renderer (`ScribeHandle.renderPdfPages`); a malicious PDF can declare
    millions of pages, and rendering each one at 150 or 300 DPI to a PNG
    chains large allocations until the tab OOMs. The page count is only
    known once scribe has opened the document, so the per-page metadata
    is still parsed, but no page is rasterized. We close the scribe
    document and throw with a
    clear "PDF has N pages, refusing to render more than 1000" error
    that surfaces as a user-visible toast.
29. **Image-transform pixel cap**: `image-transforms._loadBitmap` now
    refuses any decoded `ImageBitmap` whose pixel count exceeds
    `MAX_TRANSFORM_PIXELS` (150 megapixels). Previously `rotateImage`,
    `flipImage` and `binarize` inherited the source bitmap's
    dimensions unconditionally, so a 1 GB peer-supplied JPEG at
    ~30000x30000 (900 MP) would attempt a ~3.6 GB `ImageData`
    allocation on the main thread and reliably OOM the receiver tab.
    The cap is well above any consumer or medium-format stills camera
    output, and the transform-replay path (peer mutates an already-sent
    photo) flows through `_loadBitmap` so it is also bounded. Crops
    were already capped via `CROP_MAX_DIM`; this closes the matching
    hole for the other three transforms.
30. **Sender transform-nack re-send cap**: a verified-but-hostile
    receiver could otherwise spam `transform-nack` for the same
    `oldHash` and drive the sender into an infinite re-encrypt /
    re-send loop (the plaintext SHA-256, and therefore `photo.sentHash`,
    doesn't change between attempts, so each nack matches the same
    gallery photo). The sender now stamps each photo with a
    `nackRetries` counter and refuses any nack past
    `MAX_NACK_RETRIES_PER_PHOTO` (2) with an error log and an
    unmistakable user toast. 2 is enough for a legitimate retry plus
    a one-off transient failure.
31. **Background-OCR input pixel cap**: `bg-ocr.downscaleForOcr` runs
    `createImageBitmap` on peer-supplied bytes and would otherwise
    drive a large `OffscreenCanvas` allocation on a 30000x30000
    image (which some browsers will still decode). It now refuses any
    bitmap whose pixel count exceeds
    `window.ImageTransforms.MAX_TRANSFORM_PIXELS` (150 MP) and skips
    the image with a warning log, so the background OCR queue is
    never blocked on a pathological allocation. Falls back to the
    same hard-coded 150 MP if `ImageTransforms` happens to be absent
    at load time.
32. **Cross-session data isolation**: A new pairing on either device shreds all in-memory
    user data, OCR text, preBW pixel buffers, blob URLs, scribe WASM state, and crypto
    keys before establishing the new session. On the **sender**, scanning a QR with a
    different roomId triggers a confirm prompt (when the gallery is non-empty) and then
    a local shred; the same-room reconnect path keeps the gallery intact so a phone can
    re-pair after a network blip without losing unsent photos. On the **receiver**, a
    sender disconnect keeps the same room/QR alive (so the same phone can re-scan and
    reconnect with data preserved), and a deliberate "Start new pairing" button rotates
    to a fresh room and shreds everything. The signaling relay stores **only** ephemeral
    SDP + ICE in an in-memory `Map` with a 10-minute TTL (inactivity-based once a relay
    session exists, see §2) and complete deletion on expiry — no database, no filesystem
    writes for room data, and no cross-room caching.
33. **Frozen security-critical globals**: `Object.freeze` is applied at
    export time to every namespace object that holds a cryptographic
    primitive, a protocol builder, the pairing gate, or the safe
    blob-URL helper: `window.WebSendCrypto`, `window.Protocol` (and its
    nested `build` sub-object), `window.QrParse`, `window.Pairing` (and
    every pairing instance it creates), `window.SenderConnect`,
    `window.SenderSend`, and `window.ReceiveCard`. Without this, a
    hostile script reaching the page (XSS via an inline-script CSP
    escape, a compromised browser extension, a future tampered
    third-party load) could monkey-patch
    `WebSendCrypto.deriveSessionKeys` to return an attacker-known key,
    swap `Pairing.create` (or an instance's `isBound`) to report a
    binding without a valid key-confirm,
    flip `SenderConnect.isVerified` to `() => true` to bypass the
    send-path gate, or rewrite `ReceiveCard.makeSafeBlobUrl` to emit
    `text/html` blob URLs and re-open the blob-XSS path that #20
    closes. Freezing the objects means any such write is a silent no-
    op (or a `TypeError` in strict mode) instead of a successful
    tampering. The non-security-bearing exports (`Collections`,
    `CropModal`, `Gallery`, etc.) are left mutable on purpose so
    tests / future refactors can stub them; the frozen set is exactly
    the surface where a swap would break the security model.
34. **Server error-handler scrubbing**: every Express response now
    flows through a final 4-arg error middleware and a final 404
    middleware before falling off the end of the chain. Express 4's
    stock error handler emits the full server stack trace in the
    response body whenever `NODE_ENV` is not exactly `"production"`,
    and the stock 404 handler echoes the requested path into a
    text/html "Cannot GET /x" page. WebSend does not set `NODE_ENV`
    anywhere (Docker image, CI, local dev all leave it unset), so
    without these handlers a thrown exception or a probe of an unknown
    URL would leak absolute source paths, the in-memory data shape,
    and Express / body-parser version fingerprints. The custom handler
    logs the real stack server-side, preserves well-formed 4xx status
    codes set by upstream middleware (e.g. body-parser's 413 for
    payloads over 50 kB, 400 for malformed JSON; the JSON parser,
    `jsonBody`, is mounted per route after `validateRoomSecret` and
    only on the SDP offer/answer and ICE POST routes, so a request with
    a wrong secret gets 401 before its body is read), but replaces
    `err.message` with a fixed phrase per status (`Payload too large`,
    `Bad request`, ...) so parser-fingerprint strings like "Unexpected
    token } in JSON at position 17" never reach the network. Any error
    outside `400..499` collapses to a generic 500 JSON. The 404
    handler returns `{"error":"Not found"}` and crucially does not echo
    the requested path, denying an attacker the ability to smuggle
    HTML or ANSI into log scrapers via the URL.
35. **Relay reconnect with record-level resume**: When a transport
    drops mid-transfer (proxy hiccup, network blip), the
    `RacingTransport` reconnect loop in `js/transport.js` re-claims a
    fresh slot forever with a cap-5 s backoff. All three transports
    (including WebRTC since v4.6.0) throw a tagged
    `TransientDisconnectError` carrying the next record seq, so
    `js/sender-send.js` pauses the queue head instead of failing the
    file. The receiver's `ReceiveFlow` keeps its in-flight
    SegmentReceiver (every record below `nextSeq` already verified). On
    reconnect, the receiver re-sends its public key (so the sender can
    check the receiver key hasn't changed) and emits
    `file-resume-offer {nextSeq}`. The sender rewinds its SegmentSender
    to that record — re-keying with a fresh salt, since a rewind must
    never reuse a (key, nonce) pair — answers `file-resume-ack
    {nextSeq, salt}`, and resends from there; plaintext is re-read via
    `blob.slice()`, no ciphertext is ever cached. A resumed send skips
    `file-start` so the receiver's verified prefix is preserved, and
    the record parser is re-armed (`resetParser`) so a half-buffered
    record from before the drop cannot poison the resumed stream. The
    same receiver key on reconnect keeps the binding and simply
    re-sends the key-confirm; a different key is treated as a peer-swap
    (the sender drops the pairing and returns to scan, the receiver
    unbinds and requires a fresh key-confirm).
36. **HTTP-relay fallback transport**: Corporate networks that block UDP
    and strip TURNS-over-TCP at the proxy used to leave WebSend with no
    working path. v3.7.0 adds an HTTPS-only fallback that runs over the
    same Caddy port 443 as the rest of the app. The client opens a
    WebSocket against `/api/rooms/:id/relay` in parallel with the WebRTC
    handshake; a 10-second race-grace window lets WebRTC win when it can
    (P2P / TURN / TURNS all still preferred), and the WS path wins
    afterwards when WebRTC has not connected. If the WS upgrade itself
    is refused or torn down, an on-demand long-poll transport
    (`/relay/handshake`, `/relay/up`, `/relay/down`, `/relay/close`)
    joins the race using pure HTTPS POST/GET so the path is
    indistinguishable from regular web traffic. The relay forwards
    opaque ciphertext between the two paired peers; the existing ECDH +
    AES-GCM + key-confirm stack is transport-agnostic, so the server
    never sees plaintext. Anti-DoS caps mirror the WebRTC bounds:
    `MAX_TOTAL_SESSION_BYTES` (8 GiB) and `MAX_CONTROL_MSG_BYTES`
    (16 KiB) enforced server-side, plus a bounded per-slot queue
    (32 frames) and idle timeout (60 s) on the long-poll path. Single
    frames are capped at 320 KiB on both transports: the `/relay/up`
    body limit (`LP_FRAME_BODY_LIMIT`) doubles as the WS server's
    `maxPayload`, so a WS frame over it closes the socket with 1009
    before ws buffers it (the ws default would accept 100 MiB; real WS
    frames are at most 16 KiB). The
    queue bound is enforced as backpressure, never as a silent drop:
    when the peer's queue is full (or a WS peer's socket buffer exceeds
    8 MiB), `/relay/up` answers 429 and the client retries the same
    frame on a short gap (bounded at 30 s of solid 429s), so a slow
    receiver can never cause chunk loss mid-file. One process-wide
    budget (`RELAY_QUEUE_BUDGET_BYTES`, default 32 MiB, sized for the
    128M container memory limit) also bounds the
    sum of what the relay holds for receivers across all rooms: LP
    queued bytes plus bytes handed to `ws.send` and not yet flushed
    (counted until the send callback, given back wholesale when a
    socket closes or an LP slot is closed). While it is spent every
    feeder is backpressured as if its peer were full, the `/relay/up`
    429 then carrying `Retry-After: 1`; receivers that hog it without
    draining are reaped by the WS heartbeat or the LP idle timeout. A WS sender is
    backpressured the TCP way instead: the server pauses the sender's
    socket while the peer's backlog is full and resumes it below half
    the cap, which also keeps a fast WS sender from ballooning server
    memory toward the 8 GiB session cap. Successful `/relay/up`
    responses carry an `X-Peer-Backlog-Bytes` header (bytes accepted but
    not yet drained by the peer) which the LP sender subtracts from its
    progress display so both ends report delivered bytes. The WS path
    gets the same correction since v4.7.4 via server-injected
    `{type:'relay-backlog', bytes}` frames (throttled to 250 ms, only
    while a backlog exists or has just drained to zero, intercepted by
    `js/ws-transport.js` like `relay-hello` and added to its
    `backlogBytes()`); without them the WS sender only saw its local
    `bufferedAmount` and its rate display ran up to the server's 8 MiB
    peer buffer ahead of the receiver, reading as a roughly 2x gap on
    asymmetric links. The
    long-poll slot tokens are 128-bit randoms compared in constant time
    so the room secret alone cannot hijack a live slot. The sidebar
    surfaces the active path (Direct / Relay (TURN/TURNS) / Relay (HTTP/
    HTTPS)) and a one-time toast reminds the user that the relay is
    slower than P2P. Disabled by setting `RELAY_ENABLE=false` on the
    server, in which case the WS upgrade returns 404 and the long-poll
    endpoints return 404 too. Set `RELAY_LP_ONLY=true` (or the debug
    equivalent `DEV_FORCE_CONNECTION=RELAY_LP`) to disable WebRTC and
    WebSocket entirely so only the long-poll path is exercised; useful
    behind proxies that strip WS or for deployments standardising on a
    single transport. `/api/config` exposes an `lpOnly` flag so the
    client honours the same mode and skips both racers locally.
37. **Sender queue survives disconnects (no dead-end UI)**: On mobile,
    opening the OS file picker backgrounds the page and the connection
    can drop while the user picks a file. The sender no longer refuses
    the file in that window: `handleFileSelect` / `sendPhoto` in
    `send.html` always queue the blob, and the `js/sender-send.js`
    drain loop pauses on the pairing gate (queue intact, nothing
    encrypted or sent) until the pairing is bound again, then flushes.
    `batch-start` is deferred the same way (`markBatchStartPending`,
    consumed by the drain loop just before the first item) so a batch
    queued while offline still opens correctly. A full
    `SenderConnect.reconnect()` keeps the queued blobs and only drops
    their session-bound SegmentSenders (`SenderSend.resetForReconnect`),
    which are rebuilt with the new session keys on the next drain.
    Finally, when the connection recovers while the wizard sits on the
    connecting step (status "Connected" but only a stale "Back to scan"
    button — the historical dead-end), `restoreSendUiAfterRecovery` in
    `js/sender-connect.js` removes the stale retry button, returns the
    UI to the capture/choose step, and kicks the drain.
    Since v4.7.3 the drain loop also gates on transport connectivity
    (`RacingTransport.isConnected()`, delegating to the winning inner):
    the pairing binding survives a transient relay drop, so the
    pairing gate alone let files picked during the outage drain
    into a closed socket and die on `finishHash`. The deferred
    `batch-start` / `batch-end` flags are only consumed when their
    `sendMessage` actually went out, and all three transports' `sendFile`
    entry guards throw a `TransientDisconnectError` instead of resolving
    `false`. A transient error tagged `beforeFileStart` (nothing reached
    the wire, so the receiver will never emit a `file-resume-offer`)
    keeps the queue intact without entering the resume-wait pause, and
    the head restarts from scratch on the post-reconnect drain.

## SSO

WebSend can optionally be gated behind **Keycloak** SSO using **oauth2-proxy** as a
reverse authentication proxy. SSO is enabled by selecting the `auth` compose profile
in `COMPOSE_PROFILES` (see the [Compose Profiles](README.md#compose-profiles) section
of the README). The architecture with SSO enabled:

```
Browser ──▶ Caddy (HTTPS) ──▶ oauth2-proxy (:4180) ──▶ websend (:8080)
                                    │
                                    ▼
                               Keycloak (OIDC)
```

- The `auth` profile brings up a websend variant (compose service name `websend-gated`,
  container name `websend`) that publishes no host port, plus the `oauth2-proxy` service.
  The mutually-exclusive `direct` profile (compose service name `websend-direct`,
  same container name) is the only path that binds `127.0.0.1:7395`. Because both
  variants share `container_name: websend`, Compose refuses to run them together,
  so the "host can bypass the gate" failure mode is structurally impossible.
- oauth2-proxy intercepts all HTTP/WS requests and redirects unauthenticated users
  to Keycloak's login page. After login, requests are proxied to the websend container
  via the compose-network DNS name `websend-gated:8080`.
- **WebSocket signaling** passes through oauth2-proxy (it supports WS upgrade).
  Once the WS tunnel is established it survives cookie expiry, because oauth2-proxy
  blindly forwards frames without re-checking the session. What does fail is the
  *next* upgrade attempt after a transient network blip: the new HTTP upgrade
  request needs a valid session cookie and will be redirected to Keycloak instead.
  The compose recipe sets `OAUTH2_PROXY_COOKIE_REFRESH=4m` to keep the cookie
  fresh below Keycloak's default 5-minute access-token lifetime so reconnects
  succeed silently.
- **coturn (TURN/STUN)** uses UDP/TCP protocols that oauth2-proxy cannot intercept.
  However, TURN credentials are minted by the `/api/config` endpoint, which sits
  behind oauth2-proxy, so unauthenticated clients never receive them.
- **Trust model**. The websend rate limiter keys on the client address Express
  derives for `req.ip` (via `proxy-addr`, also applied to WebSocket upgrades, then
  normalised to an IPv4 or IPv6 /64 key), which comes
  from `X-Forwarded-For` only when the immediate peer is in the `trust proxy` list.
  Default is `loopback` (Caddy on the same host). With the `auth` profile active,
  oauth2-proxy is the immediate peer at a Docker bridge IP, so the compose file
  pre-sets `TRUST_PROXY=loopback,linklocal,uniquelocal` on `websend-gated` by
  default. Without that, every request appears to come from the auth proxy and
  the per-IP buckets degrade into one shared bucket.
- No user, group, or permission mapping is performed; it is a simple authentication gate.

### Receiver-only auth (`AUTH_SCOPE=receiver`)

The default `AUTH_SCOPE=both` gates every peer (above). `AUTH_SCOPE=receiver`
gates only the **receiver** (the side that creates the room) and leaves the
**sender** on a separate open host with no login. The use case: a receiver
inside a corporate network that can do SSO, and an external sender that cannot.
Selected with the `auth-split` compose profile.

```
RECEIVER ──▶ gated host ──▶ oauth2-proxy (:4180) ──▶ websend (:8080)   (login required)
SENDER   ──▶ open host  ─────────────────────────▶ websend (:7395)    (no login)
```

- **Why this is sound.** Creating a room is what makes you a receiver, and
  `POST /api/rooms` is the only room-minting endpoint. In receiver mode the app
  refuses room creation (HTTP 401) unless the request carries the trusted
  identity header `AUTH_IDENTITY_HEADER` (default `x-forwarded-user`) that
  oauth2-proxy injects into the upstream request after login. (`pass-user-headers`
  is on by default, so `oauth2-proxy-split` sets `X-Forwarded-User` with no extra
  flag. NOTE: `--set-xauthrequest`/`OAUTH2_PROXY_SET_XAUTHREQUEST` does NOT work
  for this: it sets `X-Auth-Request-*` on the *response* only, for nginx
  `auth_request` subrequest mode, never on the upstream request the app reads.)
  So an unauthenticated sender cannot become a receiver.
  The data plane (WebRTC/relay) is shared and symmetric between the two peers
  and stays open, protected by the per-room 128-bit secret exactly as in the
  non-SSO `direct` profile, so the security posture for the *transfer* is
  unchanged from `direct`; only *who may start one as receiver* is restricted.
- **The gate is the load-bearing control.** The `direct`-vs-`auth` mutual
  exclusion (no host port while SSO is up) is deliberately relaxed by
  `auth-split`, which runs both the open `127.0.0.1:7395` port and oauth2-proxy
  at once. The room-creation gate replaces that compose-level invariant.
- **Defense in depth / non-forgeable layer.** The in-app header check is only
  trustworthy because the deployment guarantees the open sender host's reverse
  proxy (a) returns 403 for `POST /api/rooms` outright (senders never create
  rooms) and (b) strips any client-supplied `AUTH_IDENTITY_HEADER`, on both
  hosts, so only the auth proxy can ever set it. The network path (proxy) is
  the non-forgeable gate; the app check fails **closed** (refuses room creation)
  if the proxy is misconfigured or stops injecting the identity header. Startup aborts
  if `AUTH_SCOPE=receiver` and `SENDER_PUBLIC_ORIGIN` is unset, not a bare
  origin, or not present in `ALLOWED_ORIGINS`.
- **Sender invite URL.** `/api/config` surfaces `senderOrigin`
  (= `SENDER_PUBLIC_ORIGIN`) in receiver mode; `receive.html` builds the QR /
  invite link against it so the unauthenticated sender lands on the open host
  instead of the gated one. It remains same-origin from the sender's point of
  view, so `qr-parse.js`'s foreign-origin (phishing) defense is unaffected. In
  `both` mode `senderOrigin` is `null` and the page uses its own origin.
- **Sender-host UI.** On the open sender host the Receive button is a dead end
  (receiving needs the SSO gate), so `index.html` removes it after `/api/config`
  returns, comparing `window.location.origin` against `senderOrigin`. Only Send
  is offered there. On the gated host, and in `both` mode (where `senderOrigin`
  is `null`), both buttons stay. The server-side `POST /api/rooms` gate is the
  real control; this is just UX so senders are not led to a 403.

This feature was added with assistance from
[Claude Code](https://claude.ai/claude-code).

## Testing

Three tiers, layered from fast/cheap to slow/realistic:

- **Tier 1: Unit** (`src/test/unit/`, run via `npm run test:unit`): pure-JS modules executed under the Node native test runner. Covers `crypto.js` (including the K-mixed HKDF and key-confirm: K changes the keys, both hybrid halves feed the master, swapped / tampered / MITM-substituted key shares fail, a tampered ML-KEM ciphertext fails via implicit rejection, malformed shares and ML-KEM keys are refused, and an independent node:crypto HKDF pins the documented key schedule), `pairing.js` (`pairing.test.mjs`: confirm success / failure / timeout, buffered early confirm, re-key, version mismatch), `qr-parse.js` (K extraction, outdated links, `consumePageInvite` fragment scrub, `errorMessage` mapping), `host-connect.js` (`host-connect.test.mjs`: invite URL per page, new room vs same-room re-offer, RoomGone routing, callback wiring, send retry), the receive-flow and sender-connect pairing gates, `SenderCamera.hasCamera()` (`sender-camera.test.mjs`: videoinput listed, none listed, API missing, failing probe), the CLI shim gating (`cli-shim.test.mjs`), `image-transforms.js` (`image-transforms.test.mjs` pins the adaptive shadow correction: dark surround whitens out, shadowed chunks tone down, text stays black, clean documents keep global-threshold output), server helper functions, transfer stats, `update-sri.js` (including the generated `version.js`), and the error banners and stale-tab check (`banners-update-check.test.mjs`: de-duplication, cap, ignored noise, reload policy per page, banner translated after `i18n.init()`), and the analytics wrapper (`track.test.mjs`: no-op without umami, click labels never taken from text or links), the theme tokens (`theme-accent.test.mjs`: dark does not redefine the `#8a5cf0` accent or the white text on it), and the guided tour (`tour.test.mjs`: every step target exists in the page HTML and the built sidebar, every tour string exists in English and French, engine walk / Back / Skip / Esc / interactive steps / cleanup, auto-start rules). Browser modules are loaded via `test/support/load-browser-module.mjs` (the single place that builds a vm browser realm: `loadBrowserModule(paths, extraGlobals, { epilogue })`, plus `publicJs()` and the shared `stubLogger`) with a Web Crypto / canvas shim where needed; `test/support/doc-detect-realm.mjs` builds the DocDetect + ImageTransforms realm shared by `doc-detect-samples.test.mjs` and the `render-doc-detect.mjs` debug script. `doc-detect-samples.test.mjs` runs the document-edge detector against real camera shots in `test/fixtures/doc-samples/`, warps the detected quad to the ground-truth dimensions in `test/fixtures/doc-target-result/` via `ImageTransforms.perspectiveTransform`, and asserts both mean luminance and mean Sobel edge density of the crop match the target within 1% of 0..255 (BW + math, no colour classifier). It also applies a per-corner **geometry guard** (`EXPECTED_CORNERS`, tolerance 0.06 normalized) because the content metrics stay green even when a corner collapses inward over a uniform page; the guard catches that class of failure. Skips automatically when the optional `canvas` devDep is not installed. `maintenance-banner.test.mjs` loads `sidebar.js` in JSDOM and asserts the DEV maintenance banner's 1-hour age gate (shown under 1 hour, suppressed over it, DEV badge unaffected, missing `serverStartedAt` fails open). `sender-send.test.mjs` also pins the send-completion convergence (`markGalleryPhotoSent`: transforms pended while a photo was queued/in flight are replayed via `transform-image` against the just-acked hash, and no message goes out for an untouched photo). `sender-gallery-bw.test.mjs` pins the sender gallery's B&W toggle invariant with tag-tracked fake transforms: the pre-BW undo blob stays in sync across rotate/flip, cancel removes a mid-list bw op, a crop rebase keeps bw ops as replay ops on the baked non-BW baseline (re-sent via replace-image or updateQueuedBlob), and the transform-nack fallback drops the pre-BW blob (`sender-connect.test.mjs`). `collections-order.test.mjs` and `collections-dnd.test.mjs` share the JSDOM realm in `test/support/collections-realm.mjs` and pin the receive-page collection ordering (append-at-bottom, badge renumbering) and the drag-and-drop new-document zone (re-appended at the bottom on every drag, mouse + touch paths, drop creates document n+1 without stealing the active collection).
- **Tier 2: HTTP integration** (`src/test/http/`, run via `npm run test:http`): each test file spawns the real `server.js` as a child process on a random port (see `test/http/helpers.mjs`) and hits it over the loopback network. Covers `/api/config` (and env-var propagation including `ALLOWED_FILE_TYPES` and Umami injection), origin validation, rate limiting, client keying (`client-keying.test.mjs`: IPv6 /64 and IPv4-mapped addresses share a bucket, the WS upgrade honours `trust proxy`), live-room caps (`room-caps.test.mjs`: `ROOMS_MAX`, `ROOMS_MAX_PER_CLIENT`, release on expiry), room/SDP/ICE signaling endpoints, long-poll fast-path / mid-wait delivery / client abort, body size limits (and the JSON parser running only after the secret check: wrong secret plus oversized/malformed body is 401), per-role secrets (`rooms.test.mjs`: every signaling route refuses the other role's secret with the same 401), the HTTP relay (`relay-ws.test.mjs`, `relay-lp.test.mjs`: pairing, role-bound slots including mixed LP/WS, backpressure, frame caps including the WS `maxPayload`) and its relay-wide byte budget (`relay-queue-budget.test.mjs`: cross-room 429 with `Retry-After: 1`, WS send buffers counted, bytes returned when a slot or socket closes, WS feeder paused rather than dropped), the `/vendor` `/scribe` `/tessdata` static mounts, and the receiver-only-auth gate (`auth-scope.test.mjs`: `AUTH_SCOPE=receiver` refuses `POST /api/rooms` without the proxy identity header, honors a custom `AUTH_IDENTITY_HEADER`, surfaces `senderOrigin`, and aborts startup on the misconfiguration cases), and room TTL expiry/refresh (`room-ttl.test.mjs`, with a 600 ms TTL: an "alive" assertion is only enforced when its response arrived less than one TTL after the last client-side refresh timestamp, otherwise the scenario is retried with a fresh room (up to 5 attempts, each rerun logged as a test diagnostic), so CPU load during a parallel pre-push run cannot fake an expiry). A `TEST_DISABLE_RATE_LIMIT=1` escape hatch lets test files that create many rooms bypass the per-IP limiter.
- **Tier 3: End-to-end** (`src/test/e2e/`, run via `npm run test:e2e`): Playwright drives two real browsers (sender + receiver) through a full round-trip transfer. The receiver/sender pairing (scan the QR with K, wait for "Pairing confirmed" on both sides) lives once in `src/test/e2e/helpers.js` (`pairAndVerify`), shared by every spec that needs a paired session. `two-peer-roundtrip.spec.js` also checks that the sender page scrubbed the invite fragment (`#SECRET:K`) from its URL after pairing, and runs a reverse-mode round-trip (send.html hosts via `#host-mode-btn`, the second browser opens the `/receive/` invite and must receive a multi-segment file byte-identical). `landing.spec.js` stubs `enumerateDevices` to check that send.html promotes reverse mode without a camera and keeps scanning primary with one. Two specs run the vendored scribe.js for real. `pdf-card-export.spec.js` sends a generated 2-page text PDF and drives both per-PDF card actions (ZIP of page images, OCR PDF), which exercises `ScribeHandle.renderPdfPages` (scribe's PDF renderer); it is also the regression test for a bug where those actions `fetch()`ed page data URLs, which the CSP (`connect-src 'self'`) blocks, so `renderPdfPages` now returns PNG Blobs. `ocr-export.spec.js` sends a 2400 px wide text image rendered in the browser (above the 2000 px OCR input cap) and exports a searchable PDF through both `generateOcrPdf` paths (cached background-OCR splice, and on-demand fallback forced by corrupting `receivedImages[0].ocrPageData`), then checks the text layer and word geometry with `pdftotext -bbox` (spec skipped when poppler-utils is missing). It is the regression net for scribe.js upgrades, since our code reaches into scribe's per-page OCR objects, page metrics and native image slots (confined to `js/scribe-handle.js` plus the splice code in `receive-export.js`).

A pre-push git hook at `.githooks/pre-push` first runs `tools/check_js.py` (a dependency-free Python scope analysis of `src/public/js/*.js` and the service worker, vendored minified files excluded: it reports every identifier used but never bound, which is how a stale `currentData` in `transform-replay.js` was found; intentional cross-script globals such as `logger` or `i18n` are listed in its `SHARED_GLOBALS`), then `npm test` (Tier 1+2) and aborts the push on failure. The hook is auto-wired by the `prepare` script in `src/package.json` (sets `core.hooksPath=.githooks` on `npm install`).

`tools/tour_walk.py` (uv inline script, Playwright) is the end-to-end check of the guided tours: it starts the server on a free port and, for each page in English and French, checks the auto-start, plays every step with real clicks (clicking the target on interactive steps), asserts the reached steps equal `WebSendTour.STEPS`, that the page is left clean (no tour nodes, sidebar closed), that a reload does not restart it, that `?tour=1`, Esc, the sidebar button and Skip behave, and that the console stays free of errors. `--shots DIR` saves one screenshot per step. Run it after any UI change: `uv run tools/tour_walk.py`.

**Not yet covered** (intentional gaps — documented so the picture is honest):
- Frontend modules with no unit tests: `webrtc.js` (peer-connection state machine, chunked transfer, connection-type detection), `logger.js` — tightly coupled to real `RTCPeerConnection` / DOM, so the E2E tier exercises them instead. (`i18n.js` is covered by `test/unit/i18n.test.mjs`: brand substitution, en/fr key parity, referenced-key coverage, the window.i18n exposure, and the aria-label/alt attribute handlers.)
- Receiver UI logic: the perspective-crop tool and the **transform-replay protocol** (`transform-image` messages for `rotateCW` / `flipH` / `bw` / `crop`); the receiver-side replay handler lives in `js/transform-replay.js` (`window.TransformReplay`) and dispatches into `js/image-transforms.js`. The export modal (PDF / ZIP / B&W Otsu / scribe.js OCR / per-PDF actions) lives in `js/receive-export.js`; the hand-crafted minimal PDF generator lives in `js/pdf-builder.js` and has unit tests covering xref offsets, trailer size, and multi-image structure.
- Protocol edge paths: `file-ack` integrity **mismatch or timeout → retry**, SRI-mismatch failure mode. E2E only drives the happy path. (Key-confirm mismatch / abort IS unit-covered by `pairing.test.mjs`, `cli-shim.test.mjs` and `sender-connect.test.mjs`. The segment-nack/rewind retry and resume paths ARE unit-covered (`segment-stream.test.mjs`, `receive-flow.test.mjs`, `v2-retry-integration.test.mjs`, `webrtc-send-resume.test.mjs`), and room TTL expiry/refresh is HTTP-covered by `room-ttl.test.mjs`.)
- PWA service-worker caching + `controllerchange` auto-reload.
- `src/healthcheck.js` and the live oauth2-proxy/Keycloak integration (the app-side receiver-only-auth gate IS covered by `auth-scope.test.mjs`, but the proxy injecting the header and the open host's 403/header-strip are deployment config, not app code, so they are not unit/HTTP tested). The `TRUST_PROXY` env-var parsing in `server.js` is also uncovered (default `loopback` is exercised by the HTTP tier, but non-default values are not).
- TURN time-based HMAC-SHA1 credential derivation (coturn itself is out of scope; `misc/check_turn.py` is the manual probe).

## Deployment

Expected to run behind **Caddy** reverse proxy which handles HTTPS termination.
Docker Compose exposes port 7395 mapped to internal 8080. Configure via `env` file
(copy from `docker/env.example`).

### TURNS data path

coturn ships with `--no-tls` and only listens on `3478/udp`, `3478/tcp`, and
the relay UDP range `49152-49161`. It does NOT have its own TLS listener and
does NOT need certificate files mounted in.

The public `turns:` URL advertised to clients (port from `TURNS_PORT`,
typically `443`) points at the **reverse proxy**, not at coturn directly. The
reverse proxy (Caddy with the [caddy-l4 plugin](https://github.com/mholt/caddy-l4))
matches `SNI=turn.<DOMAIN>` on its 443 listener, terminates TLS itself
(reusing the same TLS stack as regular HTTPS), and proxies the resulting
plaintext TURN stream to `coturn:3478/tcp`.

```
TURNS client ──TLS:443──▶ Caddy (caddy-l4, SNI=turn.<DOMAIN>) ──plaintext──▶ coturn:3478/tcp
                          │
                          └── same TLS stack as the regular HTTPS site,
                              so middleboxes cannot fingerprint coturn's
                              TLS server hello / ALPN and selectively
                              block TURNS while letting HTTPS through.
```

The reverse proxy owns the certificate; coturn is unaware that TLS is
involved at all. See README "TURN Relay Security" for the Caddyfile snippet.

### HTTP-relay fallback data path

For corporate networks that block UDP and strip TURNS at the proxy, v3.7.0
adds a pure-HTTPS fallback that runs through the same `:443` reverse-proxy
listener as the rest of the app. There is no separate container or port:
Caddy upgrades the WebSocket to the Node process and proxies HTTP
POST/GET for the long-poll endpoints, all on the existing signaling
surface.

```
                  ┌──── /api/rooms/:id/relay  (WS)  ──┐
client ──TLS:443──▶ Caddy ───────────────────────────▶ Node Express
                  └──── /api/rooms/:id/relay/*  (HTTP)┘
```

The client races three transports in parallel from the start:

1. **WebRTC**: P2P, then TURN, then TURNS. Always preferred.
2. **WebSocket** to `/api/rooms/:id/relay`: preferred over LP. A 10 s
   grace window lets WebRTC win when it can.
3. **Long-poll** over `/api/rooms/:id/relay/{handshake,up,down,close}`:
   spawned on demand if the WS path disconnects before either side wins.

A `relay-hello` handshake on top of the wire signals that both peers
have actually joined before the racer fires `onConnected`. The 8 GiB
session cap and 16 KiB control-message cap are mirrored server-side so
a malicious client cannot ignore the receiver-side bounds.

Disabled by setting `RELAY_ENABLE=false` on the server (the WS upgrade
and all `/relay/*` endpoints return 404, and `/api/config` reports
`relayEnabled:false` so the client never even tries).

Set `RELAY_LP_ONLY=true` (or `DEV_FORCE_CONNECTION=RELAY_LP`) to keep
the long-poll path enabled but turn off WebRTC and the WS relay. In
this mode `/api/config` returns an empty `iceServers` list and
`lpOnly:true`, the WS upgrade returns 404, and the client's
`RacingTransport` skips both the WebRTC and WS racers and spawns the
long-poll transport immediately at room setup. Useful behind proxies
that strip WS upgrades or for deployments standardising on one
transport. Requires `RELAY_ENABLE=true`; the server refuses to start
otherwise.

This feature was added with assistance from
[Claude Code](https://claude.ai/claude-code).
