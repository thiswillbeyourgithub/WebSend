/**
 * GET /api/changelog: release notes for the "What's new" popup, newest first,
 * with the optional ?since=X.Y.Z filter (only releases strictly newer).
 * Generated with the help of Claude Code.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, stopServer } from './helpers.mjs';

let srv;
before(async () => { srv = await startServer(); });
after(() => stopServer(srv.proc));

async function get(query = '') {
    const res = await fetch(`${srv.baseUrl}/api/changelog${query}`);
    assert.equal(res.status, 200);
    return res.json();
}

test('/api/changelog lists every release, newest first, current version included', async () => {
    const body = await get();
    assert.equal(typeof body.version, 'string');
    assert.ok(body.releases.length > 1);
    assert.equal(body.releases[0].version, body.version);
    assert.ok(body.releases[0].sections[0].items[0].fr);
});

test('/api/changelog?since keeps only strictly newer releases', async () => {
    const all = (await get()).releases.map(r => r.version);
    const since = all[1];
    const newer = (await get(`?since=${since}`)).releases.map(r => r.version);
    assert.deepEqual(newer, all.slice(0, 1));
    assert.deepEqual((await get(`?since=${all[0]}`)).releases, []);
});

test('/api/changelog ignores a malformed ?since', async () => {
    const all = await get();
    assert.deepEqual(await get('?since=abc'), all);
});
