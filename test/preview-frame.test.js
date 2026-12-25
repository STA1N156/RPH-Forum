const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { frameStyle } = require('../public/ui-template-preview');
const { installBridge, listen } = require('../public/preview-frame');

function injectBridge(context) {
    // The iframe gets the function source only, without the module's lexical scope.
    context.window = context;
    vm.runInNewContext(`(${installBridge.toString()})("opening-1")`, context);
}

test('a bridge injected into the head observes the later body and reports expansion and collapse', () => {
    const messages = [];
    const frames = [];
    const observers = new Map();
    let now = 5000;
    const document = Object.assign(new EventTarget(), {
        readyState: 'loading',
        documentElement: {},
        body: null,
        createRange: () => ({ selectNodeContents() {}, getBoundingClientRect: bounds })
    });
    const context = {
        document,
        Date: { now: () => now },
        innerHeight: 240,
        parent: { postMessage(message) { messages.push({ ...message }); } },
        addEventListener() {},
        requestAnimationFrame(callback) { frames.push(callback); },
        setTimeout() {},
        getComputedStyle: () => ({ position: 'static', marginBottom: '0px' }),
        ResizeObserver: class {
            constructor(callback) { this.callback = callback; }
            observe(node) { observers.set(node, this.callback); }
        }
    };
    const flush = () => frames.splice(0).forEach(callback => callback());
    let height = 320;
    function bounds() { return { top: 0, height, bottom: height }; }

    injectBridge(context);
    flush();
    assert.deepEqual(messages, []);
    const panel = { tagName: 'DIV', offsetTop: 0, get offsetHeight() { return height; }, getBoundingClientRect: bounds };
    const body = {
        children: [panel], childNodes: [panel], getBoundingClientRect: bounds,
        get offsetHeight() { return height; }
    };
    document.body = body;
    document.readyState = 'interactive';
    document.dispatchEvent(new Event('DOMContentLoaded'));
    flush();
    assert.ok(observers.has(body));
    const resize = height => ({ type: 'rph_iframe_resize', frameId: 'opening-1', height });
    assert.deepEqual(messages, [resize(320)]);
    function layout(nextHeight) {
        // The previous iframe height is still the viewport during collapse.
        context.innerHeight = messages.at(-1).height;
        height = nextHeight;
        document.documentElement.scrollHeight = Math.max(context.innerHeight, height);
        observers.get(body)([{ target: body, contentRect: bounds() }]);
        flush();
    }
    for (const value of [320, 321, 1850, 1850, 240, 240]) layout(value);
    context.updateHeight();
    flush();
    assert.deepEqual(messages, [resize(320), resize(321), resize(1850), resize(240)]);

    // A 100vh panel plus an 80px footer grows each time the parent applies a new height.
    const before = messages.length;
    for (let frame = 0; frame < 20; frame++) {
        now += 16;
        layout(messages.at(-1).height + 80);
    }
    assert.ok(messages.length > before && messages.length < before + 20, 'viewport feedback must settle');
    now += 2000;
    layout(210);
    assert.deepEqual(messages.at(-1), resize(210));

    context.triggerSlash('/echo 开场');
    assert.deepEqual(messages.at(-1), { type: 'slash_command', frameId: 'opening-1', content: '/echo 开场' });
});

