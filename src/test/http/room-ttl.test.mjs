/**
 * Room TTL behavior: signaling-only rooms expire a fixed ROOM_TTL after
 * creation (anti-squatting), while relay activity refreshes
 * room.lastActivity so an in-flight transfer outlives the TTL. Runs the
 * real server with an env-shrunk TTL and cleanup interval
 * (WEBSEND_ROOM_TTL_MS / WEBSEND_ROOM_CLEANUP_INTERVAL_MS).
 *
 * Latency-aware: the TTL is short (600 ms) to keep the file fast, which
 * is shorter than a localhost round trip on a loaded machine (pre-push
 * runs every HTTP file in parallel). So an "alive" assertion is only
 * enforced when the server provably could not have crossed the TTL yet
 * (see expectAlive), and a scenario that was too slow to conclude is
 * retried instead of reported as a failure.
 *
 * Generated with the help of Claude Code.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, stopServer, lpHandshake, lpUp, lpDown } from './helpers.mjs';

const TTL_MS = 600;
const CLEANUP_MS = 100;
const MAX_ATTEMPTS = 5;

let srv;

before(async () => {
    srv = await startServer({
        TEST_DISABLE_RATE_LIMIT: '1',
        WEBSEND_ROOM_TTL_MS: String(TTL_MS),
        WEBSEND_ROOM_CLEANUP_INTERVAL_MS: String(CLEANUP_MS),
    });
});
after(() => stopServer(srv.proc));

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Thrown when a probe came back too late to say anything about the TTL.
class TooSlow extends Error {}

// Runs a scenario, rerunning it from scratch (fresh room) when it was too
// slow to conclude. Real assertion failures propagate on the first attempt.
// Each retry is reported as a test diagnostic so load-induced reruns stay
// visible in the output.
async function withRetries(t, scenario) {
    const slowRuns = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
            return await scenario();
        } catch (err) {
            if (!(err instanceof TooSlow)) throw err;
            slowRuns.push(err.message);
            t.diagnostic(`attempt ${attempt} inconclusive (${err.message})`);
        }
    }
    assert.fail(`machine too loaded: all ${MAX_ATTEMPTS} attempts were inconclusive:\n  ${slowRuns.join('\n  ')}`);
}

// `since` is a Date.now() taken right BEFORE the request that set the
// server's TTL reference (room creation or a relayed frame), so the
// server's reference is >= since. The probe was handled before its
// response arrived, so if that happened less than TTL_MS after `since`,
// the server's age check (now - reference > TTL) cannot have fired yet
// and anything but `expected` is a real bug. Past that, a mismatch is
// inconclusive. Example: since=1000, response at 1450 -> 450 < 600, a
// 401 fails the test; response at 2836 -> 1836 >= 600, a 401 throws
// TooSlow and the scenario is retried.
async function expectAlive(since, request, expected, message) {
    const res = await request();
    if (res.status === expected) return res;
    const elapsed = Date.now() - since;
    if (elapsed >= TTL_MS) throw new TooSlow(`${message}: probe answered ${elapsed} ms after the last refresh`);
    assert.equal(res.status, expected, message);
}

// Every room gets an offer stored right away so GET /offer serves as the
// liveness probe: 200 while the room exists, 401 once cleaned up
// (validateRoomSecret answers a missing room with the same 401 as a bad
// secret, so room existence is not enumerable).
async function newRoom() {
    const since = Date.now();
    const res = await fetch(`${srv.baseUrl}/api/rooms`, { method: 'POST' });
    const { roomId, secret, hostSecret } = await res.json();
    await expectAlive(since, () => fetch(`${srv.baseUrl}/api/rooms/${roomId}/offer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Room-Secret': hostSecret },
        body: JSON.stringify({ type: 'offer', sdp: 'v=0\r\n' }),
    }), 200, 'offer stored within the TTL');
    return { roomId, secret, hostSecret, since };
}

function getOffer(roomId, secret) {
    return fetch(`${srv.baseUrl}/api/rooms/${roomId}/offer`, {
        headers: { 'X-Room-Secret': secret },
    });
}

// Opens both relay slots. The handshake does not refresh the TTL, so the
// reference is still the room creation.
async function openRelay({ roomId, secret, hostSecret, since }) {
    const a = await expectAlive(since, () => lpHandshake(srv.baseUrl, roomId, hostSecret), 200, 'host handshake within the TTL');
    const b = await expectAlive(since, () => lpHandshake(srv.baseUrl, roomId, secret), 200, 'sender handshake within the TTL');
    return { a: await a.json(), b: await b.json() };
}

test('signaling-only room expires a fixed TTL after creation', (t) => withRetries(t, async () => {
    const { roomId, secret, since } = await newRoom();
    await expectAlive(since, () => getOffer(roomId, secret), 200, 'alive within the TTL');
    await sleep(TTL_MS + 3 * CLEANUP_MS);
    assert.equal((await getOffer(roomId, secret)).status, 401, 'gone after the TTL');
}));

test('relayed frames keep a room alive well past the TTL; silence then expires it', (t) => withRetries(t, async () => {
    const room = await newRoom();
    const { roomId, secret, hostSecret } = room;
    const { a, b } = await openRelay(room);

    // Simulate an in-flight transfer for ~3x the TTL: one frame every
    // TTL/3, drained by the peer so the queue never fills. Each frame
    // moves the reference forward, so a server that did not refresh
    // lastActivity would 401 a frame sent < TTL after the previous one.
    let since = room.since;
    const deadline = Date.now() + 3 * TTL_MS;
    while (Date.now() < deadline) {
        const sent = Date.now();
        await expectAlive(since, () => lpUp(srv.baseUrl, roomId, hostSecret, a.token, Buffer.from([1, 2, 3]), true),
            204, 'the room must not expire while frames flow');
        since = sent;
        await lpDown(srv.baseUrl, roomId, secret, b.token, false);
        await sleep(TTL_MS / 3);
    }
    await expectAlive(since, () => getOffer(roomId, secret), 200, 'an active relay room outlives the fixed TTL');

    // Once the transfer stops, the idle TTL applies again.
    await sleep(TTL_MS + 3 * CLEANUP_MS);
    assert.equal((await getOffer(roomId, secret)).status, 401, 'a silent relay room still dies after the TTL');
}));

test('empty down-polls alone do not keep a relay room alive', (t) => withRetries(t, async () => {
    const room = await newRoom();
    const { roomId, secret } = room;
    const { b } = await openRelay(room);

    // Poll (without any frames flowing) for ~2x the TTL.
    const deadline = Date.now() + 2 * TTL_MS;
    let lastStatus = 0;
    while (Date.now() < deadline) {
        lastStatus = (await lpDown(srv.baseUrl, roomId, secret, b.token, false)).status;
        await sleep(TTL_MS / 4);
    }
    assert.equal((await getOffer(roomId, secret)).status, 401,
        `a squatter polling an idle slot must not refresh the TTL (last poll: ${lastStatus})`);
}));
