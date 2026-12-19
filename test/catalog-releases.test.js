const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const Database = require('better-sqlite3');

async function startForum(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-releases-'));
    const host = '127.0.0.1';
    const listener = net.createServer().listen(0, host);
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    const env = { DATA_DIR: dir, HOST: host, PORT: String(port), NODE_PATH: process.env.NODE_PATH || '', ADMIN_PASSWORD: 'fixture-only' };
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env,
        stdio: ['ignore', 'ignore', 'pipe']
    });
    const exited = once(child, 'exit');
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    let db;
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const base = 'http://' + host + ':' + port;
    const deadline = Date.now() + 10000;
    while (!(await fetch(base + '/health').then(r => r.ok, () => false))) {
        if (child.exitCode !== null || Date.now() > deadline) throw new Error('Forum did not start: ' + errors);
        await delay(50);
    }
    db = new Database(path.join(dir, 'forum.db'));
    return { db, base, password: env.ADMIN_PASSWORD };
}

test('the public release timeline paginates file replacements in timestamp order', async t => {
    const { db, base } = await startForum(t);
    const insert = db.prepare(`INSERT INTO character_cards
        (id, name, created_at, latest_rank_at, updated_at, review_status, reviewed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const early = '2026-11-02T09:00:00Z', later = '2026-11-02 20:00:00';
    const release = '2026-11-04T10:00:00Z', note = '2026-11-11T15:00:00Z';
    function work(id, created, replaced, edited, status = 'approved') {
        insert.run(id, id, created, replaced, edited, status, status === 'approved' ? edited : null);
    }
    work('edition-a', later, release, release);
    work('edition-z', early, '2026-11-04 10:00:00', release);
    work('edition-older', early, '2026-11-04T08:00:00Z', note);
    work('private', early, release, note, 'pending');
    work('adult', early, release, note);
    db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES ('adult','R18','r18')").run();
    for (let i = 0; i < 80; i++) work('note-' + i, early, early, note);

    async function page(params) {
        const response = await fetch(base + '/api/cards?' + new URLSearchParams({ zone: 'reviewed', ...params }));
        assert.equal(response.status, 200);
        return { ids: (await response.json()).map(row => row.id), count: Number(response.headers.get('X-Total-Count')) };
    }
    assert.deepEqual(await page({ sort: 'releases', limit: 2 }), { ids: ['edition-z', 'edition-a'], count: 3 });
    assert.deepEqual(await page({ sort: 'releases', limit: 2, offset: 2 }), { ids: ['edition-older'], count: 3 });
    assert.deepEqual(await page({ sort: 'releases', q: 'older' }), { ids: ['edition-older'], count: 1 });
    assert.deepEqual((await page({ sort: 'newest', q: 'edition' })).ids, ['edition-a', 'edition-z', 'edition-older']);
    assert.equal((await page({ sort: 'updated', q: 'note-' })).count, 80);
});

test('public new arrivals are paged by first approval, including late debuts and reviewed revisions', async t => {
    const { db, base, password } = await startForum(t);
    const insert = db.prepare('INSERT INTO character_cards(id,name,created_at,review_status,reviewed_at) VALUES (?,?,?,?,?)');
    insert.run('late-debut', 'Late debut', '2020-01-01', 'pending', null);
    insert.run('returning', 'Returning', '2020-05-01', 'pending', null);
    insert.run('legacy', 'Legacy', '2020-06-01', 'approved', '2020-06-02');
    db.prepare("INSERT INTO recommendation_publications(card_id,first_at) VALUES ('returning',unixepoch('2020-05-02'))").run();

    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    const headers = { 'Content-Type': 'application/json', origin: base, cookie: login.headers.get('set-cookie').split(';')[0] };
    for (const id of ['late-debut', 'returning']) {
        const approval = await fetch(base + '/api/admin/cards/' + id + '/review', {
            method: 'PUT', headers, body: JSON.stringify({ status: 'approved' })
        });
        assert.equal(approval.status, 200, await approval.text());
    }

    async function page(offset) {
        const response = await fetch(base + '/api/cards?zone=reviewed&sort=newest&limit=2&offset=' + offset);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('X-Total-Count'), '3');
        return response.json();
    }
    const first = await page(0), second = await page(2);
    assert.deepEqual(first.map(card => card.id), ['late-debut', 'legacy']);
    assert.deepEqual(second.map(card => card.id), ['returning']);
    assert.equal(Date.parse(first[0].first_approved_at), Math.floor(Date.parse(first[0].reviewed_at) / 1000) * 1000);
    assert.equal(Date.parse(first[1].first_approved_at || first[1].created_at), Date.parse('2020-06-01'));
    assert.equal(Date.parse(second[0].first_approved_at), Date.parse('2020-05-02'));
});

test('work search ranks titles and tags before full description matches across shelves and pages', async t => {
    const { db, base, password } = await startForum(t);
    const insert = db.prepare(`INSERT INTO character_cards
        (id, name, review_status, description, creator_notes, created_at, reviewed_at, latest_rank_at, updated_at)
        VALUES (?, ?, ?, ?, ?, '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-03')`);
    const addTag = db.prepare('INSERT INTO character_card_tags(card_id, tag, tag_key) VALUES (?, ?, ?)');
    function add(id, name, tags = [], status = 'approved', description = '') {
        insert.run(id, name, status, description, tags.map(tag => '#' + tag).join(' '));
        for (const tag of tags) addTag.run(id, tag, tag.toLowerCase());
    }
    add('title', 'RPG');
    add('tag', '梦境', ['RPG', 'RPG游戏'], 'approved', '一场 RPG 冒险');
    add('prefix', 'RPG冒险');
    add('contains', '我的rpg');
    add('partial-tag', '另一张', ['JRPG', 'ARPG']);
    add('prose-only', '日记', [], 'approved', 'rpg 只在简介。' + '月升。'.repeat(100) + '娜娜米');
    add('notes-only', '另一部作品');
    db.prepare("UPDATE character_cards SET creator_notes = '作者的话。娜娜米。' WHERE id = 'notes-only'").run();
    add('pending', '待审日记', [], 'pending', 'rpg 只在简介');
    add('rated', '限定日记', ['R18'], 'approved', 'rpg 只在简介');
    add('literal', '100%_完成');

    async function page(params, headers) {
        const response = await fetch(base + '/api/cards?' + new URLSearchParams({
            zone: 'reviewed', sort: 'latest', q: 'rPg', view: 'list', ...params
        }), { headers });
        assert.equal(response.status, 200);
        return { ids: (await response.json()).map(row => row.id), count: Number(response.headers.get('X-Total-Count')) };
    }
    assert.ok((await page({})).ids.includes('prose-only'));
    const scoped = { search_scope: 'work' };
    const expected = ['title', 'tag', 'prefix', 'contains', 'partial-tag', 'prose-only'];
    for (const sort of ['latest', 'random', 'newest', 'releases', 'hot']) {
        assert.deepEqual(await page({ ...scoped, sort }), { ids: expected, count: expected.length });
    }
    assert.deepEqual(await page({ ...scoped, limit: 2, offset: 4 }), { ids: expected.slice(4), count: expected.length });
    assert.deepEqual((await page({ ...scoped, blocked: '["RPG"]' })).ids, expected.filter(id => id !== 'tag'));
    assert.deepEqual((await page({ ...scoped, q: '#rpg' })).ids, ['tag', 'partial-tag']);
    assert.deepEqual((await page({ ...scoped, q: '%_' })).ids, ['literal']);
    assert.deepEqual((await page({ ...scoped, q: '娜娜米' })).ids.sort(), ['notes-only', 'prose-only']);

    const author = db.prepare("INSERT INTO users(username,password_hash) SELECT 'writer', password_hash FROM admin_users LIMIT 1").run();
    db.prepare("UPDATE character_cards SET uploader_user_id = ? WHERE id IN ('pending', 'literal')").run(author.lastInsertRowid);
    assert.deepEqual((await page({ ...scoped, q: 'writer' })).ids, []);
    const login = await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'writer', password }) });
    assert.equal(login.status, 200);
    const headers = { authorization: 'Bearer ' + (await login.json()).token };
    assert.deepEqual((await page({ ...scoped, q: '待审', mine: '1' }, headers)).ids, ['pending']);
    assert.deepEqual(await page({ ...scoped, sort: 'random', exclude_r18: '1' }, headers), { ids: expected, count: expected.length });
});

test('author search prioritizes exact and prefix names and only exposes eligible profiles', async t => {
    const { db, base, password } = await startForum(t);
    const addUser = db.prepare('INSERT INTO users(username,password_hash) SELECT ?,password_hash FROM admin_users LIMIT 1');
    const addCard = db.prepare('INSERT INTO character_cards(id,name,uploader_user_id,review_status,reviewed_at) VALUES (?,?,?,?,?)');
    for (const [name, status] of [['Luna', 'approved'], ['LunaMoon', 'approved'], ['aLuna', 'unreviewed'],
        ['xLunaPending', 'pending'], ['xLunaAdult', 'approved']]) {
        const id = addUser.run(name).lastInsertRowid;
        addCard.run(name, '共同作品名', id, status, status === 'approved' ? '2026-11-02' : null);
    }
    db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES ('xLunaAdult','R18','r18')").run();
    db.prepare("UPDATE character_cards SET description = '简介独有词', creator_notes = '留言独有词 #标签独有词' WHERE id = 'Luna'").run();
    db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES ('Luna','标签独有词','标签独有词')").run();
    const addTemplate = db.prepare(`INSERT INTO ui_templates(id,title,file_name,content,uploader_user_id,review_status,reviewed_at)
        VALUES (?, '示例', 'sample.html', '', ?, ?, ?)`);
    for (const [name, status] of [['luna', 'approved'], ['LunaDraft', 'pending']]) {
        const id = addUser.run(name).lastInsertRowid;
        addTemplate.run(name, id, status, status === 'approved' ? '2026-11-02' : null);
    }
    async function authors(q, headers, extra = {}) {
        const response = await fetch(base + '/api/authors/search?' + new URLSearchParams({ q, ...extra }), { headers });
        assert.equal(response.status, 200);
        return (await response.json()).map(author => author.username);
    }
    const visible = ['Luna', 'LunaMoon', 'aLuna'];
    assert.deepEqual(await authors('lUnA'), visible);
    assert.deepEqual(await authors('lUnA', undefined, { scope: 'public' }), ['Luna', 'luna', 'LunaMoon', 'aLuna']);
    for (const keyword of ['共同作品名', '简介独有词', '留言独有词', '标签独有词']) {
        assert.deepEqual(await authors(keyword, undefined, { scope: 'public' }), []);
    }
    assert.deepEqual(await authors('%'), []);
    const login = await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'Luna', password }) });
    assert.equal(login.status, 200);
    const headers = { authorization: 'Bearer ' + (await login.json()).token };
    assert.deepEqual(await authors('Luna', headers), [...visible, 'xLunaAdult']);
    assert.deepEqual(await authors('Luna', headers, { exclude_r18: '1' }), visible);
});

async function adminCardEditor(base, password) {
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    return (id, data) => fetch(base + '/api/cards/' + id, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', origin: base, cookie: login.headers.get('set-cookie').split(';')[0] },
        body: JSON.stringify({ data, reupload_replace: true })
    });
}

test('immediate admin replacements advance the timeline independently of recommendation frequency', async t => {
    const { db, base, password } = await startForum(t);
    const now = new Date(Date.now() - 60000).toISOString();
    const previous = { name: 'Harbor', first_mes: 'Old opening' };
    db.prepare(`INSERT INTO character_cards (id, name, data, created_at, latest_rank_at, updated_at, reviewed_at, review_status)
        VALUES ('harbor', ?, ?, ?, ?, ?, ?, 'approved')`).run(previous.name, JSON.stringify(previous), now, now, now, now);
    db.prepare("INSERT INTO recommendation_publications(card_id, first_at) VALUES ('harbor', unixepoch(?))").run(now);
    const replace = await adminCardEditor(base, password);
    assert.equal((await replace('harbor', { ...previous, first_mes: 'New opening' })).status, 200);
    const rank = db.prepare("SELECT latest_rank_at FROM character_cards WHERE id = 'harbor'").pluck();
    const first = rank.get();
    assert.ok(first > now);
    assert.equal((await replace('harbor', { ...previous, first_mes: 'Another opening' })).status, 200);
    assert.ok(rank.get() > first);
    assert.equal(db.prepare("SELECT count(*) FROM recommendation_edits WHERE card_id = 'harbor'").pluck().get(), 1);
});

test('reuploading identical legacy data does not bump it when the editor fills absent listing fields', async t => {
    const { db, base, password } = await startForum(t);
    const published = '2025-01-01 00:00:00';
    const raw = { data: { name: 'Lake', first_mes: 'At the lake.' } };
    db.prepare(`INSERT INTO character_cards(id, name, data, review_status, reviewed_at, created_at, latest_rank_at, updated_at)
        VALUES ('lake', 'Lake', ?, 'approved', ?, ?, ?, ?)`).run(JSON.stringify(raw), published, published, published, published);
    const replace = await adminCardEditor(base, password);
    assert.equal((await replace('lake', raw)).status, 200);
    const rank = db.prepare("SELECT latest_rank_at FROM character_cards WHERE id = 'lake'").pluck();
    assert.equal(rank.get(), published);
    assert.equal((await replace('lake', { data: { ...raw.data, first_mes: 'Across the lake.' } })).status, 200);
    assert.notEqual(rank.get(), published);
});

test('public featured pages are the featured subset of newest, even after reselection and edits', async t => {
    const { db, base, password } = await startForum(t);
    const memberId = db.prepare(`
        INSERT INTO users(username, password_hash) SELECT 'member', password_hash FROM admin_users LIMIT 1
    `).run().lastInsertRowid;
    const add = db.prepare(`INSERT INTO character_cards
        (id, name, created_at, updated_at, is_featured, views_count, review_status, reviewed_at, uploader_user_id)
        VALUES (@id, @id, @created, @created, @featured, @views, @status, @reviewed, @owner)`);
    function work(id, created, { featured = 1, views = 0, status = 'approved' } = {}) {
        add.run({ id, created, featured, views, status, reviewed: status === 'approved' ? created : null, owner: memberId });
    }
    work('old', '2020-01-01', { featured: 0, views: 9000 });
    work('early', '2026-11-12T03:00:00Z');
    work('late-a', '2026-11-12 22:00:00');
    work('late-z', '2026-11-12T22:00:00Z');
    work('other', '2026-11-14', { featured: 0 });
    work('pending', '2026-11-15', { status: 'pending' });
    work('adult', '2026-11-15');
    db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES ('adult','R18','r18')").run();

    async function page(params, headers = {}) {
        const r = await fetch(base + '/api/cards?' + new URLSearchParams({ sort: 'featured', limit: 20, ...params }), { headers });
        assert.equal(r.status, 200);
        return { total: Number(r.headers.get('X-Total-Count')), rows: await r.json() };
    }
    const post = (url, body) => fetch(base + url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const login = await post('/api/auth/login', { password });
    assert.equal(login.status, 200);
    const admin = { origin: base, cookie: login.headers.get('set-cookie').split(';')[0] };
    const user = await post('/api/user/login', { username: 'member', password });
    assert.equal(user.status, 200);
    const member = { authorization: 'Bearer ' + (await user.json()).token };
    db.prepare("UPDATE character_cards SET updated_at = '2026-11-30', latest_rank_at = '2026-11-30' WHERE id = 'old'").run();
    const selected = await fetch(base + '/api/cards/old/feature', { method: 'PUT', headers: admin });
    assert.equal(selected.status, 200);

    const order = ['late-z', 'late-a', 'early', 'old'];
    assert.deepEqual((await page({ sort: 'newest' })).rows.filter(c => c.is_featured).map(c => c.id), order);
    const first = await page({ limit: 2 });
    assert.equal(first.total, 4);
    assert.deepEqual(first.rows.map(c => c.id), order.slice(0, 2));
    assert.deepEqual((await page({ limit: 2, offset: 2 })).rows.map(c => c.id), order.slice(2));
    assert.deepEqual((await page({ blocked_titles: JSON.stringify(['late']) })).rows.map(c => c.id), ['early', 'old']);
    for (const viewer of [member, admin]) {
        assert.deepEqual((await page({}, viewer)).rows.map(c => c.id), ['adult', ...order]);
    }
    assert.ok((await page({ mine: 1 }, member)).rows.some(c => c.id === 'pending'));
});

test('the weekly board ignores the uploader and counts each commenter once', async t => {
    const { db, base } = await startForum(t);
    const hash = db.prepare('SELECT password_hash FROM admin_users LIMIT 1').get().password_hash;
    const user = name => db.prepare('INSERT INTO users(username, password_hash) VALUES (?, ?)').run(name, hash).lastInsertRowid;
    const [owner, other, fan, a, b, c, d] = ['owner', 'other', 'fan', 'a', 'b', 'c', 'd'].map(user);
    const now = new Date().toISOString();
    const add = db.prepare(`INSERT INTO character_cards (id, name, created_at, updated_at, review_status, reviewed_at, uploader_user_id)
        VALUES (?, ?, ?, ?, 'approved', ?, ?)`);
    add.run('self-promoted', 'self-promoted', now, now, now, owner);
    add.run('read-by-others', 'read-by-others', now, now, now, other);
    add.run('one-chatty-fan', 'one-chatty-fan', now, now, now, other);
    const view = db.prepare("INSERT INTO content_view_events (content_type, content_id, user_id, created_at) VALUES ('card', ?, ?, ?)");
    const comment = db.prepare('INSERT INTO character_comments (id, card_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)');
    let n = 0;
    // The uploader views, downloads and comments on their own card many times: none of it counts.
    for (let i = 0; i < 10; i++) { view.run('self-promoted', owner, now); comment.run('c' + n++, 'self-promoted', owner, 'up', now); }
    db.prepare('INSERT INTO card_downloads (card_id, user_id, created_at) VALUES (?, ?, ?)').run('self-promoted', owner, now);
    view.run('self-promoted', fan, now);
    // Four different readers: 4 heat.
    for (const reader of [a, b, c, d]) view.run('read-by-others', reader, now);
    // One reader posts five comments: one commenter (2 heat) plus their view = 3 heat.
    // Counted per comment it would be 11 and lead the board.
    for (let i = 0; i < 5; i++) comment.run('c' + n++, 'one-chatty-fan', fan, 'hi', now);
    view.run('one-chatty-fan', fan, now);

    const response = await fetch(base + '/api/cards?' + new URLSearchParams({ zone: 'reviewed', sort: 'weekly', limit: 10 }));
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).map(row => row.id), ['read-by-others', 'one-chatty-fan', 'self-promoted']);
});

test('six-point favorites rank character cards in each rolling window without increasing displayed or reward heat', async t => {
    const { db, base, password } = await startForum(t);
    const addUser = db.prepare(`INSERT INTO users (username, password_hash, email, email_verified)
        SELECT ?, password_hash, ?, 1 FROM admin_users LIMIT 1`);
    const [owner, reader, another] = ['author', 'reader', 'another'].map((name, i) =>
        addUser.run(name, (123456780 + i) + '@qq.com').lastInsertRowid);
    async function accountHeaders(username) {
        const r = await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password }) });
        assert.equal(r.status, 200);
        return { authorization: 'Bearer ' + (await r.json()).token };
    }
    const authorHeaders = await accountHeaders('author');
    const readerHeaders = await accountHeaders('reader');
    const addCard = db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at, uploader_user_id, views_count, downloads_count)
        VALUES (?, ?, 'approved', CURRENT_TIMESTAMP, ?, ?, ?)`);
    const favorite = db.prepare("INSERT INTO card_favorites (card_id, user_id, created_at) VALUES (?, ?, datetime('now', ?))");
    const ages = [23, 25, 167, 169, 719, 721];
    for (const hours of ages) {
        addCard.run('f' + hours, 'favorite', owner, 0, 0);
        favorite.run('f' + hours, reader, '-' + hours + ' hours');
    }
    addCard.run('self', 'self', owner, 0, 0);
    favorite.run('self', owner, '-1 hour');

    // 5.5 < one eligible favorite (6) < 6.5, in every period of this fixture.
    for (const [id, viewers] of [['lower', [reader]], ['upper', [reader, another]]]) {
        addCard.run(id, id, owner, viewers.length, 1);
        for (const user of viewers) db.prepare(`INSERT INTO content_view_events (content_type, content_id, user_id, created_at)
            VALUES ('card', ?, ?, CURRENT_TIMESTAMP)`).run(id, user);
        db.prepare("INSERT INTO character_comments (id, card_id, user_id, content) VALUES (?, ?, ?, '反馈')").run(id, id, reader);
        db.prepare('INSERT INTO card_downloads (card_id, user_id) VALUES (?, ?)').run(id, reader);
    }
    const windows = { daily: 24, weekly: 168, monthly: 720, hot: Infinity };
    async function checkBoards(removedHours = []) {
        for (const [sort, window] of Object.entries(windows)) {
            const r = await fetch(base + '/api/cards?' + new URLSearchParams({ zone: 'reviewed', sort, view: 'list', limit: 20 }));
            assert.equal(r.status, 200);
            const ids = (await r.json()).map(row => row.id);
            assert.equal(ids.length, ages.length + 3, sort);
            assert.equal(ids[0], 'upper', sort);
            const lower = ids.indexOf('lower');
            assert.ok(lower > 0, sort);
            const rankedFavorites = ages.filter(age => age < window && !removedHours.includes(age)).map(age => 'f' + age);
            assert.deepEqual(ids.slice(1, lower).sort(), rankedFavorites.sort(), sort);
            assert.ok(ids.indexOf('self') > lower, sort + ': uploader favorite');
        }
    }
    const changeFavorite = async (method, hours) => {
        const r = await fetch(base + '/api/user/favorites/f' + hours, { method, headers: readerHeaders });
        assert.equal(r.status, 200);
        return (await r.json()).favorite_count;
    };
    await checkBoards();
    assert.equal(await changeFavorite('DELETE', 23), 0);
    assert.equal(await changeFavorite('DELETE', 721), 0);
    await checkBoards([23, 721]);
    for (const age of [23, 721]) {
        assert.equal(await changeFavorite('PUT', age), 1);
        assert.equal(await changeFavorite('PUT', age), 1);
    }
    await checkBoards();

    const detail = await fetch(base + '/api/cards/f23');
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).heat_score, 0);
    const reward = await fetch(base + '/api/user/newapi/reward', { headers: authorHeaders });
    assert.equal(reward.status, 200);
    assert.equal((await reward.json()).card_heat, 13); // Each card's lifetime heat is rounded (5.5→6, 6.5→7).
});