test('vertical swipes that the card cannot scroll are handed to the page, other gestures reach the card', () => {
    const document = new EventTarget();
    const events = new EventTarget();
    const bubble = [];
    const messages = [];
    const context = {
        document, requestAnimationFrame() {}, setTimeout() {},
        parent: { postMessage(message) { messages.push({ ...message }); } },
        getComputedStyle: () => ({ overflowY: 'auto' }),
        addEventListener(type, handler, options) {
            if (options === true || options?.capture) events.addEventListener(type, handler);
            else bubble.push([type, handler]);
        }
    };
    injectBridge(context);
    // A card registers its own capture handlers after the bridge, before the bubble phase.
    for (const type of ['wheel', 'touchstart', 'touchmove', 'click']) {
        events.addEventListener(type, event => {
            event.reachedCard = true;
            if (type === 'wheel' || type === 'touchmove') event.preventDefault();
        });
    }
    for (const [type, handler] of bubble) events.addEventListener(type, handler);
    function send(type, fields, reachesCard, cancelled = reachesCard && (type === 'wheel' || type === 'touchmove')) {
        const { timeStamp, ...rest } = fields;
        const event = Object.assign(new Event(type, { cancelable: true }), rest);
        if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
        events.dispatchEvent(event);
        assert.equal(Boolean(event.reachedCard), reachesCard, type);
        assert.equal(event.defaultPrevented, cancelled, type);
    }
    const scrolls = () => messages.filter(m => m.type === 'rph_scroll').map(m => [m.dy, m.source]);
    const wheel = { deltaX: 1, deltaY: 60 };
    const touch = (clientX, clientY) => ({ clientX, clientY });
    const start = { touches: [touch(20, 80)] };

    // Nothing inside can scroll: the bridge cancels the frame's own default and the page scrolls.
    send('wheel', wheel, false, true);
    send('wheel', { deltaX: 1, deltaY: 3, deltaMode: 1 }, false, true);
    assert.deepEqual(scrolls(), [[60, 'wheel'], [48, 'wheel']]);
    send('wheel', { ...wheel, ctrlKey: true }, true);
    send('wheel', { deltaX: 60, deltaY: 1 }, true);
    send('touchstart', start, true);
    assert.equal(messages.at(-1).type, 'rph_scroll_hold');
    send('touchmove', { touches: [touch(21, 70)], timeStamp: 10 }, false, true);
    send('touchmove', { touches: [touch(21, 40)], timeStamp: 26 }, false, true);
    assert.deepEqual(scrolls().slice(2), [[10, 'touch'], [30, 'touch']]);
    send('touchmove', { touches: [touch(22, 80), touch(10, 30)] }, true);
    send('touchend', { touches: [], timeStamp: 30 }, false, false);
    assert.equal(messages.at(-1).type, 'rph_scroll_end');
    assert.ok(messages.at(-1).velocity > 1, 'a quick swipe keeps gliding outside');
    // The finger was dragging, so the click that follows does not press a card button.
    send('click', { timeStamp: 40 }, false, true);
    send('click', { timeStamp: 900 }, true, false);
    send('touchstart', start, true);
    send('touchmove', { touches: [touch(20, 60)], timeStamp: 910 }, false, true);
    send('touchend', { touches: [], timeStamp: 920 }, false, false);
    send('touchstart', start, true);
    send('touchend', { touches: [], timeStamp: 971 }, false, false);
    send('click', { timeStamp: 980 }, true, false);
    send('touchstart', start, true);
    send('touchmove', { touches: [touch(80, 82)] }, true);

    // A panel inside the card that can still move keeps the gesture; nothing is handed over.
    Object.assign(events, { nodeType: 1, scrollHeight: 500, clientHeight: 200, scrollTop: 0, parentElement: null });
    const before = messages.length;
    send('wheel', wheel, false, false);
    send('touchstart', start, true);
    send('touchmove', { touches: [touch(21, 60)], timeStamp: 50 }, false, false);
    assert.equal(messages.filter(m => m.type === 'rph_scroll').length, scrolls().length);
    assert.equal(messages.slice(before).filter(m => m.type === 'rph_scroll').length, 0);

    document.fullscreenElement = {};
    send('wheel', wheel, true);
    send('touchstart', start, true);
    send('touchmove', { touches: [touch(21, 60)] }, true);
});

