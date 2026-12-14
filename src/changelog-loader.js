/**
 * Release notes loader: parses src/changelog/<version>/changelog.md into the
 * JSON served by GET /api/changelog (rendered by public/js/changelog.js as the
 * "What's new" popup).
 *
 * File format (strict, a malformed file throws with its path and line):
 *
 *   # 6.1.0 - 2026-12-14
 *   ## New features
 *   - English bullet, one sentence. [abc1234, def5678]
 *   fr: Le même point en français.
 *
 * Sections are the CATEGORIES below; every bullet needs its "fr:" twin on the
 * next line; the commit list in brackets is optional. The folder name must
 * equal the version in the heading.
 */

'use strict';

const fs = require('fs');
const path = require('path');

// '## <heading>' -> key used by the client (which holds the EN/FR labels).
const CATEGORIES = {
    'New features': 'new',
    'Improvements': 'improvements',
    'Bug fixes': 'fixes',
    'Security': 'security',
    'Documentation': 'docs',
};

const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** Compare "major.minor.patch" numerically: "6.10.0" > "6.9.0". */
function compareVersions(a, b) {
    const x = String(a).split('.').map(Number);
    const y = String(b).split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d) return d < 0 ? -1 : 1;
    }
    return 0;
}

/**
 * Parse one changelog.md. `where` prefixes error messages (usually the path).
 * Returns { version, date, sections: [{ key, items: [{ en, fr, commits }] }] }.
 */
function parseChangelog(text, where = 'changelog.md') {
    const lines = text.split(/\r?\n/);
    const fail = (num, msg) => { throw new Error(`${where}:${num}: ${msg}`); };
    let release = null;
    let section = null;
    let pending = null; // bullet still waiting for its "fr:" line
    let pendingLine = 0;

    lines.forEach((raw, i) => {
        const num = i + 1;
        const line = raw.trimEnd();
        if (!line.trim()) return;
        if (pending && !line.startsWith('fr: ')) fail(num, 'expected "fr: ..." after the bullet on line ' + pendingLine);
        if (!release) {
            const m = line.match(/^# (\d+\.\d+\.\d+) - (\d{4}-\d{2}-\d{2})$/);
            if (!m) fail(num, 'first line must be "# <major.minor.patch> - <YYYY-MM-DD>"');
            release = { version: m[1], date: m[2], sections: [] };
            return;
        }
        if (line.startsWith('## ')) {
            const key = CATEGORIES[line.slice(3).trim()];
            if (!key) fail(num, 'unknown section, use one of: ' + Object.keys(CATEGORIES).join(', '));
            section = { key, items: [] };
            release.sections.push(section);
            return;
        }
        if (line.startsWith('- ')) {
            if (!section) fail(num, 'bullet before any "## <section>"');
            const m = line.slice(2).match(/^(.*?)(?:\s*\[([0-9a-f,\s]+)\])?$/);
            const en = m[1].trim();
            if (!en) fail(num, 'empty bullet');
            const commits = m[2] ? m[2].split(',').map(s => s.trim()).filter(Boolean) : [];
            pending = { en, fr: '', commits };
            pendingLine = num;
            section.items.push(pending);
            return;
        }
        if (line.startsWith('fr: ')) {
            if (!pending) fail(num, '"fr:" line without a bullet above it');
            pending.fr = line.slice(4).trim();
            pending = null;
            return;
        }
        fail(num, 'unexpected line (expected "## <section>", "- <bullet>" or "fr: <translation>")');
    });

    if (!release) fail(1, 'empty file');
    if (pending) fail(pendingLine, 'bullet without its "fr: ..." line');
    if (!release.sections.some(s => s.items.length)) fail(1, 'no bullet at all');
    return release;
}

/**
 * Load every <dir>/<version>/changelog.md, newest first. Throws on a malformed
 * file or a folder name that does not match its heading.
 */
function loadChangelogs(dir) {
    if (!fs.existsSync(dir)) return [];
    const releases = fs.readdirSync(dir)
        .filter(name => VERSION_RE.test(name))
        .map(name => {
            const file = path.join(dir, name, 'changelog.md');
            const rel = parseChangelog(fs.readFileSync(file, 'utf8'), file);
            if (rel.version !== name) throw new Error(`${file}: heading says ${rel.version}, folder says ${name}`);
            return rel;
        });
    return releases.sort((a, b) => compareVersions(b.version, a.version));
}

module.exports = { CATEGORIES, compareVersions, parseChangelog, loadChangelogs };
