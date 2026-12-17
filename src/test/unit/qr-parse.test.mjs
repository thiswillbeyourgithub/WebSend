/**
 * Unit tests for js/qr-parse.js — focused on the foreign-origin
 * defense (a QR encoding `https://attacker.example/send/...#...` must
 * be refused even when the room+secret look syntactically valid) and
 * the basic well-formed / malformed / missing-secret cases that the
 * caller in send.html maps to specific user-facing toasts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const moduleSource = readFileSync(
    path.resolve(__dirname, '../../public/js/qr-parse.js'),
    'utf8'
);
// qr-parse.js delegates K's format to WebSendCrypto.isQrSecret, so the
// realm needs crypto.js first, exactly like send.html loads them.
const cryptoSource = readFileSync(
    path.resolve(__dirname, '../../public/js/crypto.js'),
    'utf8'
);

function load() {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
        runScripts: 'outside-only', url: 'https://websend.example.org/',
    });
    const win = dom.window;
    new win.Function(cryptoSource).call(win);
    new win.Function(moduleSource).call(win);
    return win.QrParse;
}

const ORIGIN = 'https://websend.example.org';
const VALID_SECRET = 'AbCdEfGhIjKlMnOpQrStUv'; // 22 base64url chars (room secret)
const VALID_K = 'Zy9_-xWvUtSrQpOnMlKjIhGfEdCbA0123456789aBcD'; // 43 base64url chars (QR secret K, 32 bytes)
const FRAG = `${VALID_SECRET}:${VALID_K}`;

test('valid same-origin URL is accepted', () => {
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/send/ABC123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, true);
    assert.equal(r.roomId, 'ABC123');
    assert.equal(r.secret, VALID_SECRET);
    assert.equal(r.qrSecret, VALID_K);
});

test('valid same-origin URL is uppercased', () => {
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/send/abc123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, true);
    assert.equal(r.roomId, 'ABC123');
});

test('foreign-origin URL is refused even with valid room/secret shape', () => {
    const { parseInvite } = load();
    const r = parseInvite(`https://attacker.example/send/ABC123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'foreign-origin');
    assert.equal(r.foreignOrigin, 'https://attacker.example');
});

test('foreign-origin with different port is refused', () => {
    const { parseInvite } = load();
    // Same host, different port still counts as different origin.
    const r = parseInvite(`https://websend.example.org:8443/send/ABC123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'foreign-origin');
});

test('http vs https on same host is refused as foreign origin', () => {
    const { parseInvite } = load();
    const r = parseInvite(`http://websend.example.org/send/ABC123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'foreign-origin');
});

test('bare path with no scheme/host is allowed (manual entry)', () => {
    const { parseInvite } = load();
    const r = parseInvite(`/send/ABC123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, true);
    assert.equal(r.roomId, 'ABC123');
});

test('valid URL but missing fragment yields secret-missing', () => {
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/send/ABC123`, ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'secret-missing');
    assert.equal(r.roomId, 'ABC123');
});

test('unrelated text yields no-room', () => {
    const { parseInvite } = load();
    const r = parseInvite('not a websend qr at all', ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'no-room');
});

test('empty / non-string input yields no-room', () => {
    const { parseInvite } = load();
    assert.equal(parseInvite('', ORIGIN).reason, 'no-room');
    assert.equal(parseInvite(null, ORIGIN).reason, 'no-room');
    assert.equal(parseInvite(undefined, ORIGIN).reason, 'no-room');
});

test('secret over the length bound is rejected (no header smuggling)', () => {
    const { parseInvite } = load();
    const oversized = 'A'.repeat(64);
    const r = parseInvite(`${ORIGIN}/send/ABC123#${oversized}`, ORIGIN);
    assert.equal(r.ok, false);
});

test('javascript: pseudo-URL is treated as foreign and refused', () => {
    const { parseInvite } = load();
    // URL("javascript:...") parses; origin is "null". Either way the
    // current-origin check must reject it so we never act on a scheme
    // unrelated to https.
    const r = parseInvite('javascript:alert(1)/send/ABC123#' + FRAG, ORIGIN);
    assert.equal(r.ok, false);
});

test('old invite without K refused as outdated-link', () => {
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/send/ABC123#${VALID_SECRET}`, ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outdated-link');
    assert.equal(r.roomId, 'ABC123');
});

test('old 16-byte K (22 chars, pre-v3 receiver) refused as outdated-link', () => {
    // A receiver page from before K grew to 32 bytes: tell the user to
    // reload it rather than claiming the QR has no room.
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/send/ABC123#${VALID_SECRET}:${VALID_K.slice(0, 22)}`, ORIGIN);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'outdated-link');
    assert.equal(r.roomId, 'ABC123');
});

test('K with wrong length or charset is not accepted', () => {
    const { parseInvite } = load();
    // 42 chars: too short
    assert.equal(parseInvite(`${ORIGIN}/send/ABC123#${VALID_SECRET}:${VALID_K.slice(1)}`, ORIGIN).ok, false);
    // 44 chars: too long
    assert.equal(parseInvite(`${ORIGIN}/send/ABC123#${VALID_SECRET}:${VALID_K}A`, ORIGIN).ok, false);
    // '+' is base64, not base64url
    const plus = VALID_K.slice(0, 42) + '+';
    assert.equal(parseInvite(`${ORIGIN}/send/ABC123#${VALID_SECRET}:${plus}`, ORIGIN).ok, false);
});

test('K case is preserved (it is key material, unlike the room id)', () => {
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/send/abc123#${FRAG}`, ORIGIN);
    assert.equal(r.roomId, 'ABC123');
    assert.equal(r.qrSecret, VALID_K);
});

// Reverse invite: a PC without camera hosts the room and shows
// `/receive/ROOM#S:K`; the scanning phone opens receive.html as the file
// receiver. Same SECRET / K shape, only the page differs.
test('reverse /receive/ invite is accepted and tagged with its page', () => {
    const { parseInvite } = load();
    const r = parseInvite(`${ORIGIN}/receive/abc123#${FRAG}`, ORIGIN);
    assert.equal(r.ok, true);
    assert.equal(r.page, 'receive');
    assert.equal(r.roomId, 'ABC123');
    assert.equal(r.secret, VALID_SECRET);
    assert.equal(r.qrSecret, VALID_K);
    assert.equal(parseInvite(`${ORIGIN}/send/ABC123#${FRAG}`, ORIGIN).page, 'send');
});

test('reverse invite keeps the foreign-origin and outdated-link defenses', () => {
    const { parseInvite } = load();
    assert.equal(parseInvite(`https://attacker.example/receive/ABC123#${FRAG}`, ORIGIN).reason, 'foreign-origin');
    assert.equal(parseInvite(`${ORIGIN}/receive/ABC123#${VALID_SECRET}`, ORIGIN).reason, 'outdated-link');
    assert.equal(parseInvite(`${ORIGIN}/other/ABC123#${FRAG}`, ORIGIN).reason, 'no-room');
});

// ---- consumePageInvite: the invite in the page's OWN URL ----

/** Load qr-parse.js in a realm whose location is `url`. */
function loadAt(url) {
    const dom = new JSDOM('<!doctype html><html><head><title>t</title></head><body></body></html>', {
        runScripts: 'outside-only', url,
    });
    const win = dom.window;
    new win.Function(cryptoSource).call(win);
    new win.Function(moduleSource).call(win);
    return win;
}

