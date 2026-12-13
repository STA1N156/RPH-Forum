// The bridge runs in an opaque srcdoc frame. Keep it self-contained when serializing it.
(() => {
    function installBridge(frameId) {
        const post = (type, fields) => window.parent.postMessage({ type, frameId, ...fields }, '*');
        window.triggerSlash = content => post('slash_command', { content });

        let lastHeight = 0, scheduled = false;
        let lastViewport = 0, growthSteps = 0, lastResize = 0;
        function measure() {
            scheduled = false;
            const body = document.body;
            if (!body) return;
            // The root scrollHeight includes the current viewport, so it cannot detect a collapse.
            // Descendants of a scrollable panel should not stretch the entire preview either.
            const top = body.getBoundingClientRect().top;
            let height = body.offsetHeight || 0;
            for (const child of body.children) {
                if (/^(SCRIPT|STYLE|LINK)$/.test(child.tagName)) continue;
                const style = window.getComputedStyle(child);
                if (style.position === 'fixed') continue;
                const margin = parseFloat(style.marginBottom) || 0;
                height = Math.max(height, child.getBoundingClientRect().bottom - top + margin);
            }
            height = Math.ceil(height);
            if (!height || Math.abs(height - lastHeight) <= 1) return;

            // A 100vh root plus a footer would grow its own viewport on every resize.
            // Stop that feedback loop. The frame can still scroll and respond to later edits.
            const now = Date.now();
            const viewport = window.innerHeight;
            const followingResize = Math.abs(viewport - lastHeight) <= 1 && viewport > lastViewport;
            if (viewport !== lastViewport) {
                growthSteps = followingResize && height > viewport && now - lastResize < 500 ? growthSteps + 1 : 0;
                lastViewport = viewport;
            }
            if (growthSteps >= 3 && height > viewport && now - lastResize < 500) return;
            lastResize = now;
            lastHeight = height;
            post('rph_iframe_resize', { height });
        }
        function updateHeight() {
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(measure);
        }
        window.updateHeight = updateHeight; // Used by card scripts after async rendering.
        function start() {
            if (window.ResizeObserver) {
                const observer = new ResizeObserver(updateHeight);
                observer.observe(document.body);
            } else {
                setInterval(updateHeight, 1000);
            }
            updateHeight();
        }
        if (document.body) start();
        else document.addEventListener('DOMContentLoaded', start, { once: true });
        window.addEventListener('load', updateHeight);
        window.addEventListener('resize', updateHeight);
        document.addEventListener('load', updateHeight, true);
        document.addEventListener('transitionend', updateHeight, true);
        window.addEventListener('click', event => {
            const target = event.target?.closest?.('[data-slash]');
            if (target) {
                event.preventDefault();
                const command = target.getAttribute('data-slash');
                if (command) window.triggerSlash(command);
            }
            updateHeight();
        });
    }

    // Do not reload the iframe on mode changes. Menus and maps can keep their current state.
    function syncInteraction(frame) {
        if (!frame.hasAttribute('data-card-interactive')) return;
        const reader = frame.closest('.reader-scroll, .overflow-y-auto');
        if (!reader || !frame.closest('.character-reader-body')) return;
        const host = frame.parentElement;
        const controls = host.querySelector(':scope > .card-frame-controls');
        // A portrait introduction can be shorter than the reader and still fill the thumb area.
        const tall = frame.offsetHeight >= Math.min(340, reader.clientHeight / 2);
        if (!tall) {
            if (controls) {
                controls.remove();
                frame.removeAttribute('inert');
            }
            return;
        }
        if (controls) return;
        const bar = document.createElement('div');
        bar.className = 'card-frame-controls';
        const status = document.createElement('span');
        const toggle = document.createElement('button');
        toggle.type = 'button';
        function setMode(interactive) {
            frame.toggleAttribute('inert', !interactive);
            status.textContent = interactive ? '正在操作卡片' : '可在卡面上滑动浏览';
            toggle.textContent = interactive ? '退出交互' : '操作卡片';
        }
        toggle.addEventListener('click', () => setMode(frame.hasAttribute('inert')));
        bar.append(status, toggle);
        setMode(false);
        host.insertBefore(bar, frame);
    }

    const api = { installBridge, syncInteraction };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else globalThis.PreviewFrame = api;
})();
