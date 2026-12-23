/**
 * Unit tests for the B&W toggle state machine in js/sender-gallery.js.
 *
 * The toggle keeps a saved pre-BW blob (photo.preBWBlob) as its undo
 * baseline plus a replay list (photo.transforms) that the receiver applies
 * on its own baseline. These tests pin the invariant that the two stay in
 * sync across rotate/flip/crop, so "cancel B&W" always restores the right
 * pixels on the sender AND replays the right op list on the receiver.
 *
 * Pixel lineage is tracked with blob tags: every fake ImageTransforms op
 * appends a suffix ('+rot', '+flip', '+bw', ...) to the tag of its input
 * blob, so a test can assert exactly which ops produced the current bytes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../public/js/sender-gallery.js');
const moduleSource = readFileSync(modulePath, 'utf8');

// Op objects are created inside the jsdom realm, so their prototypes
// differ from the test realm's: compare via a JSON round-trip.
const ops = (list) => JSON.parse(JSON.stringify(list));

function setup() {
    const dom = new JSDOM(
        '<!doctype html><html><body>' +
        '<div id="gallery-badge" class="hidden"></div>' +
        '<div id="gallery-edit-view" class="hidden">' +
        '<img id="gallery-edit-image" />' +
        '<button id="gallery-bw-btn"></button>' +
        '</div>' +
        '</body></html>',
        { runScripts: 'outside-only', url: 'http://localhost/' }
    );
    const win = dom.window;

    // Pixel-lineage tags, keyed by blob identity.
    const tags = new WeakMap();
    let blobSeq = 0;
    function tagged(tag) {
        const b = new win.Blob([tag], { type: 'image/jpeg' });
        tags.set(b, tag);
        return b;
    }
    const tagOf = (blob) => (blob ? tags.get(blob) : null);

    let urlSeq = 0;
    win.URL.createObjectURL = () => `blob:fake-${++urlSeq}`;
    win.URL.revokeObjectURL = () => {};

    // Fake ImageTransforms: every op appends its suffix to the input tag.
    win.ImageTransforms = {
        rotateImage: async (blob) => tagged(tagOf(blob) + '+rot'),
        flipImage: async (blob) => tagged(tagOf(blob) + '+flip'),
        binarize: async (blob) => tagged(tagOf(blob) + '+bw'),
        applyOps: async (input, ops) => {
            let cur = input;
            for (const t of (ops || [])) {
                if (t.op === 'rotateCW') cur = await win.ImageTransforms.rotateImage(cur);
                else if (t.op === 'flipH') cur = await win.ImageTransforms.flipImage(cur);
                else if (t.op === 'bw') cur = await win.ImageTransforms.binarize(cur);
                else throw new Error('unexpected op in fake applyOps: ' + t.op);
            }
            return cur;
        },
        toBlob: (r) => r, // fakes already return Blobs
    };

    win.Protocol = {
        build: {
            transformImage: (oldHash, transforms) => ({ type: 'transform-image', oldHash, transforms }),
        },
    };

    const sentMessages = [];
    const pushes = [];
    const queuedUpdates = [];
    win.SenderSend = {
        push: (item) => pushes.push(item),
        drain: () => {},
        updateQueuedBlob: (photoId, blob) => { queuedUpdates.push({ photoId, blob }); return true; },
    };

    const script = new win.Function(moduleSource);
    script.call(win);

    win.Gallery.attach({
        getRtc: () => ({ sendMessage: (m) => { sentMessages.push(m); return true; } }),
        i18n: { t: (k) => k },
        logger: { info: () => {}, success: () => {}, warn: () => {}, error: () => {} },
        showToast: () => {},
        showStep: () => {},
        stepChoose: {},
        stopCapture: () => {},
        openCropModal: () => {},
        getFlashMode: () => 'off',
        getCaptureStream: () => null,
        setCropContext: () => {},
        removeQueuedPhotoById: () => {},
    });

    return { win, sentMessages, pushes, queuedUpdates, tagged, tagOf };
}

function makePhoto(ctx, tag, over = {}) {
    return Object.assign({
        id: 1,
        blob: ctx.tagged(tag),
        thumbUrl: null,
        originalBlob: ctx.tagged(tag + '+orig'),
        transforms: [],
        preBWBlob: null,
        sentHash: 'H0',
        sendStatus: 'sent',
        cropCorners: null,
    }, over);
}

test('B&W cancel after a rotate restores the rotated non-BW pixels and replays only the rotate', async () => {
    const ctx = setup();
    const photo = makePhoto(ctx, 'base');
    ctx.win.Gallery.addPhoto(photo);
    ctx.win.Gallery.openGalleryEdit(0);

    await ctx.win.Gallery.galleryApplyBW();   // B&W on
    assert.equal(ctx.tagOf(photo.blob), 'base+bw');
    assert.deepEqual(ops(photo.transforms), [{ op: 'bw' }]);

    await ctx.win.Gallery.galleryRotateCW();  // rotate while B&W is active
    assert.equal(ctx.tagOf(photo.preBWBlob), 'base+rot',
        'the undo baseline must be rotated in sync, not dropped');
    assert.equal(ctx.tagOf(photo.blob), 'base+bw+rot');

    await ctx.win.Gallery.galleryApplyBW();   // B&W off
    assert.equal(ctx.tagOf(photo.blob), 'base+rot',
        'cancel restores the rotated NON-BW pixels');
    assert.equal(photo.preBWBlob, null);
    assert.deepEqual(ops(photo.transforms), [{ op: 'rotateCW' }],
        'the mid-list bw op is removed, the rotate is kept');

    const msg = ctx.sentMessages.filter(m => m.type === 'transform-image').pop();
    assert.ok(msg, 'cancel sends a transform-image to the receiver');
    assert.equal(msg.oldHash, 'H0');
    assert.deepEqual(ops(msg.transforms), [{ op: 'rotateCW' }],
        'the receiver replays only the rotate on its baseline');
});

test('flip keeps the pre-BW undo blob in sync too', async () => {
    const ctx = setup();
    const photo = makePhoto(ctx, 'base');
    ctx.win.Gallery.addPhoto(photo);
    ctx.win.Gallery.openGalleryEdit(0);

    await ctx.win.Gallery.galleryApplyBW();
    await ctx.win.Gallery.galleryFlipH();
    assert.equal(ctx.tagOf(photo.preBWBlob), 'base+flip');

    await ctx.win.Gallery.galleryApplyBW();
    assert.equal(ctx.tagOf(photo.blob), 'base+flip');
    assert.deepEqual(ops(photo.transforms), [{ op: 'flipH' }]);
});

test('crop while B&W re-sends the non-BW baked bytes and keeps bw as a replay op', async () => {
    const ctx = setup();
    const photo = makePhoto(ctx, 'base');
    ctx.win.Gallery.addPhoto(photo);
    ctx.win.Gallery.openGalleryEdit(0);
    await ctx.win.Gallery.galleryApplyBW();   // B&W on: transforms [bw]

    await ctx.win.Gallery.applyCropResult(0, { blob: ctx.tagged('base+crop'), corners: { tl: [0, 0] } });

    assert.equal(ctx.pushes.length, 1, 'the crop re-sends via replace-image');
    assert.equal(ctx.pushes[0].replaceHash, 'H0');
    assert.equal(ctx.tagOf(ctx.pushes[0].blob), 'base+crop',
        'the re-sent bytes are the baked NON-BW baseline (bw stays a replay op)');
    assert.deepEqual(ops(photo.transforms), [{ op: 'bw' }],
        'the bw op survives the rebase instead of being baked destructively');
    assert.equal(ctx.tagOf(photo.preBWBlob), 'base+crop',
        'the undo baseline is the baked non-BW bytes');
    assert.equal(ctx.tagOf(photo.blob), 'base+crop+bw',
        'the displayed pixels keep the B&W');

    await ctx.win.Gallery.galleryApplyBW();   // cancel B&W after the crop
    assert.equal(ctx.tagOf(photo.blob), 'base+crop',
        'cancel after a crop restores the baked non-BW pixels');
    assert.deepEqual(ops(photo.transforms), []);
    const msg = ctx.sentMessages.filter(m => m.type === 'transform-image').pop();
    assert.deepEqual(ops(msg.transforms), [],
        'the receiver replays nothing on its new baked baseline');
});

test('crop with only rotate/flip ops keeps the previous bake-everything behavior', async () => {
    const ctx = setup();
    const photo = makePhoto(ctx, 'base+rot', { transforms: [{ op: 'rotateCW' }] });
    ctx.win.Gallery.addPhoto(photo);
    ctx.win.Gallery.openGalleryEdit(0);

    await ctx.win.Gallery.applyCropResult(0, { blob: ctx.tagged('base+crop'), corners: { tl: [0, 0] } });

    assert.equal(ctx.pushes.length, 1);
    assert.equal(ctx.tagOf(ctx.pushes[0].blob), 'base+crop+rot',
        'non-BW ops are still baked into the re-sent bytes');
    assert.deepEqual(ops(photo.transforms), []);
    assert.equal(photo.preBWBlob, null);
    assert.equal(ctx.tagOf(photo.blob), 'base+crop+rot');
});

test('crop before the first send updates the queued bytes with the baked baseline', async () => {
    const ctx = setup();
    const photo = makePhoto(ctx, 'base', { sentHash: null, sendStatus: 'queuing' });
    ctx.win.Gallery.addPhoto(photo);
    ctx.win.Gallery.openGalleryEdit(0);
    await ctx.win.Gallery.galleryApplyBW();

    await ctx.win.Gallery.applyCropResult(0, { blob: ctx.tagged('base+crop'), corners: { tl: [0, 0] } });

    assert.equal(ctx.pushes.length, 0, 'nothing re-sent while the photo is not sent yet');
    assert.equal(ctx.queuedUpdates.length, 1);
    assert.equal(ctx.tagOf(ctx.queuedUpdates[0].blob), 'base+crop',
        'the queued bytes become the baked non-BW baseline; the kept bw op is'
        + ' converged by sender-send at send completion');
    assert.deepEqual(ops(photo.transforms), [{ op: 'bw' }]);
});