test('the favorites board paginates by the public favorite count including uploader favorites', async t => {
    const { db, base, password } = await startForum(t);
    const user = db.prepare("INSERT INTO users(username, password_hash, email, email_verified) SELECT ?, password_hash, ?, 1 FROM admin_users LIMIT 1");
    const [owner, a, b] = ['owner', 'a', 'b'].map((name, i) => user.run(name, (123456780 + i) + '@qq.com').lastInsertRowid);
    const insertCard = db.prepare(`INSERT INTO character_cards
        (id, name, uploader_user_id, review_status, reviewed_at, created_at, views_count)
        VALUES (?, ?, ?, 'approved', CURRENT_TIMESTAMP, ?, ?)`);
    const favorite = db.prepare('INSERT INTO card_favorites (card_id, user_id) VALUES (?, ?)');
    function card(id, date, views, fans) {
        insertCard.run(id, id, owner, date, views);
        for (const fan of fans) favorite.run(id, fan);
    }
    card('favorite-leader', '2025-01-01', 0, [owner, a, b]);
    card('heat-leader', '2026-01-01', 900, [a, b]);
    for (const id of ['tie-b', 'tie-a', 'tie-c']) card(id, '2026-02-01', 10, [a]);
    db.prepare("UPDATE character_cards SET created_at = '2025-02-01' WHERE id = 'tie-c'").run();
    card('newest', '2026-03-01', 100, []);
    card('pending-leader', '2026-04-01', 1000, [owner, a, b]);
    db.prepare("UPDATE character_cards SET review_status = 'pending' WHERE id = 'pending-leader'").run();
    db.prepare("INSERT INTO card_discovery(card_id, genre) VALUES ('heat-leader', '西幻')").run();
    async function page(limit, offset, seed = 1) {
        const r = await fetch(base + '/api/cards?' + new URLSearchParams({ sort: 'favorites', zone: 'reviewed', view: 'list', limit, offset, seed }));
        assert.equal(r.status, 200);
        assert.equal(r.headers.get('X-Total-Count'), '6');
        const rows = await r.json();
        assert.ok(rows.every(row => !Object.hasOwn(row, 'recommendation_reason')));
        return rows.map(row => [row.id, row.favorite_count]);
    }
    const all = await page(6, 0);
    assert.deepEqual(all.slice(0, 2), [['favorite-leader', 3], ['heat-leader', 2]]);
    assert.deepEqual(all.slice(2, 5).map(([id]) => id), ['tie-b', 'tie-a', 'tie-c']);
    assert.deepEqual(all.map(([, count]) => count), [3, 2, 1, 1, 1, 0]);
    assert.deepEqual(all.at(-1), ['newest', 0]);
    assert.deepEqual([...(await page(2, 0)), ...(await page(2, 2)), ...(await page(2, 4))], all);
    assert.deepEqual(await page(6, 0, 138), all);
    const login = await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'owner', password }) });
    assert.equal(login.status, 200);
    const headers = { authorization: 'Bearer ' + (await login.json()).token };
    const counts = await fetch(base + '/api/cards/counts?sort=favorites', { headers });
    assert.equal(counts.status, 200);
    assert.equal((await counts.json()).reviewed, all.length);
    const matches = await fetch(base + '/api/cards?sort=favorites&zone=reviewed&q=leader&search_scope=work', { headers });
    assert.equal(matches.status, 200);
    assert.deepEqual((await matches.json()).map(row => row.id), ['favorite-leader', 'heat-leader']);
    const genre = await fetch(base + '/api/cards?' + new URLSearchParams({ sort: 'favorites', genre: '西幻' }));
    assert.equal(genre.status, 200);
    assert.deepEqual((await genre.json()).map(row => row.id), ['heat-leader']);
});

