/**
 * Unit tests for the guided tour: js/tour.js (the generic engine) and
 * js/tour-steps.js (WebSend's steps and when they auto-run).
 *
 * The anchor test is the fast guard against a renamed id or class silently
 * breaking a step: every selector a step targets must match an element of the
 * page it belongs to (HTML plus the sidebar that sidebar.js builds). The full
 * walk with real clicks is tools/tour_walk.py.
 * Generated with the help of Claude Code.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(__dirname, '../../public');
const js = (name) => readFileSync(path.join(PUBLIC, 'js', name), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const I18N_STUB = 'window.i18n = { t: (k) => k, applyTranslations() {} };';
const PAGE_FILE = { index: 'index.html', send: 'send.html', receive: 'receive.html' };

/** A page's real markup with its sidebar built, scripts not run. */
function pageDom(page, url = 'https://websend.test/' + PAGE_FILE[page]) {
    const html = readFileSync(path.join(PUBLIC, PAGE_FILE[page]), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.eval(I18N_STUB);
    w.eval(js('sidebar.js'));
    w.buildSidebar();
    return w;
}

test('every tour step targets an element that exists on its page', () => {
    const steps = pageDom('index');
    steps.eval(js('tour-steps.js'));
    const STEPS = steps.WebSendTour.STEPS;
    assert.deepEqual(Object.keys(STEPS).sort(), ['index', 'receive', 'send']);
    for (const [page, list] of Object.entries(STEPS)) {
        const w = pageDom(page);
        for (const step of list) {
            assert.ok(step.id && step.text, `${page}: step without id or text`);
            if (step.target) assert.ok(w.document.querySelector(step.target), `${page}/${step.id}: "${step.target}" matches nothing`);
        }
    }
});

test('every tour string has an English and a French translation', () => {
    const src = js('i18n.js');
    const keys = ['menu.tour', 'about.tour', 'tour.back', 'tour.skip', 'tour.next', 'tour.done'];
    // The steps call t('tour.<page>.<id>'): collect them from the source.
    for (const m of js('tour-steps.js').matchAll(/t\('(tour\.[a-z]+\.[a-z]+)'\)/g)) keys.push(m[1]);
    for (const k of keys) {
        const n = src.split(`'${k}':`).length - 1;
        assert.equal(n, 2, `${k}: expected 2 translations (en, fr), found ${n}`);
    }
});

/** A bare page for the engine, where every connected, non-hidden element has a box. */
function engineDom(body) {
    const dom = new JSDOM(`<!doctype html><body>${body}</body>`, { url: 'https://websend.test/', runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    w.Element.prototype.getClientRects = function () { return this.isConnected && !this.closest('.hidden') ? [{}] : []; };
    w.Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50 });
    w.Element.prototype.scrollIntoView = () => {};
    w.eval(js('tour.js'));
    return w;
}
const q = (w, sel) => w.document.querySelector(sel);
const tourNodes = (w) => w.document.querySelectorAll('.tour-ring, .tour-shield, .tour-bubble').length;

test('the engine walks the steps, skips a missing target and cleans up', async () => {
    const w = engineDom('<button id="a">A</button><button id="b">B</button>');
    const ended = [];
    const log = [];
    w.Tour.start([
        { id: 'one', text: 'first' },
        { id: 'gone', target: '#nope', text: 'never shown' },
        { id: 'two', target: '#a', text: () => 'second', before: () => log.push('before two'), after: () => log.push('after two') },
    ], { labels: { next: 'N', done: 'D' }, onEnd: (reason, step) => ended.push([reason, step]) });
    await sleep(0);
    assert.equal(w.__TOUR_ACTIVE__, true);
    assert.ok(w.document.body.classList.contains('touring'));
    assert.equal(q(w, '.tour-text').textContent, 'first');
    assert.ok(q(w, '.tour-back').disabled, 'no Back on the first step');
    q(w, '.tour-next').click();
    await sleep(0);
    assert.equal(w.Tour.state().id, 'two', 'the step without a target was skipped');
    assert.equal(q(w, '.tour-next').textContent, 'D');
    q(w, '.tour-back').click();
    await sleep(0);
    assert.equal(w.Tour.state().id, 'one', 'Back skips the missing target too');
    q(w, '.tour-next').click();
    await sleep(0);
    q(w, '.tour-next').click();
    await sleep(0);
    assert.deepEqual(ended, [['done', 'two']]);
    assert.deepEqual(log, ['before two', 'after two', 'before two', 'after two']);
    assert.equal(w.Tour.state(), null);
    assert.equal(tourNodes(w), 0);
    assert.equal(w.__TOUR_ACTIVE__, false);
    assert.ok(!w.document.body.classList.contains('touring'));
});

test('an interactive step waits for the click on its target', async () => {
    const w = engineDom('<button id="gear">G</button>');
    let opened = 0;
    q(w, '#gear').addEventListener('click', () => { opened += 1; });
    w.Tour.start([{ id: 'gear', target: '#gear', interactive: true, text: 'tap it' }, { id: 'end', text: 'bye' }], {});
    await sleep(0);
    assert.ok(q(w, '.tour-next').disabled, 'Next waits for the action');
    q(w, '#gear').click();
    await sleep(5);
    assert.equal(opened, 1, "the app's own handler ran");
    assert.equal(w.Tour.state().id, 'end');
    w.Tour.stop();
});

test('Esc ends the tour and undoes the current step', async () => {
    const w = engineDom('<button id="a">A</button>');
    let undone = false;
    let reason = null;
    w.Tour.start([{ id: 'a', target: '#a', text: 'x', after: () => { undone = true; } }], { onEnd: (r) => { reason = r; } });
    await sleep(0);
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(reason, 'skip');
    assert.ok(undone);
    assert.equal(tourNodes(w), 0);
});

test('the tour ends when the page leaves the toured screen', async () => {
    const w = engineDom('<div id="screen"><button id="a">A</button></div>');
    let alive = true;
    let reason = null;
    w.Tour.start([{ id: 'a', text: 'no target' }], { alive: () => alive, onEnd: (r) => { reason = r; } });
    await sleep(0);
    alive = false; // e.g. the receiver paired mid-tour
    await sleep(400);
    assert.equal(reason, 'page-changed');
    assert.equal(w.__TOUR_ACTIVE__, false);
});

/** Load tour-steps.js on `url` with a recording Tour, and report whether it auto-started. */
function autoStarts(url, { seen = false, scanHidden = false } = {}) {
    const page = url.includes('/send') ? 'send' : 'index';
    const w = pageDom(page, url);
    if (scanHidden) w.document.getElementById('step-scan').classList.add('hidden');
    if (seen) w.localStorage.setItem('websend.tourSeen.' + page, '1');
    const started = [];
    w.Tour = { start: (steps) => started.push(steps.map((s) => s.id)) };
    w.eval(js('tour-steps.js'));
    w.WebSendTour.maybeAutoStart();
    return { started: started.length > 0, url: w.location.href, seen: w.localStorage.getItem('websend.tourSeen.' + page) };
}

test('auto-start: once per page, never over a pairing, always with ?tour=1', () => {
    const first = autoStarts('https://websend.test/send.html');
    assert.ok(first.started, 'first visit of the send page');
    assert.equal(first.seen, '1', 'marked seen as soon as it starts');
    assert.ok(!autoStarts('https://websend.test/send.html', { seen: true }).started, 'seen: not again');
    assert.ok(!autoStarts('https://websend.test/send/ROOM1234', {}).started, 'an invite link is a pairing in progress');
    assert.ok(!autoStarts('https://websend.test/send.html', { scanHidden: true }).started, 'not once the scan screen is gone');
    const replay = autoStarts('https://websend.test/?tour=1&x=2', { seen: true });
    assert.ok(replay.started, '?tour=1 replays it even when seen');
    assert.equal(replay.url, 'https://websend.test/?x=2', '?tour=1 is dropped from the URL');
});

test('an invite arrival suppresses auto-tours for the rest of the tab session', () => {
    // The invite page itself sets the suppression flag at parse time.
    for (const [page, url] of [['send', 'https://websend.test/send/ROOM1234'], ['receive', 'https://websend.test/receive/ROOM1234']]) {
        const w = pageDom(page, url);
        w.Tour = { start: () => { throw new Error('must not auto-start on an invite'); } };
        w.eval(js('tour-steps.js'));
        assert.equal(w.sessionStorage.getItem('websend.tourSuppress'), '1', `${url} sets the flag`);
        w.WebSendTour.maybeAutoStart();
    }
    // Later same-tab navigations (Back link to /, then Send again): the flag
    // travels with the tab's sessionStorage, so no page auto-starts a tour.
    for (const [page, url] of [['index', 'https://websend.test/'], ['send', 'https://websend.test/send.html'], ['receive', 'https://websend.test/receive.html']]) {
        const w = pageDom(page, url);
        w.sessionStorage.setItem('websend.tourSuppress', '1');
        const started = [];
        w.Tour = { start: (steps) => started.push(steps) };
        w.eval(js('tour-steps.js'));
        w.WebSendTour.maybeAutoStart();
        assert.equal(started.length, 0, `${page}: no auto-tour after an invite arrival`);
        assert.equal(w.localStorage.getItem('websend.tourSeen.' + page), null, `${page}: not even marked seen`);
    }
});

test('?tour=1 still forces a replay despite invite suppression', () => {
    const w = pageDom('index', 'https://websend.test/?tour=1');
    w.sessionStorage.setItem('websend.tourSuppress', '1');
    const started = [];
    w.Tour = { start: (steps) => started.push(steps) };
    w.eval(js('tour-steps.js'));
    w.WebSendTour.maybeAutoStart();
    assert.equal(started.length, 1, 'an explicit ?tour=1 wins over the suppression');
});
