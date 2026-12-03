const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../public/events/page-motion.js'), 'utf8');

test('event links carry direction through no-referrer documents and history restores', () => {
    const values = new Map();
    const sessionStorage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key)
    };
    function visit(path, type = 'navigate') {
        const events = {};
        const frames = [];
        const location = new URL(path, 'https://plaza.test');
        const window = { matchMedia: () => ({ matches: false }), addEventListener: (name, fn) => { events[name] = fn; } };
        const document = {
            documentElement: { hasAttribute: () => false }, readyState: 'complete', referrer: '',
            querySelector: () => ({ animate: steps => frames.push(steps[0].transform) }),
            addEventListener: window.addEventListener
        };
        vm.runInNewContext(script, {
            window, document, location, URL, sessionStorage,
            performance: { getEntriesByType: () => [{ type }] }
        });
        return { frames, events };
    }
    const plaza = visit('/');
    assert.deepEqual(plaza.frames, []);
    const link = { href: 'https://plaza.test/events/archive.html', hasAttribute: () => false };
    plaza.events.click({ button: 0, target: { closest: () => link } });
    plaza.events.pagehide();
    const archive = visit('/events/archive.html');
    assert.deepEqual(archive.frames, ['translateX(9px)']);
    archive.events.pagehide();
    plaza.events.pageshow({ persisted: true });
    assert.deepEqual(plaza.frames, ['translateX(-9px)']);
    plaza.events.pagehide();
    assert.deepEqual(visit('/events/archive.html', 'reload').frames, []);
    assert.deepEqual(visit('/card/example').frames, []);
});
