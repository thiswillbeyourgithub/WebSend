import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule } from '../support/load-browser-module.mjs';
import { makeSessionPair } from '../support/session-keys.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash, createCipheriv, hkdfSync, randomBytes } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../public/js/crypto.js');

// crypto.js uses btoa/TextEncoder/TextDecoder — ensure they're global
globalThis.btoa = globalThis.btoa ?? (b => Buffer.from(b, 'binary').toString('base64'));
globalThis.atob = globalThis.atob ?? (b => Buffer.from(b, 'base64').toString('binary'));

const win = await loadBrowserModule(modulePath, {
    TextEncoder,
    TextDecoder,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
});
const C = win.WebSendCrypto;

// ---- getRandomBytes ----

test('getRandomBytes: returns correct length', () => {
    const buf = C.getRandomBytes(100);
    assert.equal(buf.length, 100);
});

test('getRandomBytes: handles size > 65536 (multi-chunk)', () => {
    const buf = C.getRandomBytes(200_000);
    assert.equal(buf.length, 200_000);
    // Sanity: not all zeros (extremely unlikely with random data)
    const nonZero = buf.some(b => b !== 0);
    assert.ok(nonZero);
});

// ---- sha256Hex ----

test('sha256Hex: known vector (empty input)', async () => {
    const hex = await C.sha256Hex(new ArrayBuffer(0));
    assert.equal(hex, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('sha256Hex: deterministic for same input', async () => {
    const data = new TextEncoder().encode('hello').buffer;
    const h1 = await C.sha256Hex(data);
    const h2 = await C.sha256Hex(data);
    assert.equal(h1, h2);
});

// ---- key share validation ----

test('key shares: 1665 bytes (P-384 point || ML-KEM-1024 part), 2220 base64 chars', async () => {
    const kpR = await C.generateKeyPair();
    const kpS = await C.generateKeyPair();
    const rShare = await C.exportReceiverShare(kpR);
    const { senderShare } = await C.senderSession(kpS, rShare, C.generateQrSecret());
    for (const share of [rShare, senderShare]) {
        assert.equal(share.length, 2220);
        const d = C.decodeKeyShare(share);
        assert.equal(d.raw.length, 1665);
        assert.equal(d.point.length, 97);
        assert.equal(d.point[0], 0x04);
        assert.equal(d.kemPart.length, 1568);
    }
});

test('decodeKeyShare: rejects malformed shares before WebCrypto / ML-KEM', async () => {
    const good = await C.exportReceiverShare(await C.generateKeyPair());
    assert.throws(() => C.decodeKeyShare('not base64!'));
    assert.throws(() => C.decodeKeyShare('A'.repeat(4000)));
    assert.throws(() => C.decodeKeyShare(12));
    // right length but compressed-point prefix instead of 0x04
    const raw = Buffer.from(good, 'base64');
    raw[0] = 0x02;
    assert.throws(() => C.decodeKeyShare(raw.toString('base64')));
    // a protocol-3 style bare P-256 point (65 bytes) is refused
    assert.throws(() => C.decodeKeyShare(Buffer.alloc(65, 4).toString('base64')));
});

test('senderSession: refuses a receiver ML-KEM key failing the FIPS 203 modulus check', async () => {
    const raw = Buffer.from(await C.exportReceiverShare(await C.generateKeyPair()), 'base64');
    raw.fill(0xff, 97, 97 + 384); // first polynomial coefficients >= q
    const kpS = await C.generateKeyPair();
    await assert.rejects(() => C.senderSession(kpS, raw.toString('base64'), C.generateQrSecret()));
});

test('senderSession: refuses a P-384 point that is not on the curve', async () => {
    const raw = Buffer.from(await C.exportReceiverShare(await C.generateKeyPair()), 'base64');
    raw[96] ^= 1; // flip a bit of Y
    const kpS = await C.generateKeyPair();
    await assert.rejects(() => C.senderSession(kpS, raw.toString('base64'), C.generateQrSecret()));
});

// ---- QR secret K ----

test('generateQrSecret: 43-char base64url decoding to 32 bytes', () => {
    // 32 bytes (protocol 3): K is what protects recorded sessions once
    // ECDH is broken, so it keeps 128 bits even under Grover.
    const k = C.generateQrSecret();
    assert.match(k, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(C.isQrSecret(k), true);
    assert.equal(C.decodeQrSecret(k).length, 32);
    assert.notEqual(C.generateQrSecret(), k);
});

test('decodeQrSecret: round-trips known bytes and rejects bad input', () => {
    // bytes 0xfb 0xff ... exercise the url-safe '-' / '_' mapping
    const raw = Buffer.from([0xfb, 0xff, 0xbf, ...Array.from({ length: 29 }, (_, i) => i)]);
    const k = raw.toString('base64url');
    assert.equal(k.length, 43);
    assert.deepEqual(Buffer.from(C.decodeQrSecret(k)), raw);
    assert.equal(C.isQrSecret(k + 'A'), false);
    assert.equal(C.isQrSecret(k.slice(0, 42) + '+'), false);
    assert.equal(C.isQrSecret(null), false);
    assert.throws(() => C.decodeQrSecret('short'));
});

test('a pre-v3 16-byte K (22 chars) is refused', () => {
    const old = Buffer.alloc(16, 7).toString('base64url');
    assert.equal(old.length, 22);
    assert.equal(C.isQrSecret(old), false);
    assert.throws(() => C.decodeQrSecret(old));
});

// ---- session derivation + key-confirm ----

/** Receiver/sender session handles (see test/support/session-keys.mjs). */
async function makePair(crypto_ = C, override = {}) {
    const { receiverKeys: receiver, senderKeys: sender } = await makeSessionPair(crypto_, override);
    return { receiver, sender };
}

test('key-confirm: matching bindings open in both directions', async () => {
    const { receiver, sender } = await makePair();
    const r2s = await receiver.sealKeyConfirm('receiver-to-sender');
    const s2r = await sender.sealKeyConfirm('sender-to-receiver');
    assert.equal(await sender.openKeyConfirm('receiver-to-sender', r2s), true);
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', s2r), true);
});

test('key-confirm: a confirm never opens as the other direction (no reflection)', async () => {
    const { receiver, sender } = await makePair();
    const r2s = await receiver.sealKeyConfirm('receiver-to-sender');
    // An attacker reflecting the receiver's own confirm back to it
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', r2s), false);
    assert.equal(await sender.openKeyConfirm('sender-to-receiver', r2s), false);
});

test('key-confirm: a different K on one side changes the keys (confirm fails)', async () => {
    const { receiver, sender } = await makePair(C, { sender: { qrSecret: C.generateQrSecret() } });
    const s2r = await sender.sealKeyConfirm('sender-to-receiver');
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', s2r), false);
});

/** Fixed-size random bytes, as Uint8Array (Buffer is a view too, but keep it plain). */
const rnd = (n) => new Uint8Array(C.getRandomBytes(n));

/** Two deriveSessionKeys bindings that agree, for the low-level tests below. */
function sameBinding() {
    return {
        ecdhSecret: rnd(48), kemSecret: rnd(32),
        receiverShare: rnd(1665), senderShare: rnd(1665),
        qrSecret: C.generateQrSecret(),
    };
}

async function confirmOpens(bindingA, bindingB) {
    const a = await C.deriveSessionKeys(bindingA);
    const b = await C.deriveSessionKeys(bindingB);
    return b.openKeyConfirm('sender-to-receiver', await a.sealKeyConfirm('sender-to-receiver'));
}

test('deriveSessionKeys: both hybrid halves feed the master (either one differing fails)', async () => {
    const base = sameBinding();
    assert.equal(await confirmOpens(base, { ...base }), true);
    // An attacker who breaks P-384 (knows ecdhSecret) still lacks the
    // ML-KEM secret, and vice versa.
    assert.equal(await confirmOpens(base, { ...base, kemSecret: rnd(32) }), false);
    assert.equal(await confirmOpens(base, { ...base, ecdhSecret: rnd(48) }), false);
});

test('deriveSessionKeys: swapped share order fails', async () => {
    const base = sameBinding();
    const swapped = { ...base, receiverShare: base.senderShare, senderShare: base.receiverShare };
    assert.equal(await confirmOpens(base, swapped), false);
});

test('deriveSessionKeys: one flipped byte in either share fails (transcript binding)', async () => {
    const base = sameBinding();
    for (const field of ['receiverShare', 'senderShare']) {
        const t = Uint8Array.from(base[field]);
        t[1000] ^= 1; // inside the ML-KEM part, not just the point
        assert.equal(await confirmOpens(base, { ...base, [field]: t }), false, field);
    }
});

test('deriveSessionKeys: matches an independent HKDF of the documented key schedule', async () => {
    // Recompute master and the sender-to-receiver confirm key with
    // node:crypto from the formula in crypto.js, seal a confirm with it,
    // and check WebSendCrypto opens it: pins label, suite id, transcript
    // hash and K placement against accidental drift.
    const b = sameBinding();
    const label = 'WebSend-v4';
    assert.equal(C.KDF_LABEL, label);
    assert.equal(C.SUITE, 'P384+MLKEM1024');
    const k = C.decodeQrSecret(b.qrSecret);
    const transcript = createHash('sha256').update(b.receiverShare).update(b.senderShare).digest();
    const master = Buffer.from(hkdfSync('sha256',
        Buffer.concat([b.ecdhSecret, b.kemSecret]),
        Buffer.concat([Buffer.from(label), k]),
        Buffer.concat([Buffer.from(`${label}|P384+MLKEM1024|master|`), transcript]), 32));
    const info = `${label}|key-confirm|sender-to-receiver`;
    const confirmKey = Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(info), 32));
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', confirmKey, iv);
    const ct = Buffer.concat([iv, cipher.update(info), cipher.final(), cipher.getAuthTag()]);
    const keys = await C.deriveSessionKeys(b);
    assert.equal(await keys.openKeyConfirm('sender-to-receiver', ct.toString('base64')), true);
});

test('key-confirm: MITM-substituted key share fails even with the right K', async () => {
    // The MITM answers the receiver with its own sender share and hands the
    // sender its own receiver share. Even if M knew K, each honest side
    // binds the shares it saw, so the confirms cannot line up.
    const qrSecret = C.generateQrSecret();
    const kpR = await C.generateKeyPair();
    const kpS = await C.generateKeyPair();
    const kpM = await C.generateKeyPair();
    const rShare = await C.exportReceiverShare(kpR);
    const mShare = await C.exportReceiverShare(kpM);
    const { keys: sender } = await C.senderSession(kpS, mShare, qrSecret);
    const { senderShare: mToR } = await C.senderSession(kpM, rShare, qrSecret);
    const receiver = await C.receiverSession(kpR, mToR, qrSecret);
    const s2r = await sender.sealKeyConfirm('sender-to-receiver');
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', s2r), false);
});

test('key-confirm: a tampered ML-KEM ciphertext fails (implicit rejection)', async () => {
    const qrSecret = C.generateQrSecret();
    const kpR = await C.generateKeyPair();
    const rShare = await C.exportReceiverShare(kpR);
    const { senderShare, keys: sender } = await C.senderSession(await C.generateKeyPair(), rShare, qrSecret);
    const raw = Buffer.from(senderShare, 'base64');
    raw[500] ^= 1;
    // Decapsulation does not throw: it yields an unrelated secret
    const receiver = await C.receiverSession(kpR, raw.toString('base64'), qrSecret);
    const s2r = await sender.sealKeyConfirm('sender-to-receiver');
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', s2r), false);
});

test('key-confirm: garbage and tampered ciphertexts are rejected', async () => {
    const { receiver, sender } = await makePair();
    const s2r = await sender.sealKeyConfirm('sender-to-receiver');
    const bytes = Buffer.from(s2r, 'base64');
    bytes[bytes.length - 1] ^= 1;
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', bytes.toString('base64')), false);
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', 'AAAA'), false);
    assert.equal(await receiver.openKeyConfirm('sender-to-receiver', '!!!'), false);
    await assert.rejects(() => receiver.openKeyConfirm('sideways', s2r));
});

test('deriveSessionKeys: refuses a missing or malformed binding', async () => {
    const good = sameBinding();
    await assert.rejects(() => C.deriveSessionKeys());
    await assert.rejects(() => C.deriveSessionKeys({ ...good, qrSecret: 'tooshort' }));
    await assert.rejects(() => C.deriveSessionKeys({ ...good, senderShare: rnd(65) }));
    await assert.rejects(() => C.deriveSessionKeys({ ...good, ecdhSecret: rnd(32) }));
    await assert.rejects(() => C.deriveSessionKeys({ ...good, kemSecret: 'x' }));
});

test('deriveFileKey: K changes the file key', async () => {
    const same = await makePair();
    const diff = await makePair(C, { sender: { qrSecret: C.generateQrSecret() } });
    const data = new Uint8Array([1, 2, 3]);
    const ctSame = await C.sealSegment(await same.sender.deriveFileKey(new Uint8Array(16)), 0, true, data);
    const out = await C.openSegment(await same.receiver.deriveFileKey(new Uint8Array(16)), 0, true, ctSame);
    assert.deepEqual(new Uint8Array(out), data);
    const ctDiff = await C.sealSegment(await diff.sender.deriveFileKey(new Uint8Array(16)), 0, true, data);
    const wrongKey = await diff.receiver.deriveFileKey(new Uint8Array(16));
    await assert.rejects(() => C.openSegment(wrongKey, 0, true, ctDiff));
});

// ---- v2 chunked AEAD segments (STREAM construction) ----
//
// A second module instance with the compression globals injected so the
// per-segment gzip path is exercised (the default instance above has no
// CompressionStream, which doubles as coverage of the graceful fallback).
const winGz = await loadBrowserModule(modulePath, {
    TextEncoder,
    TextDecoder,
    btoa: globalThis.btoa,
    atob: globalThis.atob,
    Blob,
    Response,
    CompressionStream,
    DecompressionStream,
});
const CG = winGz.WebSendCrypto;

/**
 * Derive matching session key handles for both peers plus a shared file
 * key from one salt, mirroring a real sender/receiver pair.
 */
async function makeFileKeyPair(crypto_, salt) {
    const { receiver: keysA, sender: keysB } = await makePair(crypto_);
    return {
        keysA,
        keysB,
        fileKeyA: await keysA.deriveFileKey(salt),
        fileKeyB: await keysB.deriveFileKey(salt),
    };
}

function patternedBytes(size) {
    const buf = new Uint8Array(size);
    for (let i = 0; i < size; i++) buf[i] = i % 251;
    return buf;
}

const SALT = new Uint8Array(16).fill(7);

test('buildSegmentNonce: known vector (BE seq + final flag)', () => {
    assert.deepEqual(
        Array.from(C.buildSegmentNonce(0x01020304, true)),
        [0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 1]);
    assert.deepEqual(
        Array.from(C.buildSegmentNonce(0, false)),
        [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test('buildSegmentNonce: rejects out-of-range seq', () => {
    assert.throws(() => C.buildSegmentNonce(-1, false));
    assert.throws(() => C.buildSegmentNonce(2 ** 32, false));
    assert.throws(() => C.buildSegmentNonce(1.5, false));
});

test('deriveFileKey: rejects bad salts', async () => {
    const { keysA } = await makeFileKeyPair(C, SALT);
    await assert.rejects(async () => keysA.deriveFileKey(new Uint8Array(15)));
    await assert.rejects(async () => keysA.deriveFileKey('0123456789abcdef'));
});

test('sealSegment/openSegment round-trip across peers (no gzip)', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const data = patternedBytes(1000);
    const ct = await C.sealSegment(fileKeyA, 3, false, data);
    const out = await C.openSegment(fileKeyB, 3, false, ct);
    assert.deepEqual(new Uint8Array(out), data);
});

test('sealSegment/openSegment round-trip with gzip on compressible data', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(CG, SALT);
    const data = new Uint8Array(64 * 1024).fill(97); // 64 KiB of "a"
    const ct = await CG.sealSegment(fileKeyA, 1, false, data, { tryGzip: true });
    assert.ok(ct.byteLength < data.length / 2, 'compressible data must shrink on the wire');
    const out = await CG.openSegment(fileKeyB, 1, false, ct);
    assert.deepEqual(new Uint8Array(out), data);
});

test('sealSegment: tryGzip without CompressionStream falls back to raw', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const data = new Uint8Array(4096).fill(97);
    const ct = await C.sealSegment(fileKeyA, 1, false, data, { tryGzip: true });
    assert.ok(ct.byteLength >= data.length, 'no CompressionStream in this realm, must send raw');
    const out = await C.openSegment(fileKeyB, 1, false, ct);
    assert.deepEqual(new Uint8Array(out), data);
});

test('sealSegment: padToSize pads with random bytes and openSegment strips it', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const data = patternedBytes(100);
    const ct = await C.sealSegment(fileKeyA, 2, true, data, { padToSize: 16384 });
    assert.equal(ct.byteLength, 16384 + 16, 'plaintext padded to bucket, plus GCM tag');
    const out = await C.openSegment(fileKeyB, 2, true, ct);
    assert.deepEqual(new Uint8Array(out), data);
});

test('sealSegment: padToSize smaller than data is ignored', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const data = patternedBytes(1024);
    const ct = await C.sealSegment(fileKeyA, 2, false, data, { padToSize: 64 });
    const out = await C.openSegment(fileKeyB, 2, false, ct);
    assert.deepEqual(new Uint8Array(out), data);
});

test('openSegment: empty payload round-trips', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const ct = await C.sealSegment(fileKeyA, 1, true, new Uint8Array(0));
    const out = await C.openSegment(fileKeyB, 1, true, ct);
    assert.equal(out.byteLength, 0);
});

