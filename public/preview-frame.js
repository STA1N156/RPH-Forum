// The bridge runs in an opaque srcdoc frame. Keep it self-contained when serializing it.
(() => {
    // Let the browser chain scrolling into the reader, even on a map or at the
    // end of a nested panel. A canvas still receives horizontal drags and pinches.
    const gestureStyle = `<style>
@layer rph-reader {
    :where(html, body, body *):not(:fullscreen, :fullscreen *) {
        overscroll-behavior-y: auto !important;
        touch-action: manipulation !important;
    }
    :where(canvas, [style*="touch-action" i]):not(:fullscreen, :fullscreen *) {
        touch-action: pan-y !important;
    }
}
</style>`;

    function installBridge(frameId) {
        const post = (type, fields) => window.parent.postMessage({ type, frameId, ...fields }, '*');
        window.triggerSlash = content => post('slash_command', { content });

        // Capture before card scripts. Do not cancel the browser's default action:
        // it knows which inner scroller can move and when to continue up the page.
        const capture = { capture: true, passive: true };
        window.addEventListener('wheel', event => {
            if (document.fullscreenElement || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.stopImmediatePropagation();
        }, capture);

        let startPoint = null, axis = '';
        window.addEventListener('touchstart', event => {
            const point = event.touches[0];
            startPoint = event.touches.length === 1 ? { x: point.clientX, y: point.clientY } : null;
            axis = '';
        }, capture);
        window.addEventListener('touchmove', event => {
            if (!startPoint || event.touches.length !== 1 || document.fullscreenElement) return;
            const point = event.touches[0];
            const dx = Math.abs(point.clientX - startPoint.x);
            const dy = Math.abs(point.clientY - startPoint.y);
            if (!axis && Math.max(dx, dy) >= 5) axis = dy > dx ? 'y' : 'x';
            if (axis === 'y' || (!axis && dy > dx)) event.stopImmediatePropagation();
        }, capture);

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
            // A spare pixel is harmless. Clipping one pixel creates a scrollable iframe.
            if (!height || height === lastHeight || height === lastHeight - 1) return;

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

    const api = { installBridge, gestureStyle };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else globalThis.PreviewFrame = api;
})();
