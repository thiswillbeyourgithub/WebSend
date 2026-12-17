/**
 * Two-peer round-trip E2E test.
 *
 * Opens receive.html in context A, extracts the room URL from the page,
 * opens send.html in context B at that URL, waits for the key-confirm to bind,
 * sends a file, and verifies the receiver gets it.
 */

const { test, expect } = require('@playwright/test');
const { pairAndVerify } = require('./helpers');
const path = require('path');
const fs = require('fs');

const FIXTURE_PNG = path.resolve(__dirname, '../fixtures/test-image.png');

// Create a valid 8x8 red PNG fixture using proper zlib-deflated IDAT
function ensureFixture() {
    if (fs.existsSync(FIXTURE_PNG)) return;
    const zlib = require('zlib');

    function crc32(buf) {
        let crc = 0xFFFFFFFF;
        for (const b of buf) {
            crc ^= b;
            for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function chunk(type, data) {
        const typeBytes = Buffer.from(type, 'ascii');
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const crcBuf = Buffer.concat([typeBytes, data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(crcBuf));
        return Buffer.concat([len, typeBytes, data, crc]);
    }

    const w = 8, h = 8;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB, no interlace

    const raw = Buffer.alloc(h * (1 + w * 3));
    for (let r = 0; r < h; r++) {
        const off = r * (1 + w * 3);
        raw[off] = 0; // filter: none
        for (let c = 0; c < w; c++) {
            raw[off + 1 + c * 3] = 255; // R
            raw[off + 2 + c * 3] = 0;   // G
            raw[off + 3 + c * 3] = 0;   // B
        }
    }

    const png = Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);

    fs.mkdirSync(path.dirname(FIXTURE_PNG), { recursive: true });
    fs.writeFileSync(FIXTURE_PNG, png);
}

// Multi-segment fixture: ~1.5 MiB of random bytes spans 7 SEG_SIZE
// (256 KiB) records and is incompressible, so it exercises the chunked
// v2 path (per-segment AEAD, uncompressed flag, partial final segment)
// that the single-record 8x8 PNG cannot reach. Random, so the SHA-256
// integrity check is computed per run, not hard-coded.
const FIXTURE_BIG = path.resolve(__dirname, '../fixtures/test-large.bin');
const BIG_SIZE = 1536 * 1024 + 7; // deliberately not record-aligned

function ensureBigFixture() {
    if (fs.existsSync(FIXTURE_BIG) && fs.statSync(FIXTURE_BIG).size === BIG_SIZE) return;
    fs.mkdirSync(path.dirname(FIXTURE_BIG), { recursive: true });
    fs.writeFileSync(FIXTURE_BIG, require('crypto').randomBytes(BIG_SIZE));
}

test.beforeAll(ensureFixture);

test('receiver page creates a room and shows a QR/URL', async ({ page }) => {
    await page.goto('/receive.html');
    await page.waitForSelector('#qr-url-input', { timeout: 12000 });
    const url = await page.inputValue('#qr-url-input');
    expect(url).toContain('/send/');
    expect(url).toContain('#');
});

test('sender scrubs the invite fragment (#SECRET:K) from its URL', async ({ browser }) => {
    // K must not linger in the address bar: browser history and history
    // sync would keep it, and K is what protects a recorded session once
    // ECDH is broken. Pairing must still succeed after the scrub.
    const { ctxA, pageA, ctxB, pageB } = await pairAndVerify(browser);
    try {
        const senderUrl = await pageA.inputValue('#qr-url-input');
        const fragment = new URL(senderUrl).hash.substring(1);
        expect(fragment).toContain(':');
        expect(new URL(pageB.url()).hash).toBe('');
        expect(pageB.url()).not.toContain(fragment.split(':')[1]);
        expect(new URL(pageB.url()).pathname).toBe(new URL(senderUrl).pathname);
    } finally {
        await ctxA.close();
        await ctxB.close();
    }
});

test('two-peer file transfer round-trip', async ({ browser }) => {
    const { ctxA, pageA, ctxB, pageB } = await pairAndVerify(browser);

    // Sender: set file directly on the hidden input (bypasses the visible button click)
    await pageB.setInputFiles('#file-input', FIXTURE_PNG);

    // Single-image flow shows a preview; click "Send Photo" to actually transmit
    await pageB.waitForFunction(
        () => {
            const btn = document.getElementById('send-btn');
            return btn && !btn.classList.contains('hidden');
        },
        { timeout: 10000 }
    ).catch(() => null);
    await pageB.$eval('#send-btn', btn => btn.click()).catch(() => null);

    // Wait for receiver to show a received image/file card
    await pageA.waitForFunction(
        () => {
            const container = document.getElementById('received-images');
            if (!container) return false;
            return container.querySelector('.received-image-item, .file-card, img') !== null;
        },
        { timeout: 30000 }
    );

    const receivedItems = await pageA.$$('#received-images .received-image-item, #received-images .file-card, #received-images img');
    expect(receivedItems.length).toBeGreaterThan(0);

    await ctxA.close();
    await ctxB.close();
});

test('multi-segment file (>1 MiB) arrives byte-identical', async ({ browser }) => {
    ensureBigFixture();
    const expectedSha = require('crypto')
        .createHash('sha256').update(fs.readFileSync(FIXTURE_BIG)).digest('hex');

    const { ctxA, pageA, ctxB, pageB } = await pairAndVerify(browser);
    try {
        // A single non-image file is sent automatically once selected
        // (pairAndVerify already waited for the shared key).
        await pageB.setInputFiles('#file-input', FIXTURE_BIG);

        // Non-image files render as a generic file card with a download link.
        await pageA.waitForFunction(
            () => document.querySelector('#received-images a[id^="download-"]') !== null,
            { timeout: 60000 }
        );

        // Download the received file through the real UI (in-page fetch of
        // the blob: URL is blocked by the connect-src 'self' CSP) and hash
        // it node-side: end-to-end integrity across chunked AEAD, per-segment
        // (de)compression decisions, and reassembly. The download anchor
        // lives in the card's kebab menu, which starts hidden.
        await pageA.click('#received-images .card-kebab-btn');
        const downloadPromise = pageA.waitForEvent('download', { timeout: 30000 });
        await pageA.click('#received-images a[id^="download-"]');
        const download = await downloadPromise;
        const gotSha = require('crypto')
            .createHash('sha256')
            .update(fs.readFileSync(await download.path()))
            .digest('hex');
        expect(gotSha).toBe(expectedSha);
    } finally {
        await ctxA.close();
        await ctxB.close();
    }
});

test('reverse mode: a PC without camera hosts, the phone joins and receives', async ({ browser }) => {
    // The PC (send.html, the file SENDER) shows a QR via #host-mode-btn
    // and hosts the room; the phone opens /receive/ROOM#SECRET:K and joins
    // it while keeping the pairing role 'receiver'. A file sent from the
    // PC must arrive byte-identical on the phone.
    ensureBigFixture();
    const expectedSha = require('crypto')
        .createHash('sha256').update(fs.readFileSync(FIXTURE_BIG)).digest('hex');

    const ctxPc = await browser.newContext();
    const ctxPhone = await browser.newContext();
    try {
        // A first visit to send.html auto-starts the guided tour, whose
        // dialog would sit over #host-mode-btn: behave as a returning user.
        await ctxPc.addInitScript(() => localStorage.setItem('websend.tourSeen.send', '1'));
        const pc = await ctxPc.newPage();
        await pc.goto('/send.html');
        await pc.click('#host-mode-btn');
        await pc.waitForSelector('#host-qr-container #qr-url-input', { timeout: 12000 });
        const inviteUrl = await pc.inputValue('#host-qr-container #qr-url-input');
        expect(new URL(inviteUrl).pathname).toMatch(/^\/receive\/[A-Z0-9]{6}$/);
        const fragment = new URL(inviteUrl).hash.substring(1);
        expect(fragment).toContain(':');

        const phone = await ctxPhone.newPage();
        await phone.goto(inviteUrl);
        await phone.waitForLoadState('domcontentloaded');
        // Join mode shows no QR of its own, and K is scrubbed from the URL.
        await expect(phone.locator('#qr-container')).toBeHidden();
        expect(new URL(phone.url()).hash).toBe('');
        expect(phone.url()).not.toContain(fragment.split(':')[1]);

        // Both sides bound through the usual key-confirm.
        await pc.waitForFunction(
            () => window.SenderConnect && window.SenderConnect.isVerified(),
            { timeout: 20000 }
        );
        await phone.waitForFunction(
            () => document.getElementById('waiting-confirmation').classList.contains('hidden')
                && !document.getElementById('step-connected').classList.contains('hidden'),
            { timeout: 10000 }
        );

        // A single non-image file is sent automatically once selected.
        await pc.setInputFiles('#file-input', FIXTURE_BIG);
        await phone.waitForFunction(
            () => document.querySelector('#received-images a[id^="download-"]') !== null,
            { timeout: 60000 }
        );
        await phone.click('#received-images .card-kebab-btn');
        const downloadPromise = phone.waitForEvent('download', { timeout: 30000 });
        await phone.click('#received-images a[id^="download-"]');
        const download = await downloadPromise;
        const gotSha = require('crypto')
            .createHash('sha256')
            .update(fs.readFileSync(await download.path()))
            .digest('hex');
        expect(gotSha).toBe(expectedSha);
    } finally {
        await ctxPc.close();
        await ctxPhone.close();
    }
});
