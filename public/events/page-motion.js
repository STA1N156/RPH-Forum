// Keep browser navigation, focus and scroll restoration intact.
(() => {
    const handoffKey = 'forum-event-navigation';
    let clickedPath = '';
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const standalone = document.documentElement.hasAttribute('data-event-page');

    function depth(path) {
        if (path === '/' || path === '/index.html') return 0;
        if (path === '/events/archive.html') return 1;
        if (/^\/events\/[\w-]+\.html$/.test(path)) return 2;
        return -1;
    }

    function sameSitePath(url) {
        if (!url) return '';
        const page = new URL(url, location.href);
        return page.origin === location.origin ? page.pathname : '';
    }

    // The plaza sends Referrer-Policy: no-referrer. Carry just the local route
    // pair across an ordinary link click when the browser omits activation.from.
    document.addEventListener('click', e => {
        if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        const link = e.target.closest?.('a[href]');
        if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
        clickedPath = sameSitePath(link.href);
    });

    window.addEventListener('pagehide', () => {
        try {
            if (depth(location.pathname) >= 0) {
                sessionStorage.setItem(handoffKey, JSON.stringify([location.pathname, clickedPath]));
            } else {
                sessionStorage.removeItem(handoffKey);
            }
        } catch { /* Storage is optional in embedded browsers. */ }
        clickedPath = '';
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
        if (navigation?.from?.url) return sameSitePath(navigation.from.url);
        if (handoff && (restored || timing?.type === 'back_forward' || handoff[1] === location.pathname)) {
            return handoff[0];
        }
        return sameSitePath(document.referrer);
    }

    function enterFrom(from) {
        const source = depth(from);
        const target = depth(location.pathname);
        if (source < 0 || target < 0 || source === target) return;
        function enter() {
            if (reduced.matches || document.hidden) return;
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
