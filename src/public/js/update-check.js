/**
 * Notice when the page on screen is an older build than the server's.
 *
 * The service worker is network-first, so a stale build only reaches the
 * screen when the browser restores a tab it kept in memory (bfcache, a frozen
 * phone tab, an installed PWA brought back) or when the network was not up at
 * launch and the SW fell back to its offline copy. This script checks on load,
 * when the tab becomes visible again and when the connection comes back: it
 * fetches /js/version.js past every cache and compares it with the
 * window.__APP_VERSION__ this page was loaded with (js/version.js, written by
 * update-sri.js from package.json).
 *
 * What happens on a mismatch depends on the page:
 *  - <script src="/js/update-check.js" data-auto-reload> (landing page): reload,
 *    nothing is lost. A sessionStorage key {version, at} stops a server that
 *    keeps answering a version this tab cannot load from looping: the same
 *    version is retried after RETRY_MS, or at once when the connection is back.
 *  - send / receive pages: never reload by themselves (that would drop the
 *    photos in the gallery or the files received so far). An info banner
 *    offers a Reload button instead.
 * Nothing happens while the guided tour runs (window.__TOUR_ACTIVE__).
 *
 * Adapted from neurarium's js/update-check.js. Generated with the help of
 * Claude Code.
 */
(function () {
    'use strict';

    const TRIED_KEY = 'websend.updateTried';
    const MIN_INTERVAL_MS = 30000;
    const RETRY_MS = 10 * 60000;

    /** The version a version.js body declares, or null. */
    function extractAppVersion(text) {
        const m = /__APP_VERSION__\s*=\s*["']([^"']+)["']/.exec(text || '');
        return m ? m[1] : null;
    }

    /** The stored last attempt {version, at}, or null when none / unreadable. */
    function parseTried(raw) {
        if (!raw) return null;
        try {
            const v = JSON.parse(raw);
            if (v && typeof v.version === 'string') return { version: v.version, at: Number(v.at) || 0 };
        } catch (_) { /* unreadable: treat as never tried */ }
        return null;
    }

    /** Whether a tab on `local` should reload for `remote`, given the last attempt. */
    function shouldReload(local, remote, tried, now, force) {
        if (!local || !remote || remote === local) return false;
        if (!tried || tried.version !== remote) return true;
        return Boolean(force) || now - tried.at >= RETRY_MS;
    }

    function start(script) {
        const local = window.__APP_VERSION__;
        const autoReload = script && script.hasAttribute('data-auto-reload');
        const t = (key, params) => (window.i18n ? i18n.t(key, params) : key);
        let last = 0;
        let notified = false;

        async function check(force) {
            const now = Date.now();
            if (!local || (!force && now - last < MIN_INTERVAL_MS)) return;
            last = now;
            let remote;
            try {
                const res = await fetch('/js/version.js', { cache: 'no-store' });
                if (!res.ok) return;
                remote = extractAppVersion(await res.text());
            } catch (_) {
                return; // offline: keep the cached build, that is the point of the SW
            }
            if (!remote || remote === local || window.__TOUR_ACTIVE__) return;

            if (!autoReload) {
                if (notified || !window.showBanner) return;
                notified = true;
                window.showBanner(t('update.available', { version: remote }), {
                    kind: 'info',
                    action: { label: t('update.reload'), onClick: () => location.reload() },
                });
                return;
            }
            let tried = null;
            try { tried = parseTried(sessionStorage.getItem(TRIED_KEY)); } catch (_) { /* storage blocked */ }
            if (!shouldReload(local, remote, tried, Date.now(), force)) return;
            try {
                sessionStorage.setItem(TRIED_KEY, JSON.stringify({ version: remote, at: Date.now() }));
            } catch (_) { /* storage blocked */ }
            location.reload();
        }

        // First check after `load`: the page's inline i18n.init() must have run,
        // or the banner would be built in the default locale (seen on send.html,
        // where the fetch answered before the parser reached i18n.init()).
        if (document.readyState === 'complete') check(false);
        else window.addEventListener('load', () => check(false), { once: true });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') check(false);
        });
        window.addEventListener('pageshow', (e) => { if (e.persisted) { last = 0; check(false); } });
        window.addEventListener('online', () => check(true));
    }

    window.UpdateCheck = { extractAppVersion, parseTried, shouldReload, RETRY_MS };
    if (typeof document !== 'undefined' && document.currentScript) start(document.currentScript);
})();
