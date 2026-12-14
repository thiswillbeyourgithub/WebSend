/**
 * Guarded umami event tracking (classic script, loaded in <head> on every page).
 *
 * window.trackEvent(name, data) forwards to umami only when the server injected
 * the tracker (UMAMI_URL + UMAMI_WEBSITE_ID set), so a self-hosted instance
 * without analytics sends nothing. Errors are swallowed: metrics never break
 * the app.
 *
 * Delegated click tracking records which control was used, labelled ONLY by
 * data-track, id or aria-label (never by text or href: received files and
 * their links carry user file names). Trailing indices are stripped
 * ("card-menu-btn-3" -> "card-menu-btn") so labels stay a short fixed list.
 *
 * Same pattern as neurarium/public/js/app-init.js, made stricter for privacy.
 * Generated with the help of Claude Code.
 */
(function () {
    'use strict';

    function trackEvent(name, data) {
        try {
            if (window.umami && typeof window.umami.track === 'function') window.umami.track(name, data);
        } catch (_) { /* best-effort */ }
    }

    function clickLabel(el) {
        const raw = el.getAttribute('data-track') || el.id || el.getAttribute('aria-label') || '';
        return raw.replace(/[-_]?\d+$/, '').slice(0, 60);
    }

    window.trackEvent = trackEvent;
    window.Track = { clickLabel };

    document.addEventListener('click', (ev) => {
        const el = ev.target && ev.target.closest && ev.target.closest('[data-track], button');
        if (!el) return;
        const label = clickLabel(el);
        if (label) trackEvent('click', { target: label });
    }, { capture: true });
})();
