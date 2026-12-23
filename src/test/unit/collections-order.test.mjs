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
import { loadCollections, addFile, sectionIds, badgeOf } from '../support/collections-realm.mjs';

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
