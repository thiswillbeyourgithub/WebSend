/**
 * tour-steps.js: WebSend's guided tours, played by the generic engine in
 * tour.js. One short tour per page (landing, send, receive):
 *
 *   - runs once on the first visit of each page (localStorage
 *     websend.tourSeen.<page>), marked seen when it starts so a reload mid-tour
 *     does not loop;
 *   - replayable from the sidebar ("Guided tour", any page), from the About
 *     dialog (a link to /?tour=1) and from ?tour=1 on any page;
 *   - send/receive only tour the pre-pairing screen, and the tour ends as soon
 *     as the page leaves it (opts.alive), so a real pairing is never covered.
 *
 * Every selector used here is checked against the HTML (or sidebar.js, which
 * builds the sidebar) by test/unit/tour-anchors.test.mjs, and every step is
 * played with real clicks by tools/tour_walk.py.
 *
 * Exposes window.WebSendTour = { STEPS, page, start(), maybeAutoStart() }.
 * Written with Claude Code.
 */
(function () {
    'use strict';

    const t = (key) => i18n.t(key);
    const shown = (id) => {
        const n = document.getElementById(id);
        return !!n && !n.classList.contains('hidden');
    };
    const sidebarOpen = () => {
        const s = document.getElementById('sidebar');
        return !!s && s.classList.contains('visible');
    };
    const closeSidebar = () => { if (sidebarOpen()) document.getElementById('sidebar-close').click(); };

    const STEPS = {
        index: [
            { id: 'welcome', text: () => t('tour.index.welcome') },
            { id: 'receive', target: 'a[href="/receive.html"]', text: () => t('tour.index.receive') },
            { id: 'send', target: 'a[href="/send.html"]', text: () => t('tour.index.send') },
            { id: 'theme', target: '[data-theme-toggle]', text: () => t('tour.index.theme') },
            // Hands-on: the reader opens the settings themselves.
            { id: 'settings', target: '#kebab-btn', interactive: true, before: closeSidebar, text: () => t('tour.index.settings') },
            {
                id: 'sidebar', target: '#sidebar', text: () => t('tour.index.sidebar'),
                // Reached with Back from the end, or if the click did not open it.
                before: () => { if (!sidebarOpen()) document.getElementById('kebab-btn').click(); },
                after: closeSidebar,
            },
        ],
        send: [
            { id: 'scan', target: '#start-scan-btn', text: () => t('tour.send.scan') },
            { id: 'paste', target: '.link-paste-wrapper', text: () => t('tour.send.paste') },
            // Reverse mode. Skipped by the tour engine where the button is
            // removed (open sender host of a split-auth deploy).
            { id: 'host', target: '#host-mode-btn', text: () => t('tour.send.host') },
            { id: 'after', text: () => t('tour.send.after') },
        ],
        receive: [
            { id: 'qr', target: '#qr-container', text: () => t('tour.receive.qr') },
            { id: 'after', text: () => t('tour.receive.after') },
        ],
    };

    /** Only tour the screen the steps describe; end the tour once it is left. */
    const ALIVE = {
        index: () => true,
        send: () => shown('step-scan'),
        receive: () => shown('step-qr'),
    };

    // An invite link (/send/ROOM#SECRET:K, from a camera app) serves send.html too.
    // A reverse invite (/receive/ROOM#SECRET:K, QR shown by a PC without
    // camera) serves receive.html in join mode: page stays null there on
    // purpose, since the receive tour points at the QR this mode hides.
    const path = location.pathname;
    const isInvite = path.startsWith('/send/') || path.startsWith('/receive/');
    const page = path.startsWith('/send/') ? 'send'
        : ({ '/': 'index', '/index.html': 'index', '/send.html': 'send', '/receive.html': 'receive' })[path] || null;
    const SEEN_KEY = 'websend.tourSeen.' + page;

    // Arriving on an invite link means the user is mid-pairing, not
    // discovering the app. Suppress auto-tours for the rest of the tab
    // session (sessionStorage survives same-tab navigations) so the
    // tutorial cannot pop up on a page they reach afterwards, e.g. the
    // Back link from the camera view to / and then Send again. Manual
    // replay (sidebar, About, ?tour=1) is unaffected.
    const SUPPRESS_KEY = 'websend.tourSuppress';
    if (isInvite) {
        try { sessionStorage.setItem(SUPPRESS_KEY, '1'); } catch (_) { /* private mode */ }
    }

    function start() {
        if (!page || !window.Tour) return;
        try { localStorage.setItem(SEEN_KEY, '1'); } catch (_) { /* private mode */ }
        if (window.trackEvent) window.trackEvent('tour-start', { page });
        window.Tour.start(STEPS[page], {
            labels: { back: t('tour.back'), skip: t('tour.skip'), next: t('tour.next'), done: t('tour.done') },
            alive: ALIVE[page],
            onEnd: (reason, step) => { if (window.trackEvent) window.trackEvent('tour-end', { page, reason, step }); },
        });
    }

    /** ?tour=1 always starts it (and is dropped from the URL); else once per page. */
    function maybeAutoStart() {
        if (!page) return;
        const params = new URLSearchParams(location.search);
        if (params.get('tour') === '1') {
            params.delete('tour');
            const qs = params.toString();
            history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
            return start();
        }
        // An invite arrival earlier in this tab session suppresses auto-tours
        // (set at parse time above); ?tour=1 above still forces a replay.
        try { if (sessionStorage.getItem(SUPPRESS_KEY)) return; } catch (_) { /* private mode */ }
        let seen = '1';
        try { seen = localStorage.getItem(SEEN_KEY); } catch (_) { /* private mode: never auto-run */ }
        if (seen || !ALIVE[page]()) return;
        if (isInvite) return; // a pairing in progress, not a first look
        start();
    }

    window.WebSendTour = { STEPS, page, start, maybeAutoStart };

    // After `load`: the pages' inline scripts (i18n.init, buildSidebar) have run by then.
    if (document.readyState === 'complete') maybeAutoStart();
    else window.addEventListener('load', maybeAutoStart, { once: true });
})();
