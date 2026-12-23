/**
 * Unit tests for the export modal's editable filename (receive-export.js).
 *
 * The modal suggests a default filename (brand or collection prefix + date +
 * format extension, `_ocr_` infix when OCR is on). The field tracks the
 * default while untouched; once the user types a name, format/OCR changes
 * keep the base and only adopt the new extension, and the exported download
 * always carries the extension of its real format.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.resolve(__dirname, '../../public');

/** Real receive.html markup (scripts stripped) with receive-export.js loaded. */
function loadExportModal() {
    const html = readFileSync(path.join(PUBLIC, 'receive.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
    const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://localhost/receive.html' });
    const win = dom.window;
    win.i18n = {
        t: (k) => k,
        getLocale: () => 'en',
        getBrandSlug: () => 'websend',
    };
    win.logger = { info: () => {}, warn: () => {}, error: () => {}, success: () => {}, debug: () => {} };
    win.showToast = () => {};
    win.eval(readFileSync(path.join(PUBLIC, 'js', 'receive-export.js'), 'utf8'));
    win.ReceiveExport.attach({
        receivedImagesRef: [],
        i18n: win.i18n,
        logger: win.logger,
        getSelectedImageIndices: () => [],
        updateExportButton: () => {},
        getCollectionById: () => null,
    });
    win.ReceiveExport.init();
    return win;
}

const field = (win) => win.document.getElementById('export-filename');
const segBtn = (win, fmt) => win.document.querySelector(`.export-seg-btn[data-format="${fmt}"]`);

test('the modal prefills the filename field with the default PDF name', () => {
    const win = loadExportModal();
    win.ReceiveExport.openExportModal();
    assert.match(field(win).value, /^websend_\d{4}-\d{2}-\d{2}\.pdf$/);
});

test('an untouched field tracks format and OCR changes exactly', () => {
    const win = loadExportModal();
    win.ReceiveExport.openExportModal();

    segBtn(win, 'zip').click();
    assert.match(field(win).value, /^websend_\d{4}-\d{2}-\d{2}\.zip$/, 'ZIP default');

    segBtn(win, 'pdf').click();
    win.document.getElementById('export-ocr').click();
    assert.match(field(win).value, /^websend_ocr_\d{4}-\d{2}-\d{2}\.pdf$/, 'OCR infix appears');

    win.document.getElementById('export-ocr').click();
    assert.match(field(win).value, /^websend_\d{4}-\d{2}-\d{2}\.pdf$/, 'OCR infix disappears');
});

test('a customized name keeps its base and only adopts the new extension', () => {
    const win = loadExportModal();
    win.ReceiveExport.openExportModal();

    field(win).value = 'my scan.pdf';
    segBtn(win, 'zip').click();
    assert.equal(field(win).value, 'my scan.zip', 'base kept, extension follows the format');

    segBtn(win, 'pdf').click();
    assert.equal(field(win).value, 'my scan.pdf');

    // Reopening the modal resets the field to the default suggestion.
    win.ReceiveExport.openExportModal();
    assert.match(field(win).value, /^websend_\d{4}-\d{2}-\d{2}\.pdf$/);
});

test('sanitizeExportFilename strips dangerous characters and falls back', () => {
    const win = loadExportModal();
    const s = win.ReceiveExport.sanitizeExportFilename;
    assert.equal(s('../../etc/passwd', 'f'), '.. etc passwd', 'path separators become spaces');
    assert.equal(s('a/b\\c:d*e?f"g<h>i|j.pdf', 'f'), 'a b c d e f g h i j.pdf');
    assert.equal(s('...hidden', 'f'), 'hidden', 'leading dots stripped');
    assert.equal(s('   ', 'fallback.pdf'), 'fallback.pdf', 'empty falls back');
    assert.equal(s(null, 'fallback.pdf'), 'fallback.pdf');
    assert.equal(s('x'.repeat(200), 'f').length, 120, 'length bounded');
    assert.equal(s('my  scan\t.pdf', 'f'), 'my scan .pdf', 'whitespace collapsed');
});

test('withExtension forces the extension of the real format', () => {
    const win = loadExportModal();
    const w = win.ReceiveExport.withExtension;
    assert.equal(w('foo.zip', 'bar.pdf'), 'foo.pdf');
    assert.equal(w('foo', 'bar.pdf'), 'foo.pdf');
    assert.equal(w('a.b.pdf', 'bar.zip'), 'a.b.zip');
    assert.equal(w('foo.pdf', 'bar.pdf'), 'foo.pdf');
});
