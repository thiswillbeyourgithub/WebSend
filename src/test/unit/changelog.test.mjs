/**
 * Unit tests for changelog-loader.js (the strict changelog.md parser behind
 * GET /api/changelog) plus "the check": the real src/changelog/ tree must
 * load and hold an entry for the version in package.json, so a version bump
 * without release notes fails `npm test` (and therefore the pre-push hook).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(__dirname, '../..');
const { compareVersions, parseChangelog, loadChangelogs } = require(path.join(SRC, 'changelog-loader.js'));
const { version: APP_VERSION } = require(path.join(SRC, 'package.json'));

const GOOD = [
    '# 6.1.0 - 2026-12-14',
    '## New features',
    '- Day and night theme. [ead9181, 94faa85]',
    'fr: Thème jour et nuit.',
    '',
    '## Bug fixes',
    '- Language detection walks navigator.languages.',
    'fr: La détection de langue parcourt navigator.languages.',
].join('\n');

test('parseChangelog: well-formed file', () => {
    const rel = parseChangelog(GOOD);
    assert.equal(rel.version, '6.1.0');
    assert.equal(rel.date, '2026-12-14');
    assert.deepEqual(rel.sections.map(s => s.key), ['new', 'fixes']);
    assert.deepEqual(rel.sections[0].items[0], {
        en: 'Day and night theme.', fr: 'Thème jour et nuit.', commits: ['ead9181', '94faa85'],
    });
    assert.deepEqual(rel.sections[1].items[0].commits, []);
});

const BAD = {
    'bad heading': GOOD.replace('# 6.1.0 - 2026-12-14', '# v6.1 (2026-12-14)'),
    'unknown section': GOOD.replace('## Bug fixes', '## Misc'),
    'missing fr line': GOOD.replace('fr: Thème jour et nuit.\n', ''),
    'fr without bullet': GOOD.replace('## New features\n', '## New features\nfr: orphan\n'),
    'bullet before section': '# 6.1.0 - 2026-12-14\n- x\nfr: x',
    'stray line': GOOD + '\nhello',
    'no bullet': '# 6.1.0 - 2026-12-14\n## New features',
    'empty file': '',
};
for (const [name, text] of Object.entries(BAD)) {
    test(`parseChangelog throws on ${name}, with file:line`, () => {
        assert.throws(() => parseChangelog(text, 'x.md'), /^Error: x\.md:\d+: /);
    });
}

test('compareVersions is numeric, not lexical', () => {
    assert.equal(compareVersions('6.10.0', '6.9.0'), 1);
    assert.equal(compareVersions('5.0.0', '6.0.0'), -1);
    assert.equal(compareVersions('6.0.0', '6.0.0'), 0);
});

test('the real changelog tree loads, newest first, without em-dashes', () => {
    const releases = loadChangelogs(path.join(SRC, 'changelog'));
    assert.ok(releases.length > 0);
    for (let i = 1; i < releases.length; i++) {
        assert.equal(compareVersions(releases[i - 1].version, releases[i].version), 1);
    }
    for (const rel of releases) {
        for (const item of rel.sections.flatMap(s => s.items)) {
            assert.ok(item.fr, `${rel.version}: empty fr for "${item.en}"`);
            assert.ok(!/—/.test(item.en + item.fr), `${rel.version}: em-dash in "${item.en}"`);
        }
    }
});

test(`package.json version ${APP_VERSION} has a changelog entry`, () => {
    const releases = loadChangelogs(path.join(SRC, 'changelog'));
    assert.ok(
        releases.some(r => r.version === APP_VERSION),
        `add src/changelog/${APP_VERSION}/changelog.md before bumping the version`,
    );
});
