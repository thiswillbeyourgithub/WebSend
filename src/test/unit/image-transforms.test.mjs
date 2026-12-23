import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule } from '../support/load-browser-module.mjs';
import { makeGradientImageData, makeImageData } from '../support/canvas-shim.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.resolve(__dirname, '../../public/js/image-transforms.js');

// image-transforms.js uses document.createElement for canvas; stub it
const stubDocument = {
    createElement(tag) {
        if (tag !== 'canvas') throw new Error(`Unexpected createElement('${tag}')`);
        // Return a minimal canvas-like object backed by ImageData stubs.
        // perspectiveTransform is tested below only via the module-level functions
        // that don't need a full DOM canvas (applyOtsu, distance).
        // Full perspectiveTransform needs a real canvas — see E2E tests.
        const self = {
            width: 0,
            height: 0,
            _data: null,
            getContext(type) {
                return {
                    drawImage(img) { /* no-op for non-canvas inputs */ },
                    getImageData(x, y, w, h) {
                        const buf = new Uint8ClampedArray(w * h * 4);
                        return { data: buf, width: w, height: h };
                    },
                    createImageData(w, h) {
                        const buf = new Uint8ClampedArray(w * h * 4);
                        return { data: buf, width: w, height: h };
                    },
                    putImageData() {},
                };
            },
        };
        return self;
    },
};

const win = await loadBrowserModule(modulePath, { document: stubDocument });
const { applyOtsu, perspectiveTransform, distance,
        rotateImage, flipImage, binarize, cropPerspective,
        CROP_MAX_DIM, MAX_TRANSFORM_PIXELS } = win.ImageTransforms;

// ---- applyOtsu ----


test('applyOtsu: pure-white image stays white', () => {
    const img = makeImageData(10, 10);
    for (let i = 0; i < img.data.length; i += 4) {
        img.data[i] = 255; img.data[i + 1] = 255; img.data[i + 2] = 255; img.data[i + 3] = 255;
    }
    applyOtsu(img);
    for (let i = 0; i < img.data.length; i += 4) {
        assert.ok(img.data[i] > 127, `Expected bright pixel at ${i}, got ${img.data[i]}`);
    }
});

test('applyOtsu: gradient image — left side darker than right side after binarization', () => {
    const W = 100, H = 10;
    const img = makeGradientImageData(W, H);
    applyOtsu(img);
    // Left-most pixel should be dark (value near 0)
    assert.ok(img.data[0] < 128, `Left pixel expected dark, got ${img.data[0]}`);
    // Right-most pixel should be bright
    const rightIdx = (H - 1) * W * 4 + (W - 1) * 4;
    assert.ok(img.data[rightIdx] > 127, `Right pixel expected bright, got ${img.data[rightIdx]}`);
});

test('applyOtsu: modifies in place (returns undefined)', () => {
    const img = makeImageData(4, 4);
    const result = applyOtsu(img);
    assert.equal(result, undefined);
});

// ---- applyOtsu adaptive shadow correction ----
// Helpers at module scope (a helper inside a test callback is not visible
// to other tests). All synthetic images are 40x40 so the 4x4 chunk grid
// (10 px chunks) aligns exactly with the drawn regions.

function fillRect(img, x0, y0, x1, y1, gray) {
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            const i = (y * img.width + x) * 4;
            img.data[i] = gray; img.data[i + 1] = gray; img.data[i + 2] = gray; img.data[i + 3] = 255;
        }
    }
}

function setPixel(img, x, y, gray) {
    fillRect(img, x, y, x + 1, y + 1, gray);
}

function regionMean(img, x0, y0, x1, y1) {
    let sum = 0, n = 0;
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            sum += img.data[(y * img.width + x) * 4];
            n++;
        }
    }
    return sum / n;
}

function countDark(img) {
    let n = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i] < 128) n++;
    return n;
}

