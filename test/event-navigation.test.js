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

const shell = readFileSync(join(__dirname, '../public/events/event-shell.js'), 'utf8');

// Model one tab with no referrer, a long joint history and an optional frame Navigation API.
function tab() {
    const values = new Map();
    const sessionStorage = {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key)
    };
    return function visit(path, { type = 'navigate', state = null, previous, activation } = {}) {
        const location = new URL(path, 'https://plaza.test');
        const standalone = location.pathname.startsWith('/events/');
        const handlers = {};
        const addEventListener = (name, handler) => (handlers[name] ??= []).push(handler);
        const emit = (name, e = {}) => (handlers[name] || []).forEach(fn => fn(e));
        const actions = [];
        const history = {
            state, length: 42,
            replaceState(value, _, url) { this.state = value; if (url) location.href = url; },
            back: () => actions.push('back')
        };
        const window = {
            matchMedia: () => ({ matches: true }), addEventListener,
            scrollTo: ({ top }) => actions.push(top)
        };
        if (previous) window.navigation = {
            currentEntry: { index: 1 },
            entries: () => [{ url: previous }, { url: location.href }],
            back() { actions.push('frame-back'); return { finished: Promise.resolve() }; }
        };
        if (activation) window.navigation = { activation };
        function link(href, up = false) {
            const url = new URL(href, location);
            return {
                href: url.href, origin: url.origin, pathname: url.pathname, hash: url.hash, search: url.search,
                closest(selector) { return selector === 'a[href]' || (up && selector === 'a[data-up]') ? this : null; },
                hasAttribute: name => up && name === 'data-up',
                setAttribute() {}, querySelector: () => ({})
            };
        }
        const parent = link('/?v=5#events', true);
        const document = {
            documentElement: { hasAttribute: () => standalone }, readyState: 'complete', referrer: '',
            addEventListener, querySelector: selector => selector === 'a[data-up]' ? parent : null,
            getElementById: id => ({ focus() {}, scrollIntoView: () => actions.push(id) })
        };
        const context = vm.createContext({
            window, document, location, URL, sessionStorage, history, ForumTheme: { followsParent: true },
            performance: { getEntriesByType: () => [{ type }] }
        });
        if (standalone) vm.runInContext(shell, context);
        vm.runInContext(script, context);
        emit('pageshow', { persisted: false });
        function click(href, options = {}) {
            const anchor = href ? link(href) : parent;
            const e = { target: anchor, button: 0, preventDefault() { this.defaultPrevented = true; }, ...options };
            emit('click', e);
            return Boolean(e.defaultPrevented);
        }
        return { click, emit, window, history, actions, parent, location };
    };
}

test('event Back remembers plaza, events and studio through section links and reload', () => {
    for (const [source, label] of [['/?v=5#home', '广场'], ['/?v=5#events', '赛事'], ['/studio.html?open=overview', '工作台']]) {
        const visit = tab();
        const start = visit(source);
        const dest = '/events/typhon.html#entry-title';
        if (label === '工作台') start.window.rememberEventLink(dest);
        else assert.equal(start.click(dest), false);
        start.emit('pagehide');
        const event = visit(dest);
        assert.equal(event.parent.title, '返回' + label);
        assert.equal(event.click('#prize-title', { metaKey: true }), false);
        for (const hash of ['#entry-title', '#schedule-title', '#top']) {
            assert.equal(event.click(hash), true);
            assert.equal(event.location.hash, hash);
        }
        assert.deepEqual(event.actions, ['entry-title', 'schedule-title', 0]);
        assert.equal(event.click(), true);
        assert.equal(event.actions.at(-1), 'back');
        const reloaded = visit(dest, { state: event.history.state, type: 'reload', previous: start.location.href });
        assert.equal(reloaded.parent.title, '返回' + label);
        assert.equal(reloaded.click(), true);
        assert.deepEqual(reloaded.actions, ['frame-back']);
    }
});