test('favorite cards expose the same tag and cover metadata as the catalog only while approved', async t => {
    const { db, base, password } = await startForum(t);
    const { lastInsertRowid: member } = db.prepare(
        "INSERT INTO users(username, password_hash, email, email_verified) SELECT 'reader', password_hash, '123456789@qq.com', 1 FROM admin_users LIMIT 1"
    ).run();
    const add = db.prepare(`INSERT INTO character_cards
        (id, name, review_status, reviewed_at, creator_notes, worldbook_entry_count, ui_template_count, ui_template_variable_count, uploader_user_id)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, '#西幻#剧情 一段备注，详见 https://example.org/map#route', 41, 1, 9, ?)`);
    for (const [id, status] of [['public-work', 'approved'], ['returned-work', 'rejected']]) {
        add.run(id, id, status, member);
        db.prepare("UPDATE character_cards SET is_featured=1 WHERE id=?").run(id);
        db.prepare('INSERT INTO card_favorites (user_id, card_id) VALUES (?, ?)').run(member, id);
    }
    const login = await fetch(base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'reader', password })
    });
    assert.equal(login.status, 200);
    const r = await fetch(base + '/api/user/favorites', {
        headers: { authorization: 'Bearer ' + (await login.json()).token }
    });
    assert.equal(r.status, 200);
    const { items, total } = await r.json();
    assert.equal(total, 2);
    const work = items.find(item => item.id === 'public-work');
    const unavailable = items.find(item => item.id === 'returned-work');
    assert.equal(work.uploader_user_id, member);
    assert.equal(unavailable.uploader_user_id, null);
    assert.equal(work.is_featured, 1);
    assert.equal(unavailable.is_featured, null);
    assert.deepEqual(work.tags, ['西幻', '剧情']);
    assert.equal(work.discovery_genre, '西幻');
    assert.equal(work.worldbook_entry_count, 41);
    assert.equal(work.ui_template_count, 1);
    assert.equal(work.ui_template_variable_count, 9);
    assert.equal('creator_notes' in work, false);
    assert.equal(unavailable.name, null);
    assert.deepEqual(unavailable.tags, []);
    for (const field of ['discovery_genre', 'worldbook_entry_count', 'ui_template_count', 'ui_template_variable_count']) {
        assert.equal(unavailable[field], null);
    }
});

