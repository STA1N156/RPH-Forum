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

    // 返回上一级：刚从上一级点进来的，就退回去（保留在那一页的位置和状态，翻页动画按「后退」走）；
    // 直接打开或从别处来的，就打开上一级页面。
    document.addEventListener('click', event => {
        const up = event.target.closest?.('a[data-up]');
        if (!up || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (window.eventFromPath === up.dataset.up && history.length > 1) {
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
