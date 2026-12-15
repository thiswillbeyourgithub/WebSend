/**
 * Unit test that the dark theme keeps the light accent (public/css/style.css).
 *
 * House rule since 2026-12-14: one #8a5cf0 violet in both themes, the old
 * paler #b48bff read as pink at night. So :root is the single source of
 * --accent, --accent-rgb and --on-fill (white text on accent fills), and
 * neither dark trigger may redefine them. Static: reads the CSS.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'css', 'style.css'), 'utf8');
const block = (selector) => {
    const at = css.indexOf(selector + ' {');
    assert.ok(at >= 0, `rule ${selector} not found`);
    return css.slice(at, css.indexOf('}', at));
};

test(':root carries the house violet and white text on it', () => {
    const root = block(':root');
    assert.match(root, /--accent:\s*#8a5cf0;/);
    assert.match(root, /--accent-rgb:\s*138 92 240;/);
    assert.match(root, /--on-fill:\s*#ffffff;/);
});

test('neither dark trigger redefines the accent or the text on it', () => {
    for (const sel of [':root:not([data-theme="light"])', ':root[data-theme="dark"]']) {
        assert.doesNotMatch(block(sel), /--(accent(-rgb)?|on-fill)\s*:/, `${sel} redefines the accent`);
    }
    assert.ok(!css.includes('--d-accent') && !/b48bff/i.test(css), 'the pale dark accent is back');
});