test('compact browse rows preserve full-detail text, cache isolation and visibility filters', async t => {
    const { db, base, password } = await startForum(t);
    const author = db.prepare(`INSERT INTO users(username, password_hash)
        SELECT 'author', password_hash FROM admin_users LIMIT 1`).run().lastInsertRowid;
    const notes = '#西幻#沙盒\n欢迎探索。第二句！这句在详情。\n```css\n#r18 #markup';
    const description = '完整作品介绍。'.repeat(200);
    const insert = db.prepare(`INSERT INTO character_cards(id, name, review_status, uploader_user_id, creator_notes, description, reviewed_at)
        VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`);
    insert.run('edition', '藏书馆', 'approved', author, '#西幻#沙盒\n欢迎探索。第二句！这句在详情。', description);
    insert.run('rated', '限定作品', 'approved', author, notes, description);
    insert.run('pending', '待审作品', 'pending', author, '', '');
    const tag = db.prepare('INSERT INTO character_card_tags(card_id, tag, tag_key) VALUES (?, ?, ?)');
    tag.run('edition', '沙盒', '沙盒');
    tag.run('rated', 'r18', 'r18');
    const url = new URL('/api/cards?sort=newest', base);
    const get = async (params, headers) => {
        const response = await fetch(url + '&' + new URLSearchParams(params), { headers });
        assert.equal(response.status, 200);
        return response.json();
    };
    const full = await get({});
    const list = await get({ view: 'list' });
    assert.deepEqual(full.map(card => card.id), ['edition']);
    assert.deepEqual(list.map(card => card.id), ['edition']);
    assert.equal(full[0].description, description);
    const { tags, list_copy, is_r18, ...summary } = list[0];
    const { description: body, creator_notes: authorNotes, ...unchanged } = full[0];
    assert.deepEqual(summary, unchanged);
    assert.deepEqual(list_copy, { tags: ['西幻', '沙盒'], excerpt: '欢迎探索。第二句！' });
    assert.deepEqual(tags, ['西幻', '沙盒']);
    assert.equal(is_r18, false);
    const details = await fetch(base + '/api/cards/edition').then(r => r.json());
    assert.equal(details.description, body);
    assert.equal(details.creator_notes, authorNotes);
    db.prepare(`UPDATE character_cards SET created_at = '2026-01-01', latest_rank_at = '2026-01-02',
        updated_at = '2026-01-02' WHERE id = 'edition'`).run();
    const releasesUrl = base + '/api/cards?zone=reviewed&sort=releases&view=list';
    for (const [suffix, expected] of [['', '欢迎探索。第二句！'], ['&excerpt=expanded', '欢迎探索。第二句！这句在详情。'], ['', '欢迎探索。第二句！']]) {
        const [release] = await fetch(releasesUrl + suffix).then(r => r.json());
        assert.equal(release.list_copy.excerpt, expected);
        assert.equal('creator_notes' in release, false);
    }
    assert.equal((await fetch(base + '/api/cards/rated')).status, 404);
    assert.equal((await fetch(base + '/api/cards/pending')).status, 404);
    for (const filters of [{ blocked: '["沙盒"]' }, { blocked_authors: JSON.stringify([author]) }, { blocked_titles: '["藏书"]' }]) {
        assert.deepEqual(await get({ view: 'list', ...filters }), []);
    }
    assert.deepEqual((await get({ view: 'list', q: '这句在详情' })).map(card => card.id), ['edition']);
    const login = await fetch(base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'author', password })
    });
    assert.equal(login.status, 200);
    const headers = { authorization: 'Bearer ' + (await login.json()).token };
    const rated = (await get({ view: 'list' }, headers)).find(card => card.id === 'rated');
    assert.equal(rated.is_r18, true);
    assert.ok(rated.tags.includes('r18'));
    assert.deepEqual(rated.list_copy.tags, ['西幻', '沙盒']);
    assert.deepEqual((await get({ view: 'list', exclude_r18: '1' }, headers)).map(card => card.id), ['edition']);
    assert.ok((await get({ view: 'list', sort: 'latest', mine: '1' }, headers)).some(card => card.id === 'pending'));
    assert.deepEqual(await get({ view: 'list', ids_only: '1' }), ['edition']);
});
