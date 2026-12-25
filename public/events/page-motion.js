// Keep browser navigation, focus and scroll restoration intact.
(() => {
    // 内嵌表单与外页共用 sessionStorage，赛事的往返记录只由外页维护。
    if (document.documentElement.dataset?.spaceForm) return;
    const handoffKey = 'forum-event-navigation-v2';
    let clickedPath = '';
    let sourceKey;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const standalone = document.documentElement.hasAttribute('data-event-page');

    function depth(path) {
        if (path === '/' || path === '/index.html' || path === '/studio.html') return 0;
        if (path === '/events/archive.html') return 1;
        if (/^\/events\/[\w-]+\.html$/.test(path)) return 2;
        return -1;
    }

    function sameSitePath(url) {
        if (!url) return '';
        const page = new URL(url, location.href);
        return page.origin === location.origin ? page.pathname : '';
    }

    // Keep the table of contents inside the current history entry. Otherwise
    // every section would add a Back step, including in the embedded studio.
    function jumpToSection(link) {
        if (!standalone && !link.closest?.('.cup-page')) return false;
        if (link.origin !== location.origin || link.pathname !== location.pathname) return false;
        if (standalone && link.getAttribute?.('aria-current') === 'page') {
            history.replaceState(history.state, '', location.pathname + location.search);
            window.scrollTo({ top: 0 });
            return true;
        }
        if (!link.hash || link.search !== location.search) return false;
        const top = link.hash === '#top';
        const section = document.getElementById(link.hash.slice(1));
        if (!top && !section) return false;
        history.replaceState(history.state, '', link.href);
        if (top) window.scrollTo({ top: 0 });
        else {
            section.focus({ preventScroll: true });
            section.scrollIntoView({ block: 'start' });
        }
        return true;
    }

    // Referrers may be absent in the RP-Hub frame. Hand off only an ordinary
    // same-frame click, without saving account, search or other URL parameters.
    window.rememberEventLink = url => {
        const path = sameSitePath(url);
        sourceKey = window.navigation?.currentEntry?.key;
        clickedPath = /^\/events\/typhon\/?$/.test(path) ? '/events/typhon.html' : path;
    };
    document.addEventListener('click', e => {
        if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        const link = e.target.closest?.('a[href]');
        if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
        if (jumpToSection(link)) {
            e.preventDefault();
            return;
        }
        // A direct visit's fallback parent must not point back to this child.
        window.rememberEventLink(link.hasAttribute('data-up') ? '' : link.href);
    });

    window.addEventListener('pagehide', () => {
        try {
            if (depth(location.pathname) >= 0) {
                sessionStorage.setItem(handoffKey, JSON.stringify({
                    from: location.pathname, to: clickedPath, at: Date.now(),
                    events: location.hash === '#events', key: sourceKey
                }));
            } else {
                sessionStorage.removeItem(handoffKey);
            }
        } catch { /* Storage is optional in embedded browsers. */ }
        clickedPath = '';
        sourceKey = undefined;
    });

    function previousPath(restored) {
        const navigation = window.navigation?.activation;
        const timing = performance.getEntriesByType('navigation')[0];
        let handoff;
        try {
            handoff = JSON.parse(sessionStorage.getItem(handoffKey));
            sessionStorage.removeItem(handoffKey);
        } catch { /* Fall back to browser navigation information. */ }
        if (!restored && (navigation?.navigationType === 'reload' || timing?.type === 'reload')) return '';
        const from = sameSitePath(navigation?.from?.url);
        const traversal = restored || timing?.type === 'back_forward' || navigation?.navigationType === 'traverse';
        const arrived = handoff?.to === location.pathname && Date.now() - handoff.at < 60000;
        const directClick = !traversal && arrived && handoff.from !== location.pathname &&
            (!navigation?.from?.url || from === handoff.from) && navigation?.navigationType !== 'replace';
        // Animation follows the last movement. Return follows the original
        // arrival, even after reload or returning from a deeper event page.
        if (standalone && directClick) {
            history.replaceState({
                ...history.state, eventParent: { path: handoff.from, events: handoff.events, key: handoff.key }
            }, '');
        } else if (!standalone && directClick && handoff.from === '/events/pure-love.html' &&
            /^\/card\/[\w-]+\/?$/.test(location.pathname)) {
            window.eventCardEntry = true;
        }
        if (from) return from;
        if (handoff && (traversal || arrived)) return handoff.from;
        return sameSitePath(document.referrer);
    }

    function enterFrom(from) {
        const source = depth(from);
        const target = depth(location.pathname);
        if (source < 0 || target < 0 || source === target) return;
        function enter() {
            // 支持整页过渡的浏览器已经按方向滑过一次，不再叠加。
            if (reduced.matches || document.hidden || window.CSSViewTransitionRule) return;
            document.querySelector('main')?.animate?.([
                { transform: target > source ? 'translateX(9px)' : 'translateX(-9px)' },
                { transform: 'none' }
            ], { id: 'event-page', duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' });
        }
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', enter, { once: true });
        else enter();
    }

    function nameCover(otherPath, transition) {
        if (!transition || reduced.matches) return;
        let cover;
        if (depth(location.pathname) === 1 && depth(otherPath) === 2) {
            const link = Array.from(document.querySelectorAll('.edition-link')).find(el => el.pathname === otherPath);
            cover = link?.closest('.edition-card')?.querySelector('.edition-cover');
        } else if (depth(location.pathname) === 2 && depth(otherPath) === 1) {
            cover = document.querySelector('.edition-art');
        }
        if (!cover) return;
        const bounds = cover.getBoundingClientRect();
        if (bounds.bottom <= 0 || bounds.top >= innerHeight) return;
        cover.style.viewTransitionName = 'event-cover';
        transition.finished.then(() => cover.style.removeProperty('view-transition-name'));
    }

    if (standalone && 'onpagereveal' in window) {
        let previouslyRevealed = false;
        window.addEventListener('pageswap', e => nameCover(sameSitePath(e.activation?.entry?.url), e.viewTransition));
        window.addEventListener('pagereveal', e => {
            const from = previousPath(previouslyRevealed || window.navigation?.activation?.navigationType === 'traverse');
            window.eventFromPath = from;
            previouslyRevealed = true;
            if (e.viewTransition) nameCover(from, e.viewTransition);
            else enterFrom(from);
        });
    } else {
        window.eventFromPath = previousPath(false);
        enterFrom(window.eventFromPath);
        window.addEventListener('pageshow', e => {
            if (!e.persisted) return;
            window.eventFromPath = previousPath(true);
            enterFrom(window.eventFromPath);
        });
    }
})();
