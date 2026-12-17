const { test, expect } = require('@playwright/test');

test('index.html loads and shows the landing page', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/WebSend/i);
    // The page should have some visible content
    await expect(page.locator('body')).not.toBeEmpty();
});

test('navigating to /receive.html loads the receiver page', async ({ page }) => {
    await page.goto('/receive.html');
    await expect(page.locator('body')).not.toBeEmpty();
    // QR code or connection indicator should eventually appear
    // (page initializes WebRTC and posts a room)
    await page.waitForTimeout(1000);
    const html = await page.content();
    expect(html.length).toBeGreaterThan(100);
});

/**
 * send.html camera probe: stub enumerateDevices before any page script runs
 * (headless Chromium's real device list is not something to rely on), then
 * check which button carries the primary emphasis.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} kinds device kinds enumerateDevices should report
 */
async function openSendWithDevices(page, kinds) {
    await page.addInitScript((k) => {
        // Returning user: the auto-started tour would cover the buttons.
        localStorage.setItem('websend.tourSeen.send', '1');
        navigator.mediaDevices.enumerateDevices = async () =>
            k.map(kind => ({ kind, label: '', deviceId: '', groupId: '' }));
    }, kinds);
    await page.goto('/send.html');
    // The probe runs once the host button is enabled (handler attached).
    await expect(page.locator('#host-mode-btn')).toBeEnabled();
}

test('send.html without a camera promotes reverse mode (show a QR)', async ({ page }) => {
    await openSendWithDevices(page, ['audioinput', 'audiooutput']);
    await expect(page.locator('#host-mode-btn')).toHaveClass(/btn-primary/);
    await expect(page.locator('#start-scan-btn')).toHaveClass(/btn-secondary/);
    // Moved above the scan button, which stays usable (webcam plugged later).
    const hostFirst = await page.evaluate(() => {
        const host = document.getElementById('host-mode-btn');
        const scan = document.getElementById('start-scan-btn');
        return !!(host.compareDocumentPosition(scan) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(hostFirst).toBe(true);
    await expect(page.locator('#start-scan-btn')).toBeEnabled();
    await expect(page.locator('#step-scan .subtitle')).toHaveAttribute('data-i18n', 'send.host.noCamera');
});

test('send.html with a camera keeps scanning as the primary action', async ({ page }) => {
    await openSendWithDevices(page, ['audioinput', 'videoinput']);
    // Give the async probe a chance to (wrongly) flip the layout.
    await page.waitForTimeout(300);
    await expect(page.locator('#start-scan-btn')).toHaveClass(/btn-primary/);
    await expect(page.locator('#host-mode-btn')).toHaveClass(/btn-secondary/);
    await expect(page.locator('#step-scan .subtitle')).toHaveAttribute('data-i18n', 'send.scanSubtitle');
});