test('consumePageInvite parses a reverse invite and scrubs the fragment', () => {
    const win = loadAt(`${ORIGIN}/receive/ABC123?x=1#${FRAG}`);
    const r = win.QrParse.consumePageInvite('receive');
    assert.equal(r.ok, true);
    assert.equal(r.page, 'receive');
    assert.equal(r.roomId, 'ABC123');
    assert.equal(r.qrSecret, VALID_K);
    // K must be gone from the address bar; path and query stay.
    assert.equal(win.location.hash, '');
    assert.equal(win.location.pathname + win.location.search, '/receive/ABC123?x=1');
});

test('consumePageInvite ignores a URL for the other page', () => {
    const win = loadAt(`${ORIGIN}/send/ABC123#${FRAG}`);
    assert.equal(win.QrParse.consumePageInvite('receive'), null);
    // Not ours to scrub: the fragment is left untouched.
    assert.equal(win.location.hash, `#${FRAG}`);
});

test('consumePageInvite returns null on the plain page path', () => {
    const win = loadAt(`${ORIGIN}/receive.html`);
    assert.equal(win.QrParse.consumePageInvite('receive'), null);
});

test('consumePageInvite reports a missing secret without scrubbing', () => {
    const win = loadAt(`${ORIGIN}/receive/ABC123`);
    const r = win.QrParse.consumePageInvite('receive');
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'secret-missing');
});

test('errorMessage maps each failure reason to its i18n key', () => {
    const { errorMessage } = load();
    const i18n = { t: (k) => k };
    const logger = { error: () => {} };
    assert.equal(errorMessage({ reason: 'foreign-origin', foreignOrigin: 'https://x' }, i18n, logger), 'send.invalidQR.foreignOrigin');
    assert.equal(errorMessage({ reason: 'secret-missing' }, i18n, logger), 'send.invalidQR.secretMissing');
    assert.equal(errorMessage({ reason: 'outdated-link' }, i18n, logger), 'send.invalidQR.outdatedLink');
    assert.equal(errorMessage({ reason: 'no-room' }, i18n, logger), 'send.invalidQR.noRoom');
});
