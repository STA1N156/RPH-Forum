// 广场高级筛选按卡里的内容筛：世界书条数、有没有变量 UI。
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const { startForum } = require('./forum-server.cjs');
const source = name => readFileSync(join(__dirname, '../public', name), 'utf8');

test('按世界书条数和变量 UI 筛，两头可以空着，写错的当没选', async t => {
    const { db, user, read } = await startForum(t);
    const author = user('写手'), reviewer = user('审核员');
    db.prepare('UPDATE users SET is_moderator = 1 WHERE id = ?').run(reviewer);
    const add = db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at, creator_notes, worldbook_entry_count, has_ui_templates, ui_template_count, ui_template_variable_count, uploader_user_id)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, '#日常', ?, ?, ?, ?, ?)`);
    for (const [id, books, ui] of [['空', 0, 0], ['小', 49, 1], ['中', 50, 0], ['大', 999, 1], ['巨', 1000, 0]]) {
        add.run(id, id, 'approved', books, ui, ui, ui * 7, author);
        add.run('待审' + id, '待审' + id, 'pending', books, ui, ui, ui * 7, author);
    }
    db.prepare("INSERT INTO free_zone_cards (card_id, joined_at) VALUES ('待审空', CURRENT_TIMESTAMP)").run();
    const names = async (query, who, path = '/api/cards?view=list&sort=newest&limit=24&') => {
        const { status, body, total } = await read(path + query, who);
        assert.equal(status, 200, query);
        assert.equal(Number(total), body.length, query + '：总数和列表一致');
        return body.map(card => card.name).sort().join('');
    };
    const sorted = text => [...text].sort().join('');
    for (const [query, want] of [['', '空小中大巨'], ['books=-49', '空小'], ['books=50-199', '中'], ['books=50-', '中大巨'], ['books=1000-', '巨'], ['books=-0', '空'], ['books=0-', '空小中大巨'],
        ['ui=1', '小大'], ['ui=0', '空中巨'], ['books=50-&ui=1', '大'], ['books=999-50', '中大'], ['books=abc&ui=2', '空小中大巨'], ['books=1;drop&ui=', '空小中大巨']]) {
        for (let again = 0; again < 2; again++) assert.equal(await names(query), sorted(want), query + '（第二遍走缓存）');
    }
    assert.equal(await names('sort=random&seed=7&books=50-&ui=0'), sorted('中巨'), '推荐顺序下也只在符合的里面排');
    assert.equal((await read('/api/cards?view=list&sort=newest&limit=2&shelf=1&books=50-')).total, '3', '首页那条不数总数的捷径不能用在筛选上');

    const queue = '/api/cards?mine=1&view=list&sort=latest&limit=24&queue=revenue&';
    assert.equal((await read(queue, '审核员')).free, '1');
    const filtered = await read(queue + 'books=1000-', '审核员');
    assert.deepEqual(filtered.body.map(card => card.name), ['待审巨']);
    assert.equal(filtered.free, null, '筛过的数不能当成另一队的总数');
});

function plaza() {
    const ctx = {
        URLSearchParams, URL, AbortController, setTimeout, clearTimeout, innerWidth: 1200, matchMedia: () => ({ matches: false, addEventListener() {} }),
        window: { addEventListener() {} }, document: { documentElement: { dataset: {} }, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] },
        location: { hash: '#explore', search: '', pathname: '/', origin: 'https://test.invalid' }, history: {}, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        CSS: { escape: String }, Vue: { markRaw: value => value, nextTick: () => Promise.resolve(), createApp: () => ({ config: { globalProperties: {} }, component() {}, directive() {}, mount() {} }) },
        sectionsMixin: {}, hubMixin: {}, noticeMixin: {}, SquareDraw: {}, SquareDiscussion: {}, SquareReader: {}, SquareAPI: { rules: { params: new URLSearchParams() }, token: () => 'member' }
    };
    vm.createContext(ctx);
    for (const file of ['square-catalog.js', 'square-remote.js', 'square-reading.js', 'square.js']) vm.runInContext(source(file), ctx);
    return { get: name => vm.runInContext(name, ctx), go(search) { ctx.location.search = search; } };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('筛选直接交给服务端，总数照样准；以前存的「只看带 UI 模板」还认得', () => {
    const { get } = plaza(), mixin = get('remoteMixin'), { content, buildSpec } = mixin, view = filters => ({ ...get('defaultView')(), tab: '探索', filters: get('copyFilters')(filters) });
    const spec = buildSpec(view({ books: '200-999', ui: '0' }), { seed: 1 }), params = new URLSearchParams(spec.params);
    assert.deepEqual([params.get('books'), params.get('ui'), spec.exact], ['200-999', '0', true]);
    assert.notEqual(spec.key, buildSpec(view({ books: '200-999' }), { seed: 1 }).key);
    assert.equal(buildSpec(view({ books: '-', ui: '' }), { seed: 1 }).key, buildSpec(view({}), { seed: 1 }).key, '没填等于不限');
    assert.deepEqual(plain(['1', '0', true, false, undefined, 'x'].map(ui => content.clean({ ui }).ui)), ['1', '0', '1', '', '', '']);
    assert.deepEqual(plain(['0-49', '999-200', '0-', '-', '30-60', '12a-', null].map(books => content.clean({ books }).books)), ['-49', '200-999', '', '', '30-60', '', '']);
    assert.deepEqual(plain(['-49', '-30', '1000-', '50-199'].map(books => content.labels({ books })[0][1])), ['世界书 50 条以下', '世界书 30 条以内', '世界书 1000 条以上', '世界书 50–199 条']);
    const cards = [{ worldbook_entry_count: 60, has_ui_templates: 1 }, { worldbook_entry_count: 60, has_ui_templates: 0 }, { worldbook_entry_count: null }];
    assert.deepEqual(plain(cards.map(content.fits({ books: '50-199', ui: '1' }))), [true, false, false], '收藏、足迹在本机筛，条件一样');
    assert.deepEqual(plain(cards.map(content.fits({ books: '-49', ui: '0' }))), [false, false, true]);
});

test('默认什么都不选：请求里不带这两个条件，所有卡都在；重置以后也回到不选', () => {
    const { get } = plaza(), { buildSpec, content } = get('remoteMixin'), blank = get('blank')();
    assert.deepEqual([blank.books, blank.ui], ['', '']);
    const params = new URLSearchParams(buildSpec({ ...get('defaultView')(), tab: '探索' }, { seed: 1 }).params);
    assert.deepEqual([params.has('books'), params.has('ui')], [false, false]);
    const every = content.fits(blank);
    for (const card of [{}, { worldbook_entry_count: 0, has_ui_templates: 0 }, { worldbook_entry_count: 13000, has_ui_templates: 1 }]) assert.equal(every(card), true);
    assert.deepEqual(plain(content.labels(blank).filter(([, label]) => label)), [], '没选就没有条件标签');
});

test('筛选写进地址，发给别人打开是同一批；清掉以后地址里不留', () => {
    const site = plaza(), [linkedView, viewAddress, defaultView, copyFilters] = ['linkedView', 'viewAddress', 'defaultView', 'copyFilters'].map(site.get), global = { audiences: ['male', 'female', 'general'], ratings: ['ordinary', 'r18'] };
    const address = viewAddress({ ...defaultView(), tab: '探索', filters: copyFilters({ books: '1000-', ui: '1' }) });
    assert.equal(address, '/?books=1000-&ui=1#explore');
    site.go(address.slice(1, address.indexOf('#')));
    const opened = linkedView(global);
    assert.deepEqual([opened.tab, opened.filters.books, opened.filters.ui], ['探索', '1000-', '1']);
    assert.equal(viewAddress({ ...defaultView(), tab: '探索' }), '/#explore', '清掉以后地址里不留');
    site.go('?books=1000-');
    assert.equal(linkedView(global, '').tab, '探索', '只带筛选的地址直接到探索');
});
