// Align the standalone event pages with the plaza, including RP-Hub's embedded theme.
(() => {
    'use strict';
    const root = document.documentElement;

    function syncTheme() {
        if (ForumTheme.followsParent) return;
        try {
            const saved = localStorage.getItem('forum-appearance');
            if (saved === 'dark' || saved === 'light') return;
            const plaza = JSON.parse(localStorage.getItem('wanxiang-preview-1'));
            root.dataset.appTheme = plaza?.light ? 'light' : 'dark';
        } catch {
            root.dataset.appTheme = 'dark';
        }
    }
    syncTheme();
    window.addEventListener('forum-theme-change', syncTheme);
    window.addEventListener('pageshow', syncTheme);

    // 只接受当前历史项记录的站内点击来源。分享链接和直接打开的页面使用 HTML 里的默认上级。
    function parentPage() {
        const parent = history.state?.eventParent;
        switch (parent?.path) {
            case '/':
            case '/index.html':
                return parent.events ? ['赛事', '/?v=5#events'] : ['广场', '/?v=5#home'];
            case '/studio.html': return ['工作台', '/studio.html?open=overview'];
            case '/events/archive.html': return ['往届赛事', '/events/archive.html'];
            case '/events/pure-love.html': return ['纯爱杯', '/events/pure-love.html'];
            case '/events/typhon.html': return ['提丰杯', '/events/typhon.html'];
            default: return null;
        }
    }
    function setParentLink() {
        const up = document.querySelector('a[data-up]');
        const parent = parentPage();
        if (!up || !parent) return;
        const [label, href] = parent;
        up.href = href;
        up.title = '返回' + label;
        up.setAttribute('aria-label', up.title);
        up.querySelector('span').textContent = label;
    }
    window.addEventListener('pageshow', setParentLink);
    window.addEventListener('pagereveal', () => requestAnimationFrame(setParentLink));
    document.addEventListener('DOMContentLoaded', setParentLink);
    document.addEventListener('click', event => {
        const up = event.target.closest?.('a[data-up]');
        if (!up || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (!parentPage()) return;
        // The frame's entry list is safer than the joint history length in RP-Hub.
        const nav = window.navigation;
        if (nav?.currentEntry && nav.entries && nav.back) {
            const previous = nav.entries()[nav.currentEntry.index - 1];
            const parent = history.state.eventParent;
            if (!previous) return;
            // no-referrer 下 Chrome 可能隐藏上一项的 URL，此时只认离开前记录的同一历史项。
            if (previous.url) {
                const source = new URL(previous.url);
                if (source.origin !== location.origin || source.pathname !== parent.path) return;
            } else if (!parent.key || parent.key !== previous.key) return;
            event.preventDefault();
            nav.back().finished.catch(error => {
                if (error.name !== 'AbortError') location.assign(up.href);
            });
        } else if (history.length > 1) {
            event.preventDefault();
            history.back();
        }
    });

    document.addEventListener('DOMContentLoaded', () => {
        const theme = document.getElementById('event-theme');
        const share = document.getElementById('event-share');
        const feedback = document.getElementById('event-feedback');
        const dialog = document.getElementById('event-copy');
        const link = dialog.querySelector('input');
        let timeout;

        function updateButton() {
            theme.hidden = ForumTheme.followsParent;
            theme.title = root.dataset.appTheme === 'dark' ? '切换浅色' : '切换深色';
            theme.setAttribute('aria-label', theme.title);
        }
        updateButton();
        theme.addEventListener('click', () => ForumTheme.toggle());
        window.addEventListener('forum-theme-change', updateButton);
        window.addEventListener('pageshow', updateButton);

        share.addEventListener('click', async () => {
            const url = new URL(location.pathname, location.origin);
            const query = document.getElementById('work-search')?.value.trim();
            const track = document.querySelector('.cup-track[aria-pressed=true]')?.dataset.track;
            if (query) url.searchParams.set('q', query);
            if (document.getElementById('linked-only')?.checked) url.searchParams.set('linked', '1');
            if (track) url.searchParams.set('track', track);
            if (location.hash && document.getElementById(location.hash.slice(1))) url.hash = location.hash;
            try {
                await navigator.clipboard.writeText(url.href);
                clearTimeout(timeout);
                feedback.textContent = '已复制分享链接';
                timeout = setTimeout(() => { feedback.textContent = ''; }, 2300);
            } catch {
                link.value = url.href;
                dialog.showModal();
                link.select();
            }
        });
        link.addEventListener('click', () => link.select());
        dialog.addEventListener('click', event => {
            if (event.target === dialog) dialog.close();
        });
    });
})();
