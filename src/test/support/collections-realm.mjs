/**
 * Shared JSDOM realm for collections.js unit tests.
 *
 * Loads the module with a stubbed ReceiveCard.renderCard exposing the
 * classes/attributes collections.js looks up (.received-image-item,
 * data-image-index, data-collection-id, .image-badge, .drag-handle) and
 * returns the window plus small DOM helpers. Used by
 * collections-order.test.mjs and collections-dnd.test.mjs so the realm
 * setup lives in exactly one place.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../public/js/collections.js');
const moduleSource = readFileSync(modulePath, 'utf8');

export function loadCollections() {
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
export function addFile(win, receivedImages, idx, colId) {
    win.Collections.getById(colId).images.push(receivedImages[idx]);
    win.Collections.addReceivedFile('blob:x', receivedImages[idx].name, idx, colId, 'image', 100);
}

export const sectionIds = (win) => [...win.document.querySelectorAll('.collection-section')]
    .map(s => s.getAttribute('data-collection-id'));

export const badgeOf = (win, idx) => win.document
    .querySelector(`.received-image-item[data-image-index="${idx}"] .image-badge`).textContent;

/** Minimal DataTransfer stand-in (JSDOM does not implement it). */
export function fakeDataTransfer() {
    const store = {};
    return {
        effectAllowed: '',
        dropEffect: '',
        setData: (type, val) => { store[type] = val; },
        getData: (type) => (type in store ? store[type] : ''),
    };
}

/** Dispatch a crafted mouse-drag event carrying a fake DataTransfer. */
export function dispatchDrag(win, target, type, dataTransfer) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    ev.dataTransfer = dataTransfer;
    target.dispatchEvent(ev);
}
