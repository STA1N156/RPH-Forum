const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({ AbortController, setTimeout, clearTimeout });
for (const file of ['vue.global.js', 'discovery-front.js']) {
    vm.runInContext(readFileSync(join(__dirname, '../public', file), 'utf8'), context, { filename: file });
}
const { Vue } = context;
const { use, nextSearchTags, catalogPageNumbers } = vm.runInContext('DiscoveryFront', context);
const settled = () => new Promise(resolve => setImmediate(resolve));
const card = (id, reason, fields = {}) => ({ id, review_status: 'approved', recommendation_reason: reason, ...fields });
const ids = rows => Array.from(rows, row => row.id);

function fixture(t, ranked = [], options = {}) {
    const requests = [];
    const query = Vue.ref('all');
    const effect = Vue.effectScope();
    t.after(() => effect.stop());
    const front = effect.run(() => use({
        query, scope: Vue.ref('guest'), seed: Vue.ref(0), ...options,
        ranked: Vue.ref(ranked), canRead: row => !row.hidden,
        readPage(filters, options, signal) {
            return new Promise((resolve, reject) => {
                requests.push({ filters, ...options, signal, reject, reply: (items, total = items.length) => resolve({ items, total }) });
            });
        }
    }));
    const take = (sort, filters = query.value) => {
        const index = requests.findIndex(request => request.sort === sort && request.filters === filters);
        assert.notEqual(index, -1, 'expected ' + filters + ' ' + sort + ' request');
        return requests.splice(index, 1)[0];
    };
    return { front, query, take };
}

