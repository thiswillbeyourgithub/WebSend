/**
 * Unit tests for js/transform-replay.js (receiver side of the sender's
 * rotate / flip / bw / crop replay). Regression: since 8b45057 the success
 * path referenced `currentData` / `currentMimeType`, leftovers of the old
 * loop, so every replay threw after mutating the image: the card kept the
 * old picture and a nack forced a full re-send.
 * Generated with the help of Claude Code.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBrowserModule, publicJs } from '../support/load-browser-module.mjs';

async function setup({ applyOps }) {
    const calls = { cards: [], nacks: [], toasts: [], ocr: [] };
    const globals = {
        Blob,
        rtc: { sendMessage: (m) => calls.nacks.push(m) },
        Protocol: { build: { transformNack: (hash, reason) => ({ hash, reason }) } },
        i18n: { t: (k) => k },
        showToast: (msg) => calls.toasts.push(msg),
        BgOcr: { cancel: (i) => calls.ocr.push(['cancel', i]), queue: (i) => calls.ocr.push(['queue', i]) },
        ImageTransforms: { applyOps },
        ReceiveCard: { setCardImage: (idx, blob) => calls.cards.push([idx, blob]) },
    };
    const win = await loadBrowserModule(publicJs('transform-replay.js'), globals);
    const receivedImages = [{ hash: 'h0', originalData: new Uint8Array([1, 2]), originalMimeType: 'image/jpeg', lastCropCorners: [1] }];
    const preBWData = { 0: 'old' };
    win.TransformReplay.attach({ receivedImages, preBWData });
    return { win, calls, receivedImages, preBWData };
}

test('a replayed transform updates the image and its card, without a nack', async () => {
    const out = new Uint8Array([9, 9, 9]);
    const { win, calls, receivedImages, preBWData } = await setup({
        applyOps: async () => ({ data: out, mimeType: 'image/png' }),
    });
    await win.TransformReplay.handle('h0', [{ op: 'rotateCW' }]);

    assert.deepEqual(calls.nacks, []);
    assert.equal(receivedImages[0].data, out);
    assert.equal(receivedImages[0].lastCropCorners, null);
    assert.equal(preBWData[0], undefined);
    assert.equal(calls.cards.length, 1);
    const [idx, blob] = calls.cards[0];
    assert.equal(idx, 0);
    assert.equal(blob.type, 'image/png');
    assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [9, 9, 9]);
    assert.deepEqual(calls.ocr, [['cancel', 0], ['queue', 0]]);
});

test('unknown hash and transform failure answer with a nack', async () => {
    const { win, calls } = await setup({ applyOps: async () => { throw new Error('decode'); } });
    await win.TransformReplay.handle('nope', []);
    await win.TransformReplay.handle('h0', [{ op: 'bw' }]);
    assert.deepEqual(calls.nacks.map(n => n.reason), ['unknown-hash', 'transform-replay-failed']);
    assert.equal(calls.cards.length, 0);
});
