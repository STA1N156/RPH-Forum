const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { frameStyle } = require('../public/ui-template-preview');
const { installBridge } = require('../public/preview-frame');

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
        document, requestAnimationFrame() {},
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

test('template frame styles do not force vertical clipping at the root', () => {
    const css = frameStyle.replace(/<\/?style>/g, '');
    for (const [, selectors, declarations] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        if (!selectors.split(',').some(selector => /^(html|body|:root)$/.test(selector.trim()))) continue;
        for (const [, value] of declarations.matchAll(/overflow(?:-y)?\s*:\s*([^;!]+)/gi)) {
            assert.doesNotMatch(value.trim().split(/\s+/).at(-1), /^(hidden|clip)$/i);
        }
    }
});