// Exercise both ends of the bridge with one scrollable reader and a controllable clock.
function readerPreview({ deferEnd = false } = {}) {
    const outer = new EventTarget(), inner = new EventTarget();
    const reader = { scrollTop: 800, scrollHeight: 5000, clientHeight: 600 };
    const frame = { contentWindow: {}, parentElement: reader };
    const other = { contentWindow: {}, parentElement: reader };
    const releases = [];
    function deliver(data, from = frame) {
        outer.dispatchEvent(Object.assign(new Event('message'), { source: from.contentWindow, data }));
    }
    const frames = new Map();
    let now = 1000, nextId = 0;
    vm.runInNewContext(`(${listen.toString()})()`, {
        window: outer,
        document: { querySelectorAll: () => [frame, other], scrollingElement: { scrollHeight: 0, clientHeight: 0 } },
        getComputedStyle: () => ({ overflowY: 'auto' }),
        requestAnimationFrame(fn) { frames.set(++nextId, fn); return nextId; },
        cancelAnimationFrame(id) { frames.delete(id); }
    });
    injectBridge({
        document: new EventTarget(),
        performance: { now: () => now },
        addEventListener: inner.addEventListener.bind(inner),
        getComputedStyle: () => ({ overflowY: 'auto' }),
        parent: {
            postMessage(data) {
                if (deferEnd && data.type === 'rph_scroll_end') releases.push(data);
                else deliver(data);
            }
        }
    });
    function tick(count = 1) {
        for (let i = 0; i < count; i++) {
            now += 16;
            const pending = [...frames.values()];
            frames.clear();
            pending.forEach(fn => fn(now));
        }
        return reader.scrollTop;
    }
    function touch(type, y) {
        now += 16;
        const point = { clientX: 20, screenY: y, clientY: y };
        inner.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
            touches: type === 'touchstart' || type === 'touchmove' ? [point] : [],
            changedTouches: [point]
        }));
    }
    function wheel(deltaY) {
        inner.dispatchEvent(Object.assign(new Event('wheel', { cancelable: true }), { deltaY, deltaX: 0, deltaMode: 0 }));
    }
    return { outer, inner, reader, tick, touch, wheel, other, releases, deliver };
}

test('a new gesture on the reader interrupts an earlier preview fling or wheel animation', () => {
    for (const type of ['touchstart', 'pointerdown', 'wheel', 'keydown']) {
        for (const motion of ['touch', 'wheel']) {
            const { outer, reader, tick, touch, wheel } = readerPreview();
            if (motion === 'wheel') wheel(320);
            else {
                touch('touchstart', 500);
                touch('touchmove', 390);
                touch('touchend', 390);
            }
            assert.ok(tick(3) > 910);
            outer.dispatchEvent(new Event(type));
            reader.scrollTop -= 120;
            const reversed = reader.scrollTop;
            assert.equal(tick(120), reversed, motion + ' interrupted by ' + type);
        }
    }
});

test('a queued preview release cannot restart a fling after the reader takes over', () => {
    const { outer, reader, tick, touch, deliver, releases } = readerPreview({ deferEnd: true });
    touch('touchstart', 510);
    touch('touchmove', 398);
    touch('touchend', 398);
    outer.dispatchEvent(new Event('touchstart'));
    reader.scrollTop -= 100;
    deliver(releases[0]);
    assert.equal(tick(120), 812);
});

test('only the current preview gesture can release, once, even when the same frame is touched again', () => {
    const { tick, touch, other, deliver, releases } = readerPreview({ deferEnd: true });
    touch('touchstart', 500);
    touch('touchmove', 400);
    touch('touchend', 400);
    touch('touchstart', 400);
    touch('touchmove', 452);
    touch('touchend', 452);
    deliver(releases[0]);
    assert.equal(tick(3), 848, 'the old end cannot take over the new swipe');
    deliver(releases[1]);
    assert.ok(tick(3) < 848, 'the current swipe keeps its upward inertia');
    const settled = tick(120);
    deliver(releases[1]);
    assert.equal(tick(40), settled, 'duplicate release');

    touch('touchstart', 500);
    touch('touchmove', 400);
    touch('touchend', 400);
    // Two previews can have the same local counter. Only the active window may release.
    const next = { ...releases[2], type: 'rph_scroll_hold' };
    deliver(next, other);
    deliver({ ...next, type: 'rph_scroll', source: 'touch', dy: -40 }, other);
    const reversed = tick();
    deliver(releases[2]);
    assert.equal(tick(3), reversed);
    deliver({ ...releases[2], velocity: -0.5 }, other);
    assert.ok(tick(3) < reversed);
});

