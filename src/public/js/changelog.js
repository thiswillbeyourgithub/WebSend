/**
 * "What's new" popup: renders GET /api/changelog (parsed server-side from
 * src/changelog/<version>/changelog.md) in a modal that reuses the About
 * modal styles.
 *
 *   changelog.open()              every release (sidebar "What's new" action)
 *   changelog.open('6.0.0')       only releases newer than 6.0.0
 *   changelog.maybeAutoOpen(ver)  called with /api/config.version on the
 *                                 landing page: the first visit only records
 *                                 the version silently; a later visit on a
 *                                 newer version shows what changed since.
 *
 * Everything is rendered with textContent (no innerHTML), so a changelog line
 * can never inject markup. Generated with the help of Claude Code.
 */
(function () {
    'use strict';

    const SEEN_KEY = 'websend.changelogSeen';
    const COMMIT_URL = 'https://github.com/thiswillbeyourgithub/WebSend/commit/';

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function close(modal) { modal.remove(); }

    function render(releases, since) {
        document.getElementById('changelog-modal')?.remove();
        const locale = window.i18n ? i18n.getLocale() : 'en';
        const t = (key, params) => (window.i18n ? i18n.t(key, params) : key);

        const modal = el('div', 'about-modal');
        modal.id = 'changelog-modal';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        const content = el('div', 'about-modal-content');
        const scroll = el('div', 'about-modal-scroll changelog-scroll');
        scroll.appendChild(el('h2', null, since ? t('changelog.sinceTitle', { version: since }) : t('changelog.title')));

        if (!releases.length) scroll.appendChild(el('p', null, t('changelog.empty')));
        for (const rel of releases) {
            const head = el('h3', 'changelog-release', 'v' + rel.version);
            head.appendChild(el('span', 'changelog-date', rel.date));
            scroll.appendChild(head);
            for (const section of rel.sections) {
                if (!section.items.length) continue;
                scroll.appendChild(el('div', 'changelog-cat', t('changelog.cat.' + section.key)));
                const ul = el('ul');
                for (const item of section.items) {
                    const li = el('li', null, item[locale] || item.en);
                    for (const sha of item.commits) {
                        const a = el('a', 'changelog-commit', sha.slice(0, 7));
                        a.href = COMMIT_URL + encodeURIComponent(sha);
                        a.target = '_blank';
                        a.rel = 'noopener noreferrer';
                        li.append(' ', a);
                    }
                    ul.appendChild(li);
                }
                scroll.appendChild(ul);
            }
        }

        const closeBtn = el('button', 'about-close-btn', t('common.close'));
        closeBtn.type = 'button';
        closeBtn.addEventListener('click', () => close(modal));
        scroll.appendChild(closeBtn);
        modal.addEventListener('click', (e) => { if (e.target === modal) close(modal); });
        modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(modal); });

        content.appendChild(scroll);
        modal.appendChild(content);
        document.body.appendChild(modal);
        closeBtn.focus({ preventScroll: true }); // Esc works at once, title stays in view
    }

    /** Fetch and show the release notes; `since` limits them to newer releases. */
    async function open(since) {
        const query = since ? '?since=' + encodeURIComponent(since) : '';
        const res = await fetch('/api/changelog' + query);
        if (!res.ok) throw new Error('GET /api/changelog: HTTP ' + res.status);
        const { releases } = await res.json();
        if (since && !releases.length) return false; // nothing newer to show
        render(releases, since);
        return true;
    }

    /** First visit: remember `version`. Newer version: show what changed. */
    async function maybeAutoOpen(version) {
        if (!version) return;
        let seen = null;
        try { seen = localStorage.getItem(SEEN_KEY); } catch (_) { return; }
        if (seen === version) return;
        // Leave the key untouched during the guided tour so the popup shows next time.
        if (seen && window.__TOUR_ACTIVE__) return;
        try { localStorage.setItem(SEEN_KEY, version); } catch (_) { /* private mode */ }
        if (seen) await open(seen).catch(() => {}); // non-fatal
    }

    window.changelog = { open, maybeAutoOpen };
})();
