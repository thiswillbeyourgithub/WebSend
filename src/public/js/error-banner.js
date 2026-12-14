/**
 * Red, dismissible banners stacked at the top of the page.
 *
 * Uncaught errors used to land only in the in-app logs (logger.js) and the
 * devtools console, which a visitor never opens. They now also show up as an
 * explicit red banner with the real message and where it came from, so a
 * failure is visible and reportable instead of a silent dead button.
 * Identical messages collapse into one banner with an "(xN)" counter, and at
 * most MAX_BANNERS are shown, so an error firing in a loop cannot bury the UI.
 *
 *   showErrorBanner(message)                 red banner
 *   showBanner(message, { kind, action })    kind 'error' (default) or 'info';
 *                                            action { label, onClick } adds a button
 *
 * Classic script loaded in <head> right after theme.js so its handlers are in
 * place before any other script can fail; the #banners stack is created on
 * first use. Adapted from neurarium's js/error-banner.js. Generated with the
 * help of Claude Code.
 */
(function () {
    'use strict';

    const MAX_BANNERS = 6;
    const active = new Map(); // message -> { count, countEl }
    const t = (key, params) => (window.i18n ? window.i18n.t(key, params) : key);

    function stack() {
        let el = document.getElementById('banners');
        if (!el && document.body) {
            el = document.createElement('div');
            el.id = 'banners';
            document.body.appendChild(el);
        }
        return el;
    }

    function showBanner(message, { kind = 'error', action = null } = {}) {
        if (!message) return;
        message = String(message);
        const existing = active.get(message);
        if (existing) {
            existing.count += 1;
            existing.countEl.textContent = ` (×${existing.count})`;
            return;
        }
        const container = stack();
        if (!container || active.size >= MAX_BANNERS) return;

        const banner = document.createElement('div');
        banner.className = kind === 'info' ? 'app-banner info-banner' : 'app-banner error-banner';
        banner.setAttribute('role', kind === 'info' ? 'status' : 'alert');
        const text = document.createElement('span');
        text.textContent = message;
        const countEl = document.createElement('span');
        banner.append(text, countEl);
        if (action) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'banner-action';
            btn.textContent = action.label;
            btn.addEventListener('click', action.onClick);
            banner.appendChild(btn);
        }
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'banner-close';
        close.setAttribute('aria-label', t('error.dismiss'));
        close.textContent = '×';
        close.addEventListener('click', () => { banner.remove(); active.delete(message); });
        banner.appendChild(close);
        container.appendChild(banner);
        active.set(message, { count: 1, countEl });
    }

    const showErrorBanner = (message) => showBanner(message);

    // Browser noise that is not an app failure.
    const IGNORED = /ResizeObserver loop/;

    // Capture phase so failed <script>/<link> loads (which do not bubble) are
    // caught too. Only same-origin code assets count: a blocked third-party
    // tracker or a broken image preview is not an app error worth shouting.
    window.addEventListener('error', (event) => {
        if (event.message || event.error) {
            const msg = String(event.message || event.error);
            if (IGNORED.test(msg)) return;
            const file = event.filename ? ` (${event.filename.split('/').pop()}:${event.lineno || 0})` : '';
            showErrorBanner(t('error.prefix', { msg }) + file);
            return;
        }
        const target = event.target;
        const url = target && (target.src || target.href);
        if (!url || !/^(SCRIPT|LINK)$/.test(target.tagName)) return;
        try { if (new URL(url, location.href).origin !== location.origin) return; } catch (_) { return; }
        showErrorBanner(t('error.failedLoad', { what: url }));
    }, true);

    window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        if (reason && reason.name === 'AbortError') return; // cancelled on purpose
        const msg = (reason && (reason.message || String(reason))) || String(reason);
        showErrorBanner(t('error.unhandled', { msg }));
    });

    window.showBanner = showBanner;
    window.showErrorBanner = showErrorBanner;
})();
