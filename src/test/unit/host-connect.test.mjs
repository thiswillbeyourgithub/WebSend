/**
 * Unit tests for js/host-connect.js: the signaling-host helpers shared by
 * receive.html (normal flow) and send.html (reverse mode, a sender
 * without a camera shows the QR).
 *
 * Covers: the invite URL shape for both pages (and refusal of any other
 * page), publishOffer creating a room vs reusing one (same-room
 * reconnect must keep the room id and both secrets so an already shown
 * QR stays valid), awaitJoiner routing RoomGoneError vs other errors,
 * wire() copying only the known callbacks, sendWithRetry, and freezing.
 *
 * Built with Claude Code (Opus 5.5).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule, publicJs } from '../support/load-browser-module.mjs';

async function load() {
    const win = await loadBrowserModule(publicJs('host-connect.js'), { setTimeout, clearTimeout });
    return win.HostConnect;
}

const silentLogger = { info() {}, warn() {}, error() {}, success() {} };

/** Minimal host-side transport double recording the signaling calls. */
function fakeRtc({ answerError = null } = {}) {
    return {
        calls: [],
        roomId: null,
        roomSecret: null,
        async createRoom() {
            this.calls.push('createRoom');
            this.roomId = 'ABC123';
            this.roomSecret = 'host-secret';
            return { roomId: 'ABC123', secret: 'joiner-secret', hostSecret: 'host-secret' };
        },
        async createOfferAndStore() { this.calls.push(`offer:${this.roomId}:${this.roomSecret}`); },
        waitForAnswer() {
            this.calls.push('waitForAnswer');
            return answerError ? Promise.reject(answerError) : Promise.resolve();
        },
    };
}

test('buildInviteUrl: send page (normal flow) and receive page (reverse mode)', async () => {
    const H = await load();
    const base = { origin: 'https://ws.example', roomId: 'ABC123', joinerSecret: 'S', qrSecret: 'K' };
    assert.equal(H.buildInviteUrl({ ...base, page: 'send' }), 'https://ws.example/send/ABC123#S:K');
    assert.equal(H.buildInviteUrl({ ...base, page: 'receive' }), 'https://ws.example/receive/ABC123#S:K');
    // Any other page would produce an invite no parser accepts: fail loudly.
    assert.throws(() => H.buildInviteUrl({ ...base, page: 'admin' }));
});

test('publishOffer without reuse creates a room and returns the joiner secret', async () => {
    const H = await load();
    const rtc = fakeRtc();
    const secret = await H.publishOffer(rtc, null);
    assert.equal(secret, 'joiner-secret');
    assert.deepEqual(rtc.calls, ['createRoom', 'offer:ABC123:host-secret']);
});

test('publishOffer with reuse keeps the room and both secrets (no new room)', async () => {
    const H = await load();
    const rtc = fakeRtc();
    const secret = await H.publishOffer(rtc, { roomId: 'ZZZ999', hostSecret: 'h2', joinerSecret: 'j2' });
    assert.equal(secret, 'j2');
    assert.deepEqual(rtc.calls, ['offer:ZZZ999:h2']);
});

test('awaitJoiner routes RoomGoneError to onRoomGone and other errors to onError', async () => {
    const H = await load();
    const gone = Object.assign(new Error('gone'), { name: 'RoomGoneError' });
    const seen = [];
    H.awaitJoiner(fakeRtc({ answerError: gone }), {
        logger: silentLogger, onRoomGone: () => seen.push('gone'), onError: () => seen.push('err'),
    });
    H.awaitJoiner(fakeRtc({ answerError: new Error('boom') }), {
        logger: silentLogger, onRoomGone: () => seen.push('gone'), onError: () => seen.push('err'),
    });
    H.awaitJoiner(fakeRtc(), {
        logger: silentLogger, onRoomGone: () => seen.push('gone'), onError: () => seen.push('err'),
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(seen.sort(), ['err', 'gone']);
});

test('wire copies only the known transport callbacks', async () => {
    const H = await load();
    const rtc = {};
    const onConnected = () => {};
    H.wire(rtc, { onConnected, onBogus: () => {}, onMessage: 'not-a-function' });
    assert.equal(rtc.onConnected, onConnected);
    assert.equal(rtc.onBogus, undefined);
    assert.equal(rtc.onMessage, undefined);
});

test('sendWithRetry retries until the channel accepts, then gives up', async () => {
    const H = await load();
    let attempts = 0;
    const flaky = { sendMessage: () => (++attempts >= 3) };
    assert.equal(await H.sendWithRetry(flaky, { type: 'x' }, 'x', silentLogger), true);
    assert.equal(attempts, 3);
    const dead = { sendMessage: () => false };
    assert.equal(await H.sendWithRetry(dead, { type: 'x' }, 'x', silentLogger), false);
});

test('window.HostConnect is frozen', async () => {
    const H = await load();
    assert.ok(Object.isFrozen(H));
    const original = H.buildInviteUrl;
    try { H.buildInviteUrl = () => 'https://evil.example/'; } catch (_) {}
    assert.equal(H.buildInviteUrl, original);
});