test('applyOtsu: dark surround around a white page whitens out, text stays black', () => {
    // 40x40: 10 px dark border ring (gray 40, exactly one chunk thick),
    // 20x20 white page (235) with a few text pixels (20).
    const img = makeImageData(40, 40);
    fillRect(img, 0, 0, 40, 40, 235);
    fillRect(img, 0, 0, 40, 10, 40);   // top border
    fillRect(img, 0, 30, 40, 40, 40);  // bottom border
    fillRect(img, 0, 0, 10, 40, 40);   // left border
    fillRect(img, 30, 0, 40, 40, 40);  // right border
    const textPixels = [[15, 15], [25, 15], [15, 25], [24, 24]];
    for (const [x, y] of textPixels) setPixel(img, x, y, 20);

    applyOtsu(img);

    // The dark surround must not stay a solid black ring: each border chunk
    // averages 40, far below the global threshold, so its local threshold
    // drops and the ring whitens out.
    assert.ok(regionMean(img, 0, 0, 10, 10) > 200,
        `top-left corner should whiten out, got mean ${regionMean(img, 0, 0, 10, 10)}`);
    assert.ok(regionMean(img, 15, 0, 25, 10) > 200,
        `top border should whiten out, got mean ${regionMean(img, 15, 0, 25, 10)}`);
    // Text on the page still binarizes black, paper stays white.
    for (const [x, y] of textPixels) {
        assert.ok(img.data[(y * 40 + x) * 4] < 128, `text pixel (${x},${y}) should stay black`);
    }
    assert.ok(regionMean(img, 12, 12, 28, 28) > 127, 'page interior should stay white');
});

test('applyOtsu: shadowed quarter of a page tones down, text stays black', () => {
    // 40x40 white page (235) whose bottom-right quarter (20x20, chunks
    // (2,2)..(3,3)) sits in shadow (gray 70); text pixels (30) top-left.
    const img = makeImageData(40, 40);
    fillRect(img, 0, 0, 40, 40, 235);
    fillRect(img, 20, 20, 40, 40, 70);
    const textPixels = [[5, 5], [15, 8], [8, 15]];
    for (const [x, y] of textPixels) setPixel(img, x, y, 30);

    applyOtsu(img);

    // The shadow must be toned down (light), not boosted to solid black.
    const shadowMean = regionMean(img, 24, 24, 36, 36);
    assert.ok(shadowMean > 200, `shadow quarter should tone down, got mean ${shadowMean}`);
    for (const [x, y] of textPixels) {
        assert.ok(img.data[(y * 40 + x) * 4] < 128, `text pixel (${x},${y}) should stay black`);
    }
});

test('applyOtsu: plain document (paper + text, no shadow) keeps global behavior', () => {
    // No dark region: every chunk mean stays well above the global
    // threshold, so the local thresholds must equal the global one and the
    // output must match plain global Otsu: exactly the text pixels black.
    // The mid-gray pixels mimic anti-aliased lettering edges; without them
    // Otsu would place the threshold exactly on the single-value text mode
    // and render those pixels mid-gray (128) instead of black.
    const img = makeImageData(40, 40);
    fillRect(img, 0, 0, 40, 40, 235);
    const textPixels = [[5, 5], [15, 8], [8, 15], [25, 25], [35, 35], [12, 30]];
    for (const [x, y] of textPixels) setPixel(img, x, y, 30);
    const midPixels = [[6, 5], [16, 8], [9, 15], [26, 25], [36, 35], [13, 30],
                       [7, 6], [17, 9], [10, 16], [27, 26]];
    for (const [x, y] of midPixels) setPixel(img, x, y, 120);

    applyOtsu(img);

    assert.equal(countDark(img), textPixels.length,
        'only the text pixels should binarize black on a clean document');
    for (const [x, y] of textPixels) {
        assert.ok(img.data[(y * 40 + x) * 4] < 128, `text pixel (${x},${y}) should stay black`);
    }
    assert.ok(regionMean(img, 0, 0, 40, 40) > 200, 'paper should stay white');
});

// ---- distance ----

test('distance: zero for same point', () => {
    assert.equal(distance({ x: 5, y: 5 }, { x: 5, y: 5 }), 0);
});

test('distance: 5 for 3-4-5 right triangle', () => {
    const d = distance({ x: 0, y: 0 }, { x: 3, y: 4 });
    assert.ok(Math.abs(d - 5) < 1e-9, `Expected 5, got ${d}`);
});

test('distance: symmetric', () => {
    const a = { x: 1, y: 2 }, b = { x: 4, y: 6 };
    assert.equal(distance(a, b), distance(b, a));
});

// ---- new pipeline helpers: API-shape only ----
// Deeper behavioral tests need a real canvas + createImageBitmap + Blob; covered by E2E.

test('rotateImage / flipImage / binarize / cropPerspective are exported as functions', () => {
    assert.equal(typeof rotateImage, 'function');
    assert.equal(typeof flipImage, 'function');
    assert.equal(typeof binarize, 'function');
    assert.equal(typeof cropPerspective, 'function');
});

