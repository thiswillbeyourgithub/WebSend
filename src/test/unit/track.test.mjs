/**
 * Unit tests for js/track.js: umami forwarding is a no-op without the tracker,
 * and delegated click labels never leak button text or link targets (received
 * files carry user file names).
 * Generated with the help of Claude Code.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.resolve(__dirname, '../../public/js/track.js'), 'utf8');

function makeDom(html, withUmami = true) {
    const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { runScripts: 'outside-only' });
    const w = dom.window;
    const sent = [];
    if (withUmami) w.umami = { track: (name, data) => sent.push([name, data]) };
    w.eval(SRC);
    return { w, sent };
}

test('trackEvent is a silent no-op without umami, and survives a throwing tracker', () => {
    const { w } = makeDom('', false);
    assert.doesNotThrow(() => w.trackEvent('pair', { role: 'send' }));
    w.umami = { track: () => { throw new Error('blocked'); } };
    assert.doesNotThrow(() => w.trackEvent('pair'));
});

test('trackEvent forwards name and data to umami', () => {
    const { w, sent } = makeDom('');
    w.trackEvent('pair', { role: 'receive' });
    assert.deepEqual(sent, [['pair', { role: 'receive' }]]);
});

test('click labels come from data-track / id / aria-label, indices stripped', () => {
    const { w, sent } = makeDom(`
        <button id="sidebar-whatsnew-btn"><span>What's new</span></button>
        <button id="card-menu-btn-3">⋮</button>
        <button aria-label="Close">×</button>
        <div data-track="drop-zone">x</div>`);
    for (const sel of ['#sidebar-whatsnew-btn span', '#card-menu-btn-3', '[aria-label]', '[data-track]']) {
        w.document.querySelector(sel).click();
    }
    assert.deepEqual(sent.map(([, d]) => d.target), ['sidebar-whatsnew-btn', 'card-menu-btn', 'Close', 'drop-zone']);
});

test('no event for text-only buttons or links (they may show a file name)', () => {
    const { w, sent } = makeDom('<button>scan_patient_dupont.jpg</button><a href="blob:x" download="scan.pdf">scan.pdf</a>');
    w.document.querySelector('button').click();
    w.document.querySelector('a').dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.deepEqual(sent, []);
});
