/**
 * Unit tests for the receive page's drag-and-drop "new document" drop zone
 * in collections.js (mouse and touch paths).
 *
 * The zone must sit at the very BOTTOM, below every document, on every
 * drag (collections created since the last drag would otherwise push it
 * up), and dropping an image on it must create document n+1 WITHOUT
 * stealing the active collection: photos still arriving in the ongoing
 * batch belong to the collection they were being received into, not to
 * the document the user just created by dragging.
 *
 * The tests drive the real DOM event wiring (dragstart/drop/dragend on
 * cards and the zone, touchstart/touchend on the drag handle) instead of
 * calling private helpers, so the listener binding is covered too.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    loadCollections, addFile, sectionIds, fakeDataTransfer, dispatchDrag,
} from '../support/collections-realm.mjs';

const zoneOf = (win) => win.document.getElementById('new-document-drop-zone');
const cardOf = (win, idx) => win.document
    .querySelector(`.received-image-item[data-image-index="${idx}"]`);

test('mouse: the drop zone is re-appended at the very bottom on every drag', () => {
    const { win, receivedImages } = loadCollections();
    const col0 = win.Collections.createNew();
    addFile(win, receivedImages, 0, col0);
    const card = cardOf(win, 0);
    const dt = fakeDataTransfer();
    const main = win.document.getElementById('main');

    // First drag: zone created and shown at the bottom.
    dispatchDrag(win, card, 'dragstart', dt);
    const zone = zoneOf(win);
    assert.ok(zone, 'dragstart shows the new-document drop zone');
    assert.equal(zone.style.display, 'flex');
    assert.equal(main.lastElementChild, zone, 'zone is the last element while dragging');
    dispatchDrag(win, card, 'dragend', dt);
    assert.equal(zone.style.display, 'none', 'dragend hides the zone');

    // A new collection arrives (new batch, or a previous drop created one):
    // its section is appended after the zone node.
    const col1 = win.Collections.createNew();
    assert.notEqual(main.lastElementChild, zone, 'the new section sits after the zone node');

    // Second drag: the zone must move back below the new section.
    dispatchDrag(win, card, 'dragstart', dt);
    assert.equal(main.lastElementChild, zone,
        'the zone is re-appended below every document on each drag');
    assert.deepEqual(sectionIds(win), [String(col0), String(col1)]);
    dispatchDrag(win, card, 'dragend', dt);
});

test('mouse: dropping on the zone creates document n+1 without stealing the active collection', () => {
    const { win, receivedImages } = loadCollections();
    const col0 = win.Collections.createNew();
    addFile(win, receivedImages, 0, col0);
    assert.equal(win.Collections.activeId(), col0);

    const card = cardOf(win, 0);
    const dt = fakeDataTransfer();
    dispatchDrag(win, card, 'dragstart', dt);
    const zone = zoneOf(win);
    dispatchDrag(win, zone, 'drop', dt);
    dispatchDrag(win, card, 'dragend', dt);

    const cols = win.Collections.list();
    assert.equal(cols.length, 2, 'the drop created a new document');
    const newCol = cols[1];
    assert.deepEqual(sectionIds(win), [String(col0), String(newCol.id)],
        'the new document appends at the bottom');
    assert.equal(win.Collections.getById(col0).images.length, 0, 'source collection emptied');
    const newColImages = win.Collections.getById(newCol.id).images;
    assert.equal(newColImages.length, 1);
    assert.equal(newColImages[0], receivedImages[0],
        'the dragged image landed in the new document (model, same object)');
    assert.equal(card.getAttribute('data-collection-id'), String(newCol.id));
    assert.ok(win.document.getElementById(`collection-images-${newCol.id}`).contains(card),
        'the card DOM node moved into the new document grid');
    assert.equal(win.Collections.activeId(), col0,
        'the previous collection stays active: photos still arriving in the'
        + ' ongoing batch must not land in the just-created document');
    assert.equal(zone.style.display, 'none', 'zone hidden after the drag ends');
});

test('touch: long-press drag onto the zone behaves like the mouse path', () => {
    const { win, receivedImages } = loadCollections();
    // Fire the 400 ms long-press timer synchronously; this test drives the
    // wiring, not the timing.
    win.setTimeout = (fn) => { fn(); return 1; };
    win.clearTimeout = () => {};

    const col0 = win.Collections.createNew();
    addFile(win, receivedImages, 0, col0);
    const card = cardOf(win, 0);
    const handle = card.querySelector('.drag-handle');

    const start = new win.Event('touchstart', { bubbles: true, cancelable: true });
    start.touches = [{ clientX: 50, clientY: 50 }];
    handle.dispatchEvent(start);

    const zone = zoneOf(win);
    assert.ok(zone && zone.style.display === 'flex', 'long-press shows the drop zone');
    assert.equal(win.document.querySelectorAll('.received-image-item').length, 2,
        'a floating clone follows the finger (real card + clone)');

    // Drop finger over the zone: JSDOM has no layout, so stub the hit-test.
    win.document.elementFromPoint = () => zone;
    const end = new win.Event('touchend', { bubbles: true, cancelable: true });
    end.changedTouches = [{ clientX: 50, clientY: 50 }];
    handle.dispatchEvent(end);

    const cols = win.Collections.list();
    assert.equal(cols.length, 2, 'the touch drop created a new document');
    const touchColImages = win.Collections.getById(cols[1].id).images;
    assert.equal(touchColImages.length, 1);
    assert.equal(touchColImages[0], receivedImages[0]);
    assert.equal(win.Collections.activeId(), col0,
        'the previous collection stays active on the touch path too');
    assert.equal(zone.style.display, 'none', 'zone hidden after the touch ends');
    assert.equal(win.document.querySelectorAll('.received-image-item').length, 1,
        'the floating clone is removed');
});
