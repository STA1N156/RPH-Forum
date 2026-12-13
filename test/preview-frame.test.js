const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { frameStyle } = require('../public/ui-template-preview');

test('a bridge injected into the head observes the later body and reports expansion and collapse', () => {
    const { installBridge } = require('../public/preview-frame');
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
    context.window = context;
    const flush = () => frames.splice(0).forEach(callback => callback());
    let height = 320;
    function bounds() { return { top: 0, height, bottom: height }; }

    // The iframe gets the function source only, without the module's lexical scope.
    vm.runInNewContext(`(${installBridge.toString()})("opening-1")`, context);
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
    for (const value of [320, 1850, 1850, 240, 240]) layout(value);
    context.updateHeight();
    flush();
    assert.deepEqual(messages, [resize(320), resize(1850), resize(240)]);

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

test('template frame styles do not force vertical clipping at the root', () => {
    const css = frameStyle.replace(/<\/?style>/g, '');
    for (const [, selectors, declarations] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        if (!selectors.split(',').some(selector => /^(html|body|:root)$/.test(selector.trim()))) continue;
        for (const [, value] of declarations.matchAll(/overflow(?:-y)?\s*:\s*([^;!]+)/gi)) {
            assert.doesNotMatch(value.trim().split(/\s+/).at(-1), /^(hidden|clip)$/i);
        }
    }
});

test('tall card frames start in reading mode and keep their interaction state through resizes', () => {
    const { syncInteraction } = require('../public/preview-frame');
    let controls;
    const attributes = new Set();
    const host = {
        querySelector: () => controls,
        insertBefore(bar, target) {
            assert.equal(target, frame);
            assert.equal(controls, undefined);
            controls = bar;
        }
    };
    const frame = {
        parentElement: host, offsetHeight: 443,
        closest: () => ({ clientHeight: 730 }),
        hasAttribute: name => attributes.has(name),
        toggleAttribute: (name, value) => value ? attributes.add(name) : attributes.delete(name),
        removeAttribute: name => attributes.delete(name)
    };
    const document = {
        createElement: () => Object.assign(new EventTarget(), {
            append(...nodes) { this.children = nodes; },
            remove() { controls = undefined; }
        })
    };
    const sync = vm.runInNewContext('(' + syncInteraction.toString() + ')', { document });
    sync(frame);
    assert.equal(controls, undefined);
    attributes.add('data-card-interactive');
    sync(frame);
    assert.ok(attributes.has('inert'));
    const toggle = controls.children[1];
    toggle.dispatchEvent(new Event('click'));
    assert.ok(!attributes.has('inert'));
    frame.offsetHeight = 884;
    sync(frame);
    assert.equal(controls.children[1], toggle);
    assert.ok(!attributes.has('inert'));
    toggle.dispatchEvent(new Event('click'));
    assert.ok(attributes.has('inert'));
    frame.offsetHeight = 90;
    sync(frame);
    assert.equal(controls, undefined);
    assert.ok(!attributes.has('inert'));
});