test('a preview swipe flings only in its final direction and stops after a pause or cancellation', () => {
    for (const end of ['reverse', 'reverse-at-lift', 'pause', 'cancel']) {
        const { reader, tick, touch } = readerPreview();
        touch('touchstart', 500);
        touch('touchmove', 430);
        touch('touchmove', 390);
        if (end === 'reverse') touch('touchmove', 410);
        if (end === 'pause') tick(10);
        touch(end === 'cancel' ? 'touchcancel' : 'touchend', end.startsWith('reverse') ? 410 : 390);
        const top = reader.scrollTop;
        if (end === 'reverse') assert.ok(tick(4) < top);
        else assert.equal(tick(120), top, end);
    }
});

test('wheel steps accumulate only in the same direction and yield to new input', () => {
    const { inner, tick, touch, wheel } = readerPreview();
    wheel(160);
    tick(2);
    wheel(160);
    assert.equal(tick(60), 1120);
    wheel(320);
    const before = tick(2);
    wheel(-80);
    assert.ok(tick() < before);
    assert.equal(tick(60), before - 80);
    wheel(320);
    const held = tick(2);
    touch('touchstart', 200);
    assert.equal(tick(60), held);
    touch('touchmove', 170);
    touch('touchend', 170);
    const gliding = tick(2);
    wheel(-80);
    assert.equal(tick(60), gliding - 80);
    wheel(320);
    const outside = tick(2);
    Object.assign(inner, { nodeType: 1, scrollHeight: 600, clientHeight: 300, scrollTop: 150 });
    wheel(-80);
    assert.equal(tick(60), outside, 'the wheel now scrolls a panel inside the preview');
});

test('template frame styles do not force vertical clipping at the root', () => {
    const css = frameStyle.replace(/<\/?style>/g, '');
    for (const [, selectors, declarations] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        if (!selectors.split(',').some(selector => /^(html|body|:root)$/.test(selector.trim()))) continue;
        for (const [, value] of declarations.matchAll(/overflow(?:-y)?\s*:\s*([^;!]+)/gi)) {
            assert.doesNotMatch(value.trim().split(/\s+/).at(-1), /^(hidden|clip)$/i);
        }
    }
});

test('没滑到的预览也会报高度：动画帧被浏览器暂停时由计时器量', () => {
    const messages = [], timers = [];
    let height = 900;
    const bounds = () => ({ top: 0, height, bottom: height });
    const panel = { tagName: 'DIV', getBoundingClientRect: bounds };
    const context = {
        document: Object.assign(new EventTarget(), {
            body: { children: [panel], getBoundingClientRect: bounds, get offsetHeight() { return height; } }
        }),
        Date, innerHeight: 520,
        parent: { postMessage(message) { messages.push({ ...message }); } },
        listeners: {},
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        requestAnimationFrame() { /* 屏幕外：永远等不到这一帧 */ },
        setTimeout(fn, ms) { timers.push([ms, fn]); },
        getComputedStyle: () => ({ position: 'static', marginBottom: '0px' }),
        ResizeObserver: class { observe() {} }
    };
    context.listeners = {};
    context.addEventListener = (type, fn) => { (context.listeners[type] ||= []).push(fn); };
    const run = () => { for (const [, fn] of timers.splice(0)) fn(); };
    injectBridge(context);
    run();
    assert.deepEqual(messages, [{ type: 'rph_iframe_resize', frameId: 'opening-1', height: 900 }]);
    // 页面脚本稍后才排完版，没有动画帧也会跟上。
    height = 1480;
    context.listeners.load.forEach(fn => fn());
    run();
    run();
    assert.equal(messages.at(-1).height, 1480);
});