test('openSegment rejects a tampered segment (bit flip)', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const ct = new Uint8Array(await C.sealSegment(fileKeyA, 1, false, patternedBytes(500)));
    ct[100] ^= 0x01;
    await assert.rejects(() => C.openSegment(fileKeyB, 1, false, ct));
});

test('openSegment rejects a reordered segment (wrong seq)', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const ct = await C.sealSegment(fileKeyA, 1, false, patternedBytes(500));
    await assert.rejects(() => C.openSegment(fileKeyB, 2, false, ct));
});

test('openSegment rejects truncation (non-final segment opened as final and vice versa)', async () => {
    const { fileKeyA, fileKeyB } = await makeFileKeyPair(C, SALT);
    const data = patternedBytes(500);
    const nonFinal = await C.sealSegment(fileKeyA, 1, false, data);
    await assert.rejects(() => C.openSegment(fileKeyB, 1, true, nonFinal),
        'a middle segment must not be accepted as the end of the file');
    const final = await C.sealSegment(fileKeyA, 2, true, data);
    await assert.rejects(() => C.openSegment(fileKeyB, 2, false, final));
});

test('openSegment rejects a segment sealed under a different file salt (re-key)', async () => {
    const { keysA, keysB } = await makeFileKeyPair(C, SALT);
    const saltOld = new Uint8Array(16).fill(1);
    const saltNew = new Uint8Array(16).fill(2);
    const data = patternedBytes(500);
    const ctOld = await C.sealSegment(await keysA.deriveFileKey(saltOld), 5, false, data);
    const ctNew = await C.sealSegment(await keysA.deriveFileKey(saltNew), 5, false, data);
    assert.notDeepEqual(new Uint8Array(ctOld), new Uint8Array(ctNew),
        'rewind re-key must change the ciphertext for the same seq and plaintext');
    const newKeyB = await keysB.deriveFileKey(saltNew);
    await assert.rejects(
        () => C.openSegment(newKeyB, 5, false, ctOld),
        'old-salt segments must not open under the new key');
});

// ---- composite hash ----

test('finalizeCompositeHash: deterministic and equal to sha256 of concatenated digests', async () => {
    const d1 = await C.sha256Bytes(patternedBytes(100));
    const d2 = await C.sha256Bytes(patternedBytes(200));
    const all = new Uint8Array(64);
    all.set(d1, 0);
    all.set(d2, 32);
    const expected = await C.sha256Hex(all);
    assert.equal(await C.finalizeCompositeHash([d1, d2]), expected);
    assert.match(expected, /^[0-9a-f]{64}$/);
});

test('finalizeCompositeHash: order matters and bad digests are rejected', async () => {
    const d1 = await C.sha256Bytes(patternedBytes(100));
    const d2 = await C.sha256Bytes(patternedBytes(200));
    assert.notEqual(
        await C.finalizeCompositeHash([d1, d2]),
        await C.finalizeCompositeHash([d2, d1]));
    await assert.rejects(() => C.finalizeCompositeHash([new Uint8Array(31)]));
});
