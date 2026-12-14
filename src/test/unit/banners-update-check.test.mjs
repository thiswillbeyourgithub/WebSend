/**
 * Unit tests for js/error-banner.js (red banner stack, de-duplication, what
 * counts as an app error) and js/update-check.js (stale-tab detection: reload
 * policy on the landing page, Reload banner on the send / receive pages).
 * Generated with the help of Claude Code.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const js = (name) => readFileSync(path.resolve(__dirname, '../../public/js', name), 'utf8');

function makeDom() {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://websend.test/', runScripts: 'outside-only' });
    dom.window.eval(js('error-banner.js'));
    return dom.window;
}
const banners = (w) => [...w.document.querySelectorAll('#banners .app-banner')];

test('showErrorBanner stacks distinct messages and counts repeats', () => {
    const w = makeDom();
    w.showErrorBanner('boom');
    w.showErrorBanner('boom');
    w.showErrorBanner('other');
    assert.equal(banners(w).length, 2);
    assert.match(banners(w)[0].textContent, /boom \(×2\)/);
    assert.equal(banners(w)[0].getAttribute('role'), 'alert');
});

test('the close button removes the banner and frees the message', () => {
    const w = makeDom();
    w.showErrorBanner('boom');
    banners(w)[0].querySelector('.banner-close').click();
    assert.equal(banners(w).length, 0);
    w.showErrorBanner('boom');
    assert.doesNotMatch(banners(w)[0].textContent, /×2/);
});

test('at most 6 banners, and the message is rendered as text', () => {
    const w = makeDom();
    for (let i = 0; i < 10; i++) w.showErrorBanner(`<img src=x onerror=alert(${i})>`);
    for (let i = 0; i < 10; i++) w.showErrorBanner(`e${i}`);
    assert.equal(banners(w).length, 6);
    assert.equal(w.document.querySelector('#banners img'), null);
});

test('uncaught errors and rejections become banners, browser noise does not', () => {
    const w = makeDom();
    w.dispatchEvent(new w.ErrorEvent('error', { message: 'x is undefined', filename: 'https://websend.test/js/a.js', lineno: 7 }));
    w.dispatchEvent(new w.ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications' }));
    const reject = (reason) => {
        const ev = new w.Event('unhandledrejection');
        ev.reason = reason;
        w.dispatchEvent(ev);
    };
    reject(new Error('fetch failed'));
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    const texts = banners(w).map(b => b.firstChild.textContent);
    assert.deepEqual(texts, ['error.prefix (a.js:7)', 'error.unhandled']);
});

test('failed same-origin scripts are reported, third-party and images are not', () => {
    const w = makeDom();
    const fail = (tag, attr, url) => {
        const el = w.document.createElement(tag);
        el[attr] = url;
        w.document.body.appendChild(el);
        el.dispatchEvent(new w.Event('error'));
    };
    fail('script', 'src', '/js/missing.js');
    fail('script', 'src', 'https://umami.example/getinfo');
    fail('img', 'src', '/icons/missing.png');
    assert.equal(banners(w).length, 1);
});

test('info banner with an action button', () => {
    const w = makeDom();
    let clicked = 0;
    w.showBanner('new version', { kind: 'info', action: { label: 'Reload', onClick: () => clicked++ } });
    const b = banners(w)[0];
    assert.ok(b.classList.contains('info-banner'));
    b.querySelector('.banner-action').click();
    assert.equal(clicked, 1);
});

// ---- update-check.js ----

function loadUpdateCheck({ local, remote, autoReload, tour = false, beforeEval }) {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://websend.test/', runScripts: 'outside-only' });
    const w = dom.window;
    w.eval(js('error-banner.js'));
    w.__APP_VERSION__ = local;
    w.__TOUR_ACTIVE__ = tour;
    let reloads = 0;
    w.__reload = () => reloads++;
    w.fetch = async () => ({ ok: true, text: async () => `window.__APP_VERSION__ = '${remote}';` });
    // Run the module as if loaded by <script src=... [data-auto-reload]>, with
    // location.reload swapped for a counter (jsdom cannot navigate).
    const src = js('update-check.js').replace(/location\.reload\(\)/g, 'window.__reload()');
    const script = w.document.createElement('script');
    if (autoReload) script.setAttribute('data-auto-reload', '');
    w.document.body.appendChild(script);
    Object.defineProperty(w.document, 'currentScript', { value: script, configurable: true });
    if (beforeEval) beforeEval(w);
    w.eval(src);
    return { w, reloads: () => reloads };
}
// Wait for `load` (the first check runs then), plus a tick for the fake fetch.
const settle = async (w) => {
    if (w.document.readyState !== 'complete') await new Promise(r => w.addEventListener('load', r, { once: true }));
    await new Promise(r => setTimeout(r, 10));
};

test('landing page reloads onto a newer server version, once', async () => {
    const { w, reloads } = loadUpdateCheck({ local: '6.0.0', remote: '6.1.0', autoReload: true });
    await settle(w);
    assert.equal(reloads(), 1);
    assert.equal(JSON.parse(w.sessionStorage.getItem('websend.updateTried')).version, '6.1.0');
});

test('same version: no reload, no banner', async () => {
    const { w, reloads } = loadUpdateCheck({ local: '6.0.0', remote: '6.0.0', autoReload: true });
    await settle(w);
    assert.equal(reloads(), 0);
    assert.equal(banners(w).length, 0);
});

test('send / receive pages never reload by themselves, they show a Reload banner', async () => {
    const { w, reloads } = loadUpdateCheck({ local: '6.0.0', remote: '6.1.0', autoReload: false });
    await settle(w);
    assert.equal(reloads(), 0);
    assert.equal(banners(w).length, 1);
    banners(w)[0].querySelector('.banner-action').click();
    assert.equal(reloads(), 1);
});

test('the Reload banner is translated: first check waits for load (i18n.init runs inline later)', async () => {
    // Real pages call i18n.init() in an inline script near the end of <body>;
    // here the translator only appears at `load`, after update-check.js ran.
    const { w } = loadUpdateCheck({
        local: '6.0.0', remote: '6.1.0', autoReload: false,
        beforeEval: (win) => win.addEventListener('load', () => { win.i18n = { t: (k) => `fr:${k}` }; }),
    });
    await settle(w);
    assert.equal(banners(w)[0].firstChild.textContent, 'fr:update.available');
});

test('nothing happens while the guided tour runs', async () => {
    const { w, reloads } = loadUpdateCheck({ local: '6.0.0', remote: '6.1.0', autoReload: true, tour: true });
    await settle(w);
    assert.equal(reloads(), 0);
    assert.equal(banners(w).length, 0);
});

test('shouldReload: same version retried only after RETRY_MS or when back online', () => {
    const { w } = loadUpdateCheck({ local: '6.0.0', remote: '6.0.0', autoReload: true });
    const { shouldReload, RETRY_MS, extractAppVersion, parseTried } = w.UpdateCheck;
    const tried = { version: '6.1.0', at: 1000 };
    assert.equal(shouldReload('6.0.0', '6.1.0', null, 2000, false), true);
    assert.equal(shouldReload('6.0.0', '6.1.0', tried, 2000, false), false);
    assert.equal(shouldReload('6.0.0', '6.1.0', tried, 2000, true), true);
    assert.equal(shouldReload('6.0.0', '6.1.0', tried, 1000 + RETRY_MS, false), true);
    assert.equal(shouldReload('6.0.0', null, null, 2000, false), false);
    assert.equal(extractAppVersion("window.__APP_VERSION__ = '6.1.0';"), '6.1.0');
    assert.equal(parseTried('not json'), null);
});