test('no-referrer entries return only to the exact history entry that opened the event', () => {
    const visit = tab();
    const start = visit('/?v=5#events');
    start.window.navigation = { currentEntry: { key: 'original' } };
    start.click('/events/pure-love.html');
    start.window.navigation.currentEntry = null;
    start.emit('pagehide');
    const child = visit('/events/pure-love.html', { previous: 'https://plaza.test/' });
    const previous = { url: null, key: 'different' };
    child.window.navigation.entries = () => [previous, {}];
    assert.equal(child.click(), false);
    previous.key = 'original';
    assert.equal(child.click(), true);
    assert.deepEqual(child.actions, ['frame-back']);
});

test('direct or modified opens keep their default parent and never blindly traverse joint history', () => {
    const visit = tab();
    const start = visit('/?v=5#home');
    const dest = '/events/typhon.html';
    start.click(dest, { ctrlKey: true });
    start.emit('pagehide');
    const direct = visit(dest);
    assert.equal(direct.click(), false);
    assert.deepEqual(direct.actions, []);
    const unrelated = visit(dest, { state: { eventParent: { path: '/' } }, previous: 'https://other.test/' });
    assert.equal(unrelated.click(), false);
    assert.deepEqual(unrelated.actions, []);
});

test('legacy Typhon announcement URLs keep the return link across a same-origin redirect only', () => {
    for (const path of ['/events/typhon', '/events/typhon/?track=story#entry-title', 'https://other.test/events/typhon/']) {
        const visit = tab();
        const start = visit('/?v=5#home');
        start.click(path);
        start.emit('pagehide');
        const redirected = visit('/events/typhon.html');
        assert.equal(redirected.click(), path.startsWith('/'));
    }
});

test('history restores keep the original archive parent after a deeper visit', () => {
    const visit = tab();
    const home = visit('/?v=5#home');
    home.click('/events/archive.html');
    home.emit('pagehide');
    const archive = visit('/events/archive.html');
    archive.click('/events/pure-love.html');
    archive.emit('pagehide');
    const detail = visit('/events/pure-love.html');
    assert.equal(detail.parent.title, '返回往届赛事');
    assert.equal(detail.click(), true);
    detail.emit('pagehide');
    archive.emit('pageshow', { persisted: true });
    assert.equal(archive.parent.title, '返回广场');
    assert.equal(archive.click(), true);
});

test('a work knows it came from the results table only for a matching fresh click', () => {
    const dest = '/card/work-123';
    function open({ source = '/events/pure-love.html', path = dest, ...options } = {}) {
        const visit = tab();
        const results = visit(source);
        results.click(dest);
        results.emit('pagehide');
        return visit(path, options).window.eventCardEntry;
    }
    assert.equal(open(), true);
    assert.equal(open({ source: '/events/archive.html' }), undefined);
    assert.equal(open({ path: '/card/another' }), undefined);
    assert.equal(open({ type: 'back_forward' }), undefined);
    assert.equal(open({ type: 'reload' }), undefined);
    assert.equal(open({ activation: { from: { url: 'https://plaza.test/' } } }), undefined);
    assert.equal(tab()(dest).window.eventCardEntry, undefined);
});

test('Pure Love Cup publishes only the top ten searchable results, including the tie at eighth', () => {
    const page = readFileSync(join(__dirname, '../public/events/pure-love.html'), 'utf8');
    const rows = page.match(/<tbody>([\s\S]*?)<\/tbody>/)[1].match(/<tr>[\s\S]*?<\/tr>/g);
    const ranks = rows.map(row => Number(row.match(/class="rank">(?:<span>)?(\d+)/)[1]));
    assert.deepEqual(ranks, [1, 2, 3, 4, 5, 6, 7, 8, 8, 10]);
    assert.match(rows.at(-1), /千万次初见/);
    assert.ok(rows.every(row => row.includes('href="/card/')));
    assert.match(page, /id="result-count"[^>]*>10 部作品/);
    assert.match(page, /33 部参赛作品/);
});