test('catalog pagination keeps both ends and immediate neighbours on every page', () => {
    for (const compact of [true, false]) {
        for (const total of [0, 1, 2, 6, 7, 8, 9, 10, 77, 207]) {
            for (let current = 1; current <= Math.max(1, total); current++) {
                const pages = Array.from(catalogPageNumbers(total, current, compact));
                const numbers = pages.filter(Number.isInteger);
                assert.deepEqual(numbers, [...new Set(numbers)].sort((a, b) => a - b));
                assert.ok(pages.length <= (compact ? 7 : 9));
                for (const page of [1, current - 1, current, current + 1, total]) {
                    if (page >= 1 && page <= total) assert.ok(numbers.includes(page));
                }
                for (const [index, page] of pages.entries()) {
                    if (page === '...') assert.ok(pages[index + 1] - pages[index - 1] >= 3);
                }
            }
        }
    }
    assert.deepEqual(Array.from(catalogPageNumbers(77, 12, true)), [1, '...', 11, 12, 13, '...', 77]);
    assert.deepEqual(Array.from(catalogPageNumbers(77, 1, true)), [1, 2, 3, 4, 5, '...', 77]);
    assert.deepEqual(Array.from(catalogPageNumbers(77, 77, true)), [1, '...', 73, 74, 75, 76, 77]);
    assert.deepEqual(Array.from(catalogPageNumbers(8, 4, false)), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('search refresh uses unseen tags first and fills only the remaining slots with previous tags', () => {
    const pool = ['a', 'b', 'c', 'd', 'e'];
    const first = nextSearchTags(pool, ['a', 'b'], 2);
    assert.equal(new Set(first).size, 2);
    assert.ok(first.every(tag => ['c', 'd', 'e'].includes(tag)));
    const smallPool = nextSearchTags(pool, ['a', 'b', 'c', 'd'], 4);
    assert.equal(smallPool[0], 'e');
    assert.equal(new Set(smallPool).size, 4);
    assert.deepEqual(pool, ['a', 'b', 'c', 'd', 'e']);
});

test('only the latest tab lifts the entire shelf together, respecting reduced motion', async t => {
    const animations = [];
    const reduced = Object.assign(new EventTarget(), { matches: false });
    const browser = {
        Element: { prototype: { animate() {} } },
        window: { matchMedia: () => reduced },
        document: { querySelector: selector => ({
            animate(frames, timing) {
                const animation = { selector, frames, timing, cancelled: false, cancel() { this.cancelled = true; } };
                animations.push(animation);
                return animation;
            }
        }) }
    };
    Object.assign(context, browser);
    const scope = Vue.effectScope();
    t.after(() => { scope.stop(); for (const key of Object.keys(browser)) delete context[key]; });
    const view = Vue.ref('home');
    const reveal = scope.run(() => vm.runInContext('DiscoveryFront', context).useTabMotion(view));

    view.value = 'newest';
    await Vue.nextTick();
    view.value = 'weekly';
    reveal('newest', 'arrivals'); // The older request finishes as Vue queues the next tab.
    await Vue.nextTick();
    reveal('weekly', 'catalog');
    reveal('weekly', 'catalog');
    await settled();
    assert.equal(animations.length, 1);
    assert.match(animations[0].selector, /data-byline-shelf="catalog"/);
    const [from, to] = animations[0].frames;
    assert.equal(from.transform, 'translateY(4px)');
    assert.match(to.transform, /^(none|translateY\(0(?:px)?\))$/);
    assert.equal(from.opacity ?? 1, 1);
    assert.equal(to.opacity ?? 1, 1);
    assert.equal(animations[0].timing.delay ?? 0, 0);

    reduced.matches = true;
    reduced.dispatchEvent(new Event('change'));
    assert.ok(animations[0].cancelled);
    view.value = 'home';
    await Vue.nextTick();
    reveal('home', 'arrivals');
    await settled();
    assert.equal(animations.length, 1);
});

test('catalog setup works without MediaQueryList event listeners', async t => {
    const scope = Vue.effectScope();
    context.window = { matchMedia: () => ({ matches: true }) };
    t.after(() => { scope.stop(); delete context.window; });
    const view = Vue.ref('home');
    const reveal = scope.run(() => vm.runInContext('DiscoveryFront', context).useTabMotion(view));
    view.value = 'weekly';
    reveal('weekly');
    await settled();
});

test('a late new-release response from a previous genre cannot replace the current shelf', async t => {
    const { front, query, take } = fixture(t);
    const oldArrivals = take('newest');
    query.value = '西幻';
    await settled();
    assert.ok(oldArrivals.signal.aborted);
    take('newest').reply([card('new')]);
    await settled();
    oldArrivals.reply([card('outdated')]);
    await settled();
    assert.deepEqual(ids(front.arrivals), ['new']);
});

test('arrival retry repeats the failed group, wraps a shortened catalog, and preserves ranked receipts', async t => {
    const ranked = [card(1, '新卡', { recommendation_receipt: 'from-ranked' }), card(2, '老卡轮换'), card(3, '自由探索')];
    const { front, take } = fixture(t, ranked);
    const firstApproval = '2026-12-01T03:15:00Z';
    take('newest').reply([card(1, null, { first_approved_at: firstApproval }), card(4, null, { hidden: true }), card(5, null, { review_status: 'pending' })], 13);
    await settled();
    assert.deepEqual(ids(front.arrivals), [1]);
    assert.equal(front.arrivals[0].recommendation_receipt, 'from-ranked');
    assert.equal(front.arrivals[0].first_approved_at, firstApproval);
    assert.ok(front.hasMore);

    front.turnArrivals(1);
    await settled();
    assert.equal(front.arrivalState, 'loading');
    assert.equal(front.arrivalPage, 0);
    assert.deepEqual(ids(front.arrivals), [1]);
    const failed = take('newest');
    assert.equal(failed.offset, 6);
    failed.reject(new Error('temporary outage'));
    await settled();
    assert.equal(front.arrivalState, 'error');
    assert.deepEqual(ids(front.arrivals), [1]);
    front.retryArrivals();
    await settled();
    const retry = take('newest');
    assert.equal(retry.offset, 6);
    retry.reply([card(7)], 7);
    await settled();
    assert.equal(front.arrivalPage, 1);
    assert.equal(front.arrivalDirection, 1);
    assert.equal(front.arrivalState, 'ready');
    assert.equal(front.hasMore, false);
    assert.deepEqual(ids(front.arrivals), [7]);

    front.retryArrivals();
    await settled();
    take('newest').reply([], 2);
    await settled();
    const first = take('newest');
    assert.equal(first.offset, 0);
    first.reply([card(8), card(9)], 2);
    await settled();
    assert.equal(front.arrivalPage, 0);
    assert.equal(front.arrivalDirection, -1);
    assert.deepEqual(ids(front.arrivals), [8, 9]);
});

test('arrival turns keep the current jackets until the leading new cover decodes, errors or is superseded', async t => {
    const images = [];
    context.Image = class {
        constructor() { images.push(this); }
        decode() { return new Promise(resolve => { this.finishDecode = resolve; }); }
    };
    t.after(() => { delete context.Image; });
    const { front, query, take } = fixture(t, [], {
        arrivalImage: row => row.locked ? null : { src: row.id + '-240', srcset: row.id + '-480 2x' }
    });
    const first = [card(1), card(2)];
    const next = [card(6, null, { hidden: true }), card(7, null, { locked: true }), card(8), card(9)];
    take('newest').reply(first, 12);
    await settled();
    assert.equal(images.length, 0);

    front.turnArrivals(1);
    await settled();
    take('newest').reply(next, 12);
    await settled();
    assert.deepEqual(ids(front.arrivals), [1, 2]);
    assert.equal(images[0].src, '8-240');
    assert.equal(images[0].srcset, '8-480 2x');
    images[0].onload();
    await settled();
    assert.equal(front.arrivalState, 'loading');
    images[0].finishDecode();
    await settled();
    assert.deepEqual(ids(front.arrivals), [7, 8, 9]);

    front.turnArrivals(-1);
    await settled();
    take('newest').reply(first, 12);
    await settled();
    assert.equal(images[1].src, '2-240');
    images[1].onerror();
    await settled();
    assert.deepEqual(ids(front.arrivals), [1, 2]);

    front.turnArrivals(1);
    await settled();
    take('newest').reply(next, 12);
    await settled();
    images[2].onload();
    query.value = 'next genre';
    await settled();
    take('newest').reply([card(42)], 1);
    images[2].finishDecode();
    await settled();
    assert.deepEqual(ids(front.arrivals), [42]);
});

test('a narrow arrival shelf requests visible covers first, warms a neighbor, and looks ahead on scroll', async t => {
    context.ResizeObserver = class { observe() {} disconnect() {} };
    t.after(() => { delete context.ResizeObserver; });
    const rail = Vue.shallowRef(null);
    const rows = Array.from({ length: 12 }, (_, i) => card(i + 1));
    const front = Vue.reactive({ arrivals: rows, arrivalPage: 0, arrivalDirection: 0, hasMore: true });
    const scope = Vue.effectScope();
    t.after(() => scope.stop());
    const shelf = scope.run(() => vm.runInContext('DiscoveryFront', context).useArrivalShelf(rail, front));
    const listeners = new Map();
    const images = rows.map(row => ({ complete: false, hasAttribute: () => shelf.covers.has(row.id) }));
    rail.value = {
        children: images.map((image, i) => ({
            offsetLeft: i * 145, offsetWidth: 135, querySelector: () => image
        })),
        clientWidth: 390, scrollWidth: 145 * rows.length - 10, scrollLeft: 0, dataset: {}, onscrollend: null,
        addEventListener: (name, fn) => listeners.set(name, fn),
        removeEventListener: name => listeners.delete(name)
    };
    await settled();
    assert.deepEqual([...shelf.covers.keys()], [1, 2, 3]);
    assert.equal(shelf.covers.get(1).compact, false);
    images[0].complete = true;
    listeners.get('load')();
    assert.deepEqual([...shelf.covers.keys()], [1, 2, 3, 4]);
    assert.equal(shelf.covers.get(4).compact, true);
    assert.equal(shelf.covers.get(4).ahead, true);
    rail.value.scrollLeft = 125;
    listeners.get('scroll')();
    assert.deepEqual([...shelf.covers.keys()], [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(shelf.covers.get(4).ahead, false);
    assert.equal(shelf.covers.get(4).compact, true);
    assert.equal(rail.value.dataset.shelfGliding, 'true');
    listeners.get('scrollend')();
    assert.equal(rail.value.dataset.shelfGliding, undefined);
    rail.value.scrollLeft = rail.value.scrollWidth - rail.value.clientWidth;
    listeners.get('scroll')();
    assert.equal(shelf.covers.get(12).ahead, false);
    assert.equal(shelf.covers.has(8), false);
    rail.value = null;
    await settled();
    assert.equal(shelf.covers.size, 0);
    assert.equal(listeners.size, 0);
});

test('replacing the native scroller on a batch turn opens the adjacent edge and releases the old rail', async t => {
    context.ResizeObserver = class { observe() {} disconnect() {} };
    t.after(() => { delete context.ResizeObserver; });
    const rail = Vue.shallowRef(null);
    const front = Vue.reactive({ arrivals: [card(1), card(2)], arrivalPage: 0, arrivalDirection: 0, hasMore: true });
    const scope = Vue.effectScope();
    t.after(() => scope.stop());
    const nav = scope.run(() => vm.runInContext('DiscoveryFront', context).useArrivalShelf(rail, front));

    function newRail() {
        const listeners = new Map();
        let left = 0;
        return {
            children: [0, 180].map(offsetLeft => ({ offsetLeft, offsetWidth: 170, querySelector: () => null })),
            clientWidth: 260, scrollWidth: 350, dataset: {}, listeners,
            get scrollLeft() { return left; },
            set scrollLeft(value) { left = Math.min(90, Math.max(0, value)); },
            addEventListener: (name, fn) => listeners.set(name, fn),
            removeEventListener: name => listeners.delete(name)
        };
    }
    const first = newRail();
    rail.value = first;
    await settled();
    first.scrollLeft = 90;
    first.listeners.get('scroll')();
    front.arrivalPage = front.arrivalDirection = 1;
    front.arrivals = [card(3), card(4)];
    rail.value = newRail();
    await settled();
    assert.equal(first.listeners.size, 0);
    assert.equal(first.dataset.shelfGliding, undefined);
    assert.equal(rail.value.scrollLeft, 0);
    assert.deepEqual([...nav.covers.keys()], [3, 4]);

    front.arrivalPage = 0;
    front.arrivalDirection = -1;
    front.arrivals = [card(1), card(2)];
    rail.value = newRail();
    await settled();
    assert.equal(rail.value.scrollLeft, 90);
    assert.deepEqual([...nav.covers.keys()], [1, 2]);
});

test('a public arrival never inherits restricted metadata from an earlier ranking response', async t => {
    const { front, take } = fixture(t, [card(1, '新卡', { hidden: true })]);
    take('newest').reply([card(1, null, { name: '公开作品' })]);
    await settled();
    assert.equal(front.arrivals[0].name, '公开作品');
    assert.ok(!front.arrivals[0].hidden);
});

test('the updates shelf takes one ordered release page and skips the current arrivals', async t => {
    const { front, take } = fixture(t);
    const newcomers = Array.from({ length: 6 }, (_, i) => card(i));
    const others = Array.from({ length: 8 }, (_, i) => card(i + 6));
    take('newest').reply(newcomers, 14);
    const releases = take('releases');
    assert.equal(releases.limit, 14);
    assert.equal(releases.excerpt, 'expanded');
    assert.equal(releases.offset, 0);
    releases.reply([...newcomers, ...others], 150);
    await settled();
    assert.equal(front.updateState, 'ready');
    assert.deepEqual(ids(front.updates), ids(others));
    front.turnArrivals(1);
    await settled();
    take('newest').reply(others.slice(0, 6), 14);
    await settled();
    assert.deepEqual(ids(front.updates), ids([...newcomers, ...others.slice(6)]));
});

test('resizing the arrival shelf switches between six and twelve works and discards obsolete responses', async t => {
    const compactArrivals = Vue.ref(false);
    const { front, take } = fixture(t, [], { compactArrivals });
    const works = Array.from({ length: 30 }, (_, index) => card(index + 1));
    const serveArrivals = (limit, offset) => {
        const request = take('newest');
        assert.deepEqual([request.limit, request.offset], [limit, offset]);
        request.reply(works.slice(offset, offset + limit), works.length);
    };

    assert.equal(front.arrivalPageSize, 6);
    serveArrivals(6, 0);
    const oldUpdates = take('releases');
    assert.equal(oldUpdates.limit, 14);
    await settled();
    front.turnArrivals(1);
    await settled();
    const oldTurn = take('newest');
    assert.equal(oldTurn.offset, 6);

    compactArrivals.value = true;
    await settled();
    assert.ok(oldTurn.signal.aborted && oldUpdates.signal.aborted);
    assert.equal(front.arrivalPageSize, 12);
    serveArrivals(12, 0);
    const mobileUpdates = take('releases');
    assert.deepEqual([mobileUpdates.limit, mobileUpdates.offset], [20, 0]);
    mobileUpdates.reply(works.slice(0, 20), works.length);
    await settled();
    oldTurn.reply([card('old-arrival')], 1);
    oldUpdates.reply([card('old-update')], 1);
    await settled();
    assert.deepEqual(ids(front.arrivals), ids(works.slice(0, 12)));
    assert.deepEqual(ids(front.updates), ids(works.slice(12, 20)));
    front.turnArrivals(1);
    await settled();
    serveArrivals(12, 12);
    await settled();
    assert.equal(front.arrivalPage, 1);

    compactArrivals.value = false;
    await settled();
    assert.equal(front.arrivalPageSize, 6);
    assert.equal(front.arrivalPage, 0);
    serveArrivals(6, 0);
    await settled();
    front.turnArrivals(1);
    await settled();
    serveArrivals(6, 6);
    await settled();
    assert.deepEqual(ids(front.arrivals), ids(works.slice(6, 12)));
});

test('updates retry independently and an old account response cannot restore restricted cards', async t => {
    const scope = Vue.ref('member');
    const { front, take } = fixture(t, [], { scope });
    const member = take('releases');
    take('newest').reply([card('new')]);
    await settled();
    scope.value = 'guest';
    await settled();
    assert.ok(member.signal.aborted);
    take('newest').reply([card('public')]);
    take('releases').reject(new Error('offline'));
    await settled();
    assert.equal(front.updateState, 'error');
    assert.deepEqual(ids(front.arrivals), ['public']);
    front.retryUpdates();
    await settled();
    take('releases').reply([card('visible'), card('pending', null, { review_status: 'pending' }), card('private', null, { hidden: true })]);
    member.reply([card('obsolete')]);
    await settled();
    assert.deepEqual(ids(front.updates), ['visible']);
    front.updates[0].hidden = true;
    assert.equal(front.updates.length, 0);
});

test('timeline headings group new cards and file releases by their respective local calendar days', () => {
    const { timelineHeadings } = vm.runInContext('DiscoveryFront', context);
    const format = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'Asia/Shanghai' });
    const cards = [
        { id: 'a', created_at: '2026-10-31 10:30:00', first_approved_at: '2026-11-07 16:10:00', reviewed_at: '2026-11-20T18:20:00Z', latest_rank_at: '2026-11-20T18:10:00Z' },
        { id: 'b', created_at: '2026-11-07T16:00:00Z', latest_rank_at: '2026-11-20 15:10:00' },
        { id: 'c', created_at: '2026-11-07T15:00:00Z', first_approved_at: null, latest_rank_at: '2026-11-20T09:10:00Z' },
        { id: 'missing', created_at: 'invalid', latest_rank_at: null }
    ];
    const dates = sort => Array.from(timelineHeadings(cards, sort, format), ([id, heading]) => [id, heading.label]);
    assert.deepEqual(dates('newest'), [['a', '2026/11/8'], ['c', '2026/11/7']]);
    assert.deepEqual(dates('updated'), [['a', '2026/11/21'], ['b', '2026/11/20']]);
    assert.deepEqual(dates('random'), []);
    assert.equal(timelineHeadings(cards, 'newest', format).get('a').dateTime, '2026-11-07T16:10:00.000Z');
});

test('reversing an in-flight shelf turn aborts it and clears the old group on a scope change', async t => {
    const { front, query, take } = fixture(t);
    take('newest').reply([card(1)], 20);
    await settled();
    front.turnArrivals(1); await settled();
    take('newest').reply([card(7)], 20);
    await settled();
    front.turnArrivals(1); await settled();
    const next = take('newest');
    front.turnArrivals(-1); await settled();
    assert.ok(next.signal.aborted);
    assert.equal(front.arrivalPage, 1);
    assert.deepEqual(ids(front.arrivals), [7]);
    take('newest').reply([card(1)], 20);
    next.reply([card(13)], 20);
    await settled();
    assert.deepEqual(ids(front.arrivals), [1]);
    assert.equal(front.arrivalDirection, -1);

    query.value = '西幻'; await settled();
    assert.deepEqual(ids(front.arrivals), []);
    assert.equal(front.arrivalDirection, 0);
});

test('a front without genuine interest matches leaves the interest shelf empty', async t => {
    const rows = [card(1, '自由探索'), card(2, '近期热门')];
    const { front, take } = fixture(t, rows);
    take('newest').reply([]);
    await settled();
    assert.deepEqual(ids(front.interests), []);
});

test('interest picks retain receipts and give distinct authors a turn on all screen sizes', async t => {
    const match = (id, author, fields) => card(id, '兴趣推荐', { uploader_user_id: author, ...fields });
    const rows = [
        match(1, 'p', { is_featured: 1 }), match(2, 'n'), match(3, 'x', { hidden: true }),
        match(4, 'r', { review_status: 'pending' }),
        match(5, 'a', { recommendation_receipt: 'ranked-receipt' }), match(6, 'a'),
        match(7, 'b'), match(8, 'c'), match(9, 'd'), card(10, '自由探索')
    ];
    const { front, query, take } = fixture(t, rows);
    take('newest').reply([card(2)]);
    await settled();
    assert.deepEqual(ids(front.arrivals), [2]);
    assert.deepEqual(ids(front.interests), [1, 5, 7, 8]);
    assert.equal(Vue.toRaw(front.interests[1]), rows[4]);
    assert.equal(front.interests[1].recommendation_receipt, 'ranked-receipt');
    query.value = '';
    assert.deepEqual(ids(front.interests), []);
});

test('a small interest pool can include further works by the same author without duplicating a work', async t => {
    const first = card(1, '兴趣推荐', { uploader_user_id: 13 });
    const rows = [first, first, card(2, '兴趣推荐', { uploader_user_id: 13 }), card(3, '兴趣推荐')];
    const { front, take } = fixture(t, rows);
    take('newest').reply([]);
    await settled();
    assert.deepEqual(ids(front.interests), [1, 3, 2]);
});


test('a random batch draws across all available windows without duplicates, restricted cards or upper shelves', async t => {
    const ranked = [card(0, '兴趣推荐'), card(1, '兴趣推荐')];
    const pool = Array.from({ length: 29 }, (_, id) => card(id, null, { hidden: id === 3, review_status: id === 4 ? 'pending' : 'approved' }));
    const { front, take } = fixture(t, ranked, { total: Vue.ref(pool.length) });
    take('newest').reply([card(2)]);
    await settled();
    const reads = [];
    const serveBatch = async () => {
        while (front.randomState === 'loading') {
            const request = take('random');
            reads.push(request.offset);
            request.reply(pool.slice(request.offset, request.offset + request.limit), pool.length);
            await settled();
        }
    };
    await serveBatch();
    const first = ids(front.randomCards);
    assert.equal(front.randomBatch, 0);
    assert.equal(first.length, 12);
    assert.ok(front.canShuffle);
    front.shuffleRandom();
    await settled();
    await serveBatch();
    const second = ids(front.randomCards);
    assert.equal(front.randomBatch, 1);
    assert.equal(second.length, 12);
    assert.deepEqual([...new Set(first.concat(second))].sort((a,b)=>a-b), pool.slice(5).map(row=>row.id));
    assert.deepEqual(reads.slice().sort((a,b)=>a-b), [0,12,24]);
    assert.deepEqual(ids(front.arrivals), [2]);
    front.shuffleRandom();
    await settled();
    await serveBatch();
    assert.deepEqual(ids(front.randomCards).slice().sort((a,b)=>a-b), first.slice().sort((a,b)=>a-b));
});

test('failed random loads retain the previous batch, and a scope change cancels a pending retry', async t => {
    const pool = Array.from({ length: 36 }, (_, id) => card(id));
    const { front, query, take } = fixture(t, [card('anchor')], { total: Vue.ref(pool.length) });
    take('newest').reply([]);
    const initial = take('random');
    initial.reply(pool.slice(initial.offset, initial.offset + initial.limit), pool.length);
    await settled();
    const prior = ids(front.randomCards);
    front.shuffleRandom(); await settled();
    const failed = take('random');
    failed.reject(new Error('temporary'));
    await settled();
    assert.equal(front.randomState, 'error');
    assert.equal(front.randomBatch, 0);
    assert.deepEqual(ids(front.randomCards), prior);
    front.retryRandom(); await settled();
    const retry = take('random');
    assert.equal(retry.offset, failed.offset);
    query.value = '西幻'; await settled();
    assert.ok(retry.signal.aborted);
    retry.reply(pool, pool.length);
    const latest = take('random');
    latest.reply([card('new-scope')], 1);
    await settled();
    // An outdated total is reconciled with the filtered response.
    while (front.randomState === 'loading') { take('random').reply([], 1); await settled(); }
    assert.deepEqual(ids(front.randomCards), ['new-scope']);
    assert.equal(front.canShuffle, false);
});


test('the first draw reuses the new-release count and can fill a tiny genre from upper shelves', async t => {
    const { front, take } = fixture(t);
    take('newest').reply([card(1)], 2);
    await settled();
    const draw = take('random');
    assert.equal(draw.limit, 12);
    assert.equal(draw.offset, 0);
    draw.reply([card(1), card(2)], 2);
    await settled();
    assert.deepEqual(ids(front.randomCards), [2, 1]);
    assert.equal(front.canShuffle, false);
    front.shuffleRandom();
    await settled();
    assert.deepEqual(ids(front.randomCards), [2, 1]);
});

test('short genre cycles fill twelve slots with distinct visible works, preferring other works first', async t => {
    for (const size of [17, 27]) {
        const pool = Array.from({ length: size }, (_, id) => card(id));
        const { front, take } = fixture(t, [card('anchor')], { total: Vue.ref(size) });
        take('newest').reply([]);
        let previous = [];
        for (let round = 0; round < 4; round++) {
            if (round) front.shuffleRandom();
            await settled();
            while (front.randomState === 'loading') {
                const req = take('random');
                req.reply(pool.slice(req.offset, req.offset + req.limit), size);
                await settled();
            }
            const current = ids(front.randomCards);
            assert.equal(new Set(current).size, 12);
            assert.equal(current.length, 12);
            if (round) assert.equal(current.filter(id => previous.includes(id)).length, Math.max(0, 24 - size));
            previous = current;
        }
    }
});

test('a published random batch survives shelf navigation and still reacts to visibility changes', async t => {
    const { front, take } = fixture(t);
    take('newest').reply([card('first-arrival')], 14);
    await settled();
    const pool = Array.from({ length: 12 }, (_, id) => card(id));
    while (front.randomState === 'loading') {
        const req = take('random');
        req.reply(pool.slice(req.offset, req.offset + req.limit), pool.length);
        await settled();
    }
    const previous = ids(front.randomCards);
    assert.equal(previous.length, 12);
    front.turnArrivals(1);
    await settled();
    take('newest').reply([card(1)], 14);
    await settled();
    assert.deepEqual(ids(front.randomCards), previous);
    const restricted = front.randomCards[0];
    restricted.hidden = true;
    assert.ok(!ids(front.randomCards).includes(restricted.id));
});

test('legacy visible bylines share public names and discard queued work after unmount', async () => {
    const { createAuthorNames } = vm.runInContext('DiscoveryFront', context);
    const calls = [];
    const resolveName = createAuthorNames(id => new Promise(resolve => calls.push({ id, resolve })));
    const names = [];
    resolveName(1, name => names.push(name));
    resolveName(1, name => names.push(name));
    for (const id of [2, 3]) resolveName(id, () => {});
    const cancelHidden = resolveName(4, () => assert.fail('hidden byline updated'));
    resolveName(5, () => {});
    cancelHidden();
    await settled();
    assert.deepEqual(calls.map(call => call.id), [1, 2, 3]);
    calls[0].resolve('同一位作者');
    await settled();
    assert.deepEqual(calls.map(call => call.id), [1, 2, 3, 5]);
    resolveName(1, name => names.push(name));
    assert.deepEqual(names, Array(3).fill('同一位作者'));
});
