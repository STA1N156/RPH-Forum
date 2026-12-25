// The bridge runs in an opaque srcdoc frame. Keep it self-contained when serializing it.
(() => {
    // Let the browser chain scrolling into the reader, even on a map or at the
    // end of a nested panel. A canvas still receives horizontal drags and pinches.
    const gestureStyle = `<style>
@layer rph-reader {
    /* 手机浏览器不要自作主张放大预览里的字，版式按作者写的来。 */
    :where(html) {
        -webkit-text-size-adjust: 100% !important;
        text-size-adjust: 100% !important;
    }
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
        const post = (type, fields) => {
            try {
                window.parent.postMessage({ type, frameId, ...fields }, '*');
            } catch (_) { /* No parent (tests) or a detached frame. */ }
        };
        window.triggerSlash = content => post('slash_command', { content });

        // 竖着滑：卡里有能往这个方向滚的区域，就让它自己滚（浏览器原生）；没有，或者已经滚到头，
        // 就把这次滑动转给外面的页面去滚，松手后的惯性也一起转过去。点按、横向拖动、双指缩放不受影响。
        // 作者没做任何适配也一样：这些监听比卡里的脚本先装，卡里的脚本拦不住竖向滑动。
        const styleOf = node => (typeof getComputedStyle === 'function' ? getComputedStyle(node) : null);
        const room = (node, dy) => {
            const max = (node.scrollHeight || 0) - (node.clientHeight || 0);
            if (max <= 1 || !dy) return false;
            return dy > 0 ? node.scrollTop < max - 1 : node.scrollTop > 0;
        };
        function innerScroller(target, dy) {
            if (typeof document === 'undefined') return null;
            const root = document.scrollingElement || document.documentElement;
            let node = target && target.nodeType === 1 ? target : target && target.parentElement;
            while (node && node.nodeType === 1 && node !== root) {
                const style = styleOf(node);
                if (style && /(auto|scroll|overlay)/.test(style.overflowY) && room(node, dy)) return node;
                node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
            }
            // The frame's own page scrolls only when the frame is shorter than its content.
            const style = root && root.nodeType === 1 ? styleOf(root) : null;
            if (root && style && !/(hidden|clip)/.test(style.overflowY) && room(root, dy)) return root;
            return null;
        }

        // 用页面自己的时钟算松手速度；手指位置用屏幕坐标，外面一滚这个预览跟着移动，屏幕坐标不受影响。
        const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
        const yOf = point => (Number.isFinite(point.screenY) && point.screenY !== 0 ? point.screenY : point.clientY);
        const blocked = event => document.fullscreenElement || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
        window.addEventListener('wheel', event => {
            if (blocked(event) || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            event.stopImmediatePropagation();
            const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (window.innerHeight || 600) : 1;
            const dy = event.deltaY * unit;
            if (innerScroller(event.target, dy)) return post('rph_scroll_hold', { source: 'wheel' });
            if (event.cancelable) event.preventDefault();
            // A mouse wheel moves in big notches and is eased outside; a trackpad sends small steps.
            post('rph_scroll', { dy, source: event.deltaMode === 0 && Math.abs(event.deltaY) < 50 ? 'trackpad' : 'wheel' });
        }, { capture: true, passive: false });

        let startPoint = null, lastPoint = null, axis = '', mode = '', samples = [], quietUntil = 0, touchId = 0;
        window.addEventListener('touchstart', event => {
            // Only suppress a compatibility click from the drag itself. A new tap is intentional.
            quietUntil = 0;
            const point = event.touches[0];
            startPoint = lastPoint = event.touches.length === 1 && !document.fullscreenElement
                ? { x: point.clientX, y: yOf(point), t: now() } : null;
            axis = '';
            mode = '';
            samples = [];
            // A new touch stops a glide that is still running outside.
            if (startPoint) post('rph_scroll_hold', { touchId: ++touchId });
        }, { capture: true, passive: true });
        window.addEventListener('touchmove', event => {
            if (!startPoint || event.touches.length !== 1 || document.fullscreenElement) return;
            const point = event.touches[0];
            const y = yOf(point);
            const dx = Math.abs(point.clientX - startPoint.x);
            const dy = Math.abs(y - startPoint.y);
            if (!axis && Math.max(dx, dy) >= 5) axis = dy > dx ? 'y' : 'x';
            if (axis === 'x' || (!axis && dy <= dx)) return;
            event.stopImmediatePropagation();
            // Until the direction is clear, keep the browser from starting a scroll of its own.
            if (!axis) {
                if (event.cancelable) event.preventDefault();
                return;
            }
            const step = lastPoint.y - y;
            const time = now();
            lastPoint = { x: point.clientX, y, t: time };
            // Decided once per touch: a scroller inside takes the whole gesture, otherwise the page does.
            if (!mode) mode = innerScroller(event.target, step || startPoint.y - y) ? 'inner' : 'page';
            if (mode === 'inner') return;
            if (event.cancelable) event.preventDefault();
            if (!step) return;
            // 反向拖动后，松手速度只看最后一段，不能被前一段的距离抵消。
            if (samples.length && samples[samples.length - 1].dy * step < 0) samples.length = 0;
            samples.push({ dy: step, t: time });
            while (samples.length > 1 && time - samples[0].t > 100) samples.shift();
            post('rph_scroll', { dy: step, source: 'touch', touchId });
        }, { capture: true, passive: false });
        const release = event => {
            if (event.type === 'touchend' && mode === 'page' && samples.length) {
                const time = now();
                // 有的 WebView 抬手前最后一段位移只在 touchend 里出现。
                const finger = event.changedTouches && event.changedTouches[0];
                const tail = finger ? lastPoint.y - yOf(finger) : 0;
                const reversed = Math.abs(tail) >= 5 && tail * samples[samples.length - 1].dy < 0;
                const recent = samples.filter(sample => time - sample.t <= 100);
                const span = !reversed && recent.length ? Math.max(32, time - recent[0].t) : 0;
                const velocity = span ? recent.reduce((sum, sample) => sum + sample.dy, 0) / span : 0;
                post('rph_scroll_end', { velocity: Math.max(-4, Math.min(4, velocity)), touchId });
                // The finger was dragging the page, not pressing a button.
                quietUntil = time + 450;
            }
            startPoint = null;
            mode = '';
            samples = [];
        };
        window.addEventListener('touchend', release, { capture: true, passive: true });
        window.addEventListener('touchcancel', release, { capture: true, passive: true });
        window.addEventListener('click', event => {
            if (quietUntil && now() < quietUntil) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            quietUntil = 0;
        }, true);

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
        // 预览还在屏幕外时，浏览器会暂停它的动画帧和尺寸监听。用计时器兜底，
        // 滑到跟前时高度已经是对的，正文不会突然被撑开。
        function updateHeight() {
            if (scheduled) return;
            scheduled = true;
            const run = () => { if (scheduled) measure(); };
            requestAnimationFrame(run);
            setTimeout(run, 180);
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
        window.addEventListener('load', () => {
            updateHeight();
            // 屏幕外收不到尺寸变化，页面自己的脚本排完版后再各量一次。
            for (const wait of [400, 1200, 3000]) setTimeout(updateHeight, wait);
        });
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

    // 外面这一侧：把预览里转出来的滑动交给包着它的滚动区（作品详情、工作台详情、展开的预览），
    // 鼠标滚轮按格缓动，触屏跟手，松手后带惯性滑一段。只认本页自己的 iframe 发来的消息。
    function listen() {
        if (typeof window === 'undefined' || typeof document === 'undefined' || window.__rphScrollRelay) return;
        window.__rphScrollRelay = true;
        let glide = 0, easeFrame = 0, easeNode = null, easeTarget = 0, activeTouch = null;
        const frameOf = source => [...document.querySelectorAll('iframe')].find(frame => frame.contentWindow === source);
        const limit = node => node.scrollHeight - node.clientHeight;
        const canMove = (node, dy) => (dy > 0 ? node.scrollTop < limit(node) - 1 : node.scrollTop > 0);
        function scrollerFor(frame, dy) {
            for (let node = frame.parentElement; node; node = node.parentElement) {
                if (node === document.body || node === document.documentElement) break;
                const style = getComputedStyle(node);
                if (/(auto|scroll|overlay)/.test(style.overflowY) && limit(node) > 1 && canMove(node, dy)) return node;
            }
            const page = document.scrollingElement || document.documentElement;
            return canMove(page, dy) ? page : null;
        }
        const stop = () => {
            activeTouch = null;
            cancelAnimationFrame(glide);
            cancelAnimationFrame(easeFrame);
            glide = easeFrame = 0;
            easeNode = null;
        };
        // 下一次手势可能从预览外的正文开始，此时子页面收不到 touchstart。
        for (const type of ['touchstart', 'pointerdown', 'wheel', 'keydown'])
            window.addEventListener(type, stop, { capture: true, passive: true });
        function ease(node, dy) {
            // 同向滚轮累加，反向时从眼前的位置开始。
            if (easeNode !== node || !easeFrame || (easeTarget - node.scrollTop) * dy < 0) {
                stop();
                easeNode = node;
                easeTarget = node.scrollTop;
            }
            easeTarget = Math.max(0, Math.min(limit(node), easeTarget + dy));
            if (easeFrame) return;
            const tick = () => {
                const before = easeNode.scrollTop;
                const gap = easeTarget - before;
                if (Math.abs(gap) < 1) {
                    easeNode.scrollTop = easeTarget;
                    easeFrame = 0;
                    return;
                }
                easeNode.scrollTop = before + gap * 0.24;
                easeFrame = easeNode.scrollTop === before ? 0 : requestAnimationFrame(tick);
            };
            easeFrame = requestAnimationFrame(tick);
        }
        window.addEventListener('message', event => {
            const data = event.data;
            const type = data && data.type;
            if (type !== 'rph_scroll' && type !== 'rph_scroll_end' && type !== 'rph_scroll_hold') return;
            const frame = frameOf(event.source);
            if (!frame) return;
            // 松手消息可能晚于正文里的下一次按下。只接收当前预览中这一次拖动的消息。
            if (type === 'rph_scroll_hold') {
                stop();
                if (data.source !== 'wheel') activeTouch = { frame, frameId: data.frameId, touchId: data.touchId };
                return;
            }
            if (type === 'rph_scroll_end' || data.source === 'touch') {
                if (!activeTouch || activeTouch.frame !== frame ||
                    activeTouch.frameId !== data.frameId || activeTouch.touchId !== data.touchId) return;
            }
            if (type === 'rph_scroll') {
                const dy = Math.max(-3000, Math.min(3000, Number(data.dy) || 0));
                const node = dy && scrollerFor(frame, dy);
                if (node && data.source === 'wheel') return ease(node, dy);
                if (data.source !== 'touch') stop();
                if (node) node.scrollTop += dy;
                return;
            }
            stop();
            let velocity = Math.max(-6, Math.min(6, Number(data.velocity) || 0));
            const node = Math.abs(velocity) >= 0.05 && scrollerFor(frame, velocity);
            if (!node) return;
            let last = 0;
            const step = time => {
                const dt = last ? Math.max(0, Math.min(40, time - last)) : 16;
                last = time;
                const before = node.scrollTop;
                node.scrollTop = before + velocity * dt;
                velocity *= Math.pow(0.94, dt / 16);
                glide = Math.abs(velocity) > 0.03 && node.scrollTop !== before ? requestAnimationFrame(step) : 0;
            };
            glide = requestAnimationFrame(step);
        });
    }
    listen();

    const api = { installBridge, gestureStyle, listen };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else globalThis.PreviewFrame = api;
})();
