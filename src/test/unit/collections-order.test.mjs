/**
 * Unit tests for the receive page's collection ordering and badge numbering
 * in collections.js.
 *
 * New documents must append at the BOTTOM (Document 1 stays on top), so the
 * visual order matches the arrival order. Badges follow the visual
 * top-to-bottom order, which is also the export order
 * (getSelectedImageIndices walks the DOM): in the normal flow that equals
 * the arrival number, matching the sender's photo order.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../public/js/collections.js');
const moduleSource = readFileSync(modulePath, 'utf8');

function loadCollections() {
    const dom = new JSDOM('<!doctype html><html><body><div id="main"></div></body></html>', {
        runScripts: 'outside-only',
        url: 'http://localhost/',
    });
    const win = dom.window;
    win.logger = { info: () => {}, warn: () => {}, error: () => {}, success: () => {}, debug: () => {} };
    // Stub ReceiveCard.renderCard with the classes/attributes collections.js
    // looks up: .received-image-item, data-image-index, data-collection-id,
    // a .image-badge numbered like the real card (arrival number) and the
    // .drag-handle setupDragEvents requires.
    win.ReceiveCard = {
        revokeCardUrls: () => {},
        renderCard: ({ imageIndex, collectionId }) => {
            const item = win.document.createElement('div');
            item.className = 'received-image-item';
            item.setAttribute('data-image-index', String(imageIndex));
            item.setAttribute('data-collection-id', String(collectionId));
            const badge = win.document.createElement('span');
            badge.className = 'image-badge';
            badge.textContent = `#${imageIndex + 1}`;
            const handle = win.document.createElement('span');
            handle.className = 'drag-handle';
            item.append(badge, handle);
            return item;
        },
    };
    win.eval(moduleSource);
    const receivedImages = [{ name: 'a.png' }, { name: 'b.png' }];
    win.Collections.attach({
        receivedImagesRef: receivedImages,
        mainContainer: win.document.getElementById('main'),
        i18n: { t: (k) => k },
    });
    return { win, receivedImages };
}

/** Add a card for receivedImages[idx] into collection colId, as receive-flow does. */
function addFile(win, receivedImages, idx, colId) {
    win.Collections.getById(colId).images.push(receivedImages[idx]);
    win.Collections.addReceivedFile('blob:x', receivedImages[idx].name, idx, colId, 'image', 100);
}

const sectionIds = (win) => [...win.document.querySelectorAll('.collection-section')]
    .map(s => s.getAttribute('data-collection-id'));
const badgeOf = (win, idx) => win.document
    .querySelector(`.received-image-item[data-image-index="${idx}"] .image-badge`).textContent;

test('new collections append at the bottom: Document 1 stays on top', () => {
    const { win } = loadCollections();
    const id0 = win.Collections.createNew();
    const id1 = win.Collections.createNew();
    const id2 = win.Collections.createNew();
    assert.deepEqual(sectionIds(win), [String(id0), String(id1), String(id2)],
        'sections must appear in creation order, newest at the bottom');
});

test('badges renumber top-to-bottom after moving an image between collections', () => {
    const { win, receivedImages } = loadCollections();
    const col0 = win.Collections.createNew();
    const col1 = win.Collections.createNew();
    addFile(win, receivedImages, 0, col0); // card A, badge #1
    addFile(win, receivedImages, 1, col1); // card B, badge #2

    // Drag A (first received) down into Document 2, below B.
    win.Collections.moveImage(0, col1);

    assert.deepEqual(sectionIds(win), [String(col0), String(col1)], 'collection order is unchanged');
    assert.equal(badgeOf(win, 1), '#1', 'B is now the first card visually');
    assert.equal(badgeOf(win, 0), '#2', 'A moved below B');
});