test('CROP_MAX_DIM is exported as a sensible defensive ceiling', () => {
    assert.equal(typeof CROP_MAX_DIM, 'number');
    // Big enough to fit a 4K-class crop, small enough to bound a worst-case
    // peer-driven createImageData allocation (8192*8192*4 = 256 MiB).
    assert.ok(CROP_MAX_DIM >= 4096 && CROP_MAX_DIM <= 16384);
});

test('MAX_TRANSFORM_PIXELS bounds the rotate/flip/binarize canvas allocation', () => {
    // 4 bytes per pixel on the receiver canvas; the cap should bound the
    // worst-case allocation to a single-digit-GB or less. 150 MP * 4 B/px
    // ~= 600 MB which is well under the multi-GB OOM threshold for the
    // receiver tab. The cap also must be above any legitimate stills
    // camera output (Phase One IQ4 ~150 MP is the upper bound of
    // legitimate medium-format sensors).
    assert.equal(typeof MAX_TRANSFORM_PIXELS, 'number');
    assert.ok(MAX_TRANSFORM_PIXELS >= 50 * 1024 * 1024);
    assert.ok(MAX_TRANSFORM_PIXELS <= 500 * 1024 * 1024);
});

// Drive rotateImage through a stubbed createImageBitmap so we can verify
// the dimension gate triggers on a pathological peer-supplied bitmap.
// We swap the global before each invocation so the module's reference
// to `createImageBitmap` resolves to our stub.
async function withFakeBitmap({ width, height }, fn) {
    const fakeBitmap = { width, height, close: () => {} };
    const win = await loadBrowserModule(modulePath, {
        document: stubDocument,
        createImageBitmap: async () => fakeBitmap,
        Blob: globalThis.Blob,
        // Outer-realm intrinsics, so the test's own Uint8Array inputs pass
        // instanceof checks inside the module.
        Uint8Array: globalThis.Uint8Array,
        Promise: globalThis.Promise,
    });
    return fn(win.ImageTransforms);
}

test('rotateImage throws when bitmap dimensions exceed MAX_TRANSFORM_PIXELS', async () => {
    // 20000 x 20000 = 400 MP, well above the 150 MP cap.
    await withFakeBitmap({ width: 20000, height: 20000 }, async (IT) => {
        const fakeInput = { data: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' };
        await assert.rejects(
            () => IT.rotateImage(fakeInput, { degrees: 90 }),
            /image too large for transform/,
            'rotateImage must refuse a pathologically large peer bitmap'
        );
    });
});

test('rotateImage accepts a bitmap at the cap boundary', async () => {
    // 12000 x 12000 = 144 MP, just under 150 MP.
    await withFakeBitmap({ width: 12000, height: 12000 }, async (IT) => {
        const fakeInput = { data: new Uint8Array([1, 2, 3]), mimeType: 'image/jpeg' };
        // The stub canvas + drawImage path is benign and will resolve;
        // we only assert that the dimension gate does NOT trip here.
        // toBlob will throw because the stub canvas doesn't implement it,
        // but that happens AFTER the gate (which is what we're testing).
        await assert.rejects(
            () => IT.rotateImage(fakeInput, { degrees: 90 }),
            (e) => !/image too large for transform/.test(e.message),
            'rotateImage must NOT trip the dimension gate at 144 MP'
        );
    });
});

// ---- applyOp / applyOps (op dispatch; canvas-heavy ops covered in E2E) ----

test('applyOps with no ops returns the input object unchanged', async () => {
    const input = { data: new Uint8Array([1, 2, 3]), mimeType: 'image/png' };
    const out = await win.ImageTransforms.applyOps(input, []);
    assert.equal(out, input, 'empty op list is an identity passthrough');
    const out2 = await win.ImageTransforms.applyOps(input, undefined);
    assert.equal(out2, input, 'missing op list is also a passthrough');
});

test('applyOp throws on an unknown op', () => {
    assert.throws(
        () => win.ImageTransforms.applyOp({ data: new Uint8Array([0]), mimeType: 'image/jpeg' }, { op: 'frobnicate' }),
        /Unknown transform op: frobnicate/
    );
});

test('applyOps surfaces an unknown op from the middle of the list', async () => {
    await assert.rejects(
        () => win.ImageTransforms.applyOps(
            { data: new Uint8Array([0]), mimeType: 'image/jpeg' },
            [{ op: 'bogus' }]
        ),
        /Unknown transform op: bogus/
    );
});
