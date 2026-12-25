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

async function drawCards(base, params, headers, status = 200) {
    const query = new URLSearchParams({ sort: 'draw', view: 'list' });
    for (const [key, value] of Object.entries(params)) {
        query.set(key, Array.isArray(value) ? JSON.stringify(value) : value);
    }
    const response = await fetch(base + '/api/cards?' + query, { headers });
    assert.equal(response.status, status, query.toString());
    if (status !== 200) return;
    const rows = await response.json();
    assert.equal(response.headers.get('X-Total-Count'), String(rows.length));
    if (params.ids_only === 1) return rows.sort();
    return rows.map(row => {
        assert.equal(row.review_status, 'approved');
        assert.equal('creator_notes' in row || 'description' in row, false);
        return row.id;
    }).sort();
}

test('draw filters the entire public pool and rechecks tags, genres and blocks on picked IDs', async t => {
    const { db, base } = await startForum(t);
    const owner = db.prepare("INSERT INTO users(username,password_hash) VALUES ('draw-author','unused')").run().lastInsertRowid;
    const insert = db.prepare(`INSERT INTO character_cards(id, name, review_status, reviewed_at, creator_notes, uploader_user_id)
        VALUES (?, ?, 'approved', CURRENT_TIMESTAMP, ?, ?)`);
    const tag = db.prepare('INSERT INTO character_card_tags(card_id, tag, tag_key) VALUES (?, ?, ?)');
    const category = db.prepare('INSERT INTO card_discovery(card_id, genre) VALUES (?, ?)');
    function work(id, tags, genre, author = null) {
        insert.run(id, id, tags.map(t => '#' + t).join(''), author);
        for (const t of tags) tag.run(id, t, t.toLowerCase());
        category.run(id, genre);
    }
    work('both', ['RPG', '沙盒'], '西幻');
    work('rpg', ['RPG'], null, owner);
    work('sandbox', ['一', '二', '三', '四', '五', '六', '沙盒'], '');
    work('other', ['剧情'], '其他');
    const candidates = ['both', 'other', 'rpg', 'sandbox'];
    const tags = [' #rPg ', '＃RPG', '沙盒', '沙盒'];
    for (const [filter, expected] of [
        [{ draw_tags: tags }, ['both', 'rpg', 'sandbox']],
        [{ draw_tags: tags, draw_all: 1 }, ['both']],
        [{ draw_tags: ['沙盒'], genre: '西幻' }, ['both']],
        [{ genre: '其他' }, ['other', 'rpg', 'sandbox']],
        [{ blocked: ['#rpG'] }, ['other', 'sandbox']],
        [{ blocked_authors: [owner] }, ['both', 'other', 'sandbox']],
        [{ blocked_titles: ['BOX'] }, ['both', 'other', 'rpg']],
        [{ draw_tags: tags, blocked: ['沙盒'], blocked_authors: [owner] }, []]
    ]) {
        assert.deepEqual(await drawCards(base, { ids_only: 1, ...filter }), expected);
        assert.deepEqual(await drawCards(base, { draw_ids: candidates, ...filter }), expected);
    }
    assert.deepEqual(await drawCards(base, { draw_ids: ['sandbox', 'sandbox', 'missing'] }), ['sandbox']);
    const extra = Array.from({ length: 12 }, (_, i) => 'extra-' + i);
    for (const id of extra) work(id, [], '现代');
    assert.deepEqual(await drawCards(base, { ids_only: 1, limit: 2 }), [...candidates, ...extra].sort());
    assert.deepEqual(await drawCards(base, { draw_ids: extra.slice(0, 10) }), extra.slice(0, 10));
    for (const invalid of [
        {}, { draw_ids: [] }, { draw_ids: extra.slice(0, 11) }, { draw_ids: [1] },
        { ids_only: 1, draw_tags: 'bad-json' }, { ids_only: 1, draw_tags: [null] }
    ]) {
        await drawCards(base, invalid, undefined, 400);
    }
});

test('draw never returns private cards, even to admins, and drops cards held after the pool was loaded', async t => {
    const { db, base, password } = await startForum(t);
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    const admin = { origin: base, cookie: login.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/json' };
    const insert = db.prepare(`INSERT INTO character_cards(id, name, review_status, reviewed_at, creator_notes)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?)`);
    const ids = ['open', 'later-held', 'adult', 'hidden', 'pending', 'rejected', 'unreviewed'];
    for (const id of ids) {
        const status = ['pending', 'rejected', 'unreviewed'].includes(id) ? id : 'approved';
        insert.run(id, id, status, id === 'adult' ? '#R18' : '');
    }
    db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES ('adult','R18','r18')").run();
    db.prepare("INSERT INTO card_visibility(card_id,author_hidden) VALUES ('hidden',1)").run();
    const pool = await drawCards(base, { ids_only: 1 });
    assert.deepEqual(pool, ['later-held', 'open']);
    for (const stage of [{ ids_only: 1 }, { draw_ids: ids }]) {
        assert.deepEqual(await drawCards(base, stage), pool);
        assert.deepEqual(await drawCards(base, stage, admin), ['adult', ...pool]);
        assert.deepEqual(await drawCards(base, { ...stage, exclude_r18: 1 }, admin), pool);
        await drawCards(base, { ...stage, mine: 1 }, admin, 400);
        await drawCards(base, { ...stage, zone: 'unreviewed' }, admin, 400);
    }
    const hold = await fetch(base + '/api/moderation/cards/later-held/hold', {
        method: 'PUT', headers: admin, body: JSON.stringify({ action: 'hold', reason: '请修订后重新送审。' })
    });
    assert.equal(hold.status, 200, await hold.text());
    for (const stage of [{ ids_only: 1 }, { draw_ids: pool }]) {
        assert.deepEqual(await drawCards(base, stage), ['open']);
        assert.deepEqual(await drawCards(base, { ...stage, exclude_r18: 1 }, admin), ['open']);
    }
});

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

test('catalog audience and rating filters intersect before counts, ranking, recommendation and pagination', async t => {
    const { db, base, password } = await startForum(t);
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    const admin = { cookie: login.headers.get('set-cookie').split(';')[0] };
    const insert = db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at, audience, creator_notes)
        VALUES (?, ?, 'approved', CURRENT_TIMESTAMP, ?, ?)`);
    for (const audience of ['general', 'male', 'female']) {
        for (const rated of [false, true]) {
            const id = audience + (rated ? '-18' : '');
            insert.run(id, '分区 ' + id, audience, rated ? '#R18' : '');
            db.prepare('INSERT INTO card_discovery(card_id,genre) VALUES (?,?)').run(id, audience === 'general' ? '西幻' : '现代');
            db.prepare('INSERT INTO recommendation_publications(card_id,first_at) VALUES (?,unixepoch())').run(id);
            if (rated) db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES (?, 'R18','r18')").run(id);
        }
    }
    db.prepare("INSERT INTO character_cards(id,name,review_status,audience) VALUES ('pending','待审','pending','male')").run();
    async function page(params, headers = admin) {
        const query = new URLSearchParams({ sort: 'newest', view: 'list', ...params });
        const response = await fetch(base + '/api/cards?' + query, { headers });
        assert.equal(response.status, 200, query.toString());
        return { ids: (await response.json()).map(row => row.id).sort(), total: Number(response.headers.get('X-Total-Count')) };
    }
    const both = { audiences: 'male,female' };
    const adult = { ...both, only_r18: 1 };
    assert.equal((await page({})).total, 6);
    assert.deepEqual(await page(both), { ids: ['female', 'female-18', 'male', 'male-18'], total: 4 });
    assert.deepEqual(await page({ audience: 'female' }), { ids: ['female', 'female-18'], total: 2 });
    assert.deepEqual(await page({ ...both, exclude_r18: 1 }), { ids: ['female', 'male'], total: 2 });
    assert.deepEqual(await page(both, {}), { ids: ['female', 'male'], total: 2 });
    assert.deepEqual(await page(adult, {}), { ids: [], total: 0 });
    assert.deepEqual(await page({ ...adult, exclude_r18: 1 }), { ids: [], total: 0 });
    for (const options of [{}, { sort: 'random', seed: 7 }, { sort: 'hot', ranking: 1 }, { sort: 'favorites' },
        { q: '分区', search_scope: 'work', genre: '现代' }]) {
        assert.deepEqual(await page({ ...adult, ...options }), { ids: ['female-18', 'male-18'], total: 2 });
    }
    assert.equal((await page({ sort: 'random', seed: 7, audiences: 'general,male,female' })).total, 6);
    const first = await page({ ...adult, limit: 1 });
    const next = await page({ ...adult, limit: 1, offset: 1 });
    assert.deepEqual([first.total, next.total], [2, 2]);
    assert.deepEqual([...first.ids, ...next.ids].sort(), ['female-18', 'male-18']);
    async function channels(params, headers = admin) {
        const query = new URLSearchParams({ sort: 'newest', group: 'genre', ...params });
        const response = await fetch(base + '/api/cards/counts?' + query, { headers });
        assert.equal(response.status, 200);
        return response.json();
    }
    assert.deepEqual((await channels({})).audiences, { general: 2, male: 2, female: 2 });
    assert.deepEqual((await channels({}, {})).audiences, { general: 1, male: 1, female: 1 });
    assert.deepEqual(await channels({ ...adult, blocked_titles: '["female"]' }), {
        counts: [{ genre: '现代', count: 1 }], audiences: { general: 0, male: 1, female: 0 }
    });
    assert.deepEqual(await channels(adult, {}), { counts: [], audiences: { general: 0, male: 0, female: 0 } });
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

test('favorites include browse copy, heat and comments only for visible, approved cards', async t => {
    const { db, base, password } = await startForum(t);
    const { lastInsertRowid: member } = db.prepare(
        "INSERT INTO users(username, password_hash, email, email_verified) SELECT 'reader', password_hash, '123456789@qq.com', 1 FROM admin_users LIMIT 1"
    ).run();
    const add = db.prepare(`INSERT INTO character_cards
        (id, name, review_status, reviewed_at, creator_notes, worldbook_entry_count, ui_template_count, ui_template_variable_count, uploader_user_id)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP, '#西幻#剧情 一段备注，详见 https://example.org/map#route', 41, 1, 9, ?)`);
    for (const [id, status] of [['public-work', 'approved'], ['returned-work', 'rejected'], ['hidden-work', 'approved']]) {
        add.run(id, id, status, member);
        db.prepare(`UPDATE character_cards SET is_featured=1, audience='female', has_ui_templates=1,
            description='藏书馆开放至午夜。', views_count=11, downloads_count=4 WHERE id=?`).run(id);
        db.prepare("INSERT INTO character_comments (id, card_id, content) VALUES (?, ?, '留言')").run('comment-' + id, id);
        db.prepare("INSERT INTO card_comment_heat (id, amount) VALUES (?, 3)").run(id);
        db.prepare('INSERT INTO card_favorites (user_id, card_id) VALUES (?, ?)').run(member, id);
    }
    db.prepare("INSERT INTO card_visibility (card_id, author_hidden) VALUES ('hidden-work', 1)").run();
    db.prepare(`INSERT INTO card_revisions (card_id, author_id, creator_notes, submitted_at)
        VALUES ('public-work', ?, '待审备注不应进入收藏', CURRENT_TIMESTAMP)`).run(member);
    const login = await fetch(base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'reader', password })
    });
    assert.equal(login.status, 200);
    const headers = { authorization: 'Bearer ' + (await login.json()).token };
    const listAvatar = async () => {
        const list = await fetch(base + '/api/cards?view=list&sort=newest&limit=6');
        assert.equal(list.status, 200);
        return (await list.json()).find(c => c.id === 'public-work').uploader_avatar_at;
    };
    assert.equal(await listAvatar(), null);
    const upload = await fetch(base + '/api/user/avatar', {
        method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2c0AAAAASUVORK5CYII=' })
    });
    assert.equal(upload.status, 200);
    const stamp = (await upload.json()).avatar_updated_at;
    assert.ok(stamp);
    assert.equal(await listAvatar(), stamp);
    const r = await fetch(base + '/api/user/favorites', { headers });
    assert.equal(r.status, 200);
    const { items, total } = await r.json();
    assert.equal(total, 3);
    const work = items.find(item => item.id === 'public-work');
    assert.equal(work.uploader_avatar_at, stamp);
    const picture = await fetch(base + '/api/users/' + member + '/avatar?v=' + encodeURIComponent(stamp));
    assert.equal(picture.status, 200);
    assert.match(picture.headers.get('content-type'), /^image\/png/);
    assert.equal((await fetch(base + '/api/user/avatar', { method:'DELETE', headers })).status, 200);
    assert.equal(await listAvatar(), null);
    assert.equal(work.uploader_user_id, member);
    assert.equal(work.is_featured, 1);
    assert.equal(work.audience, 'female');
    assert.equal(work.favorite_count, 1);
    assert.equal(work.has_ui_templates, 1);
    assert.deepEqual(work.tags, ['西幻', '剧情']);
    assert.deepEqual(work.list_copy, { tags: work.tags, excerpt: '一段备注', has_note: true, intro: '藏书馆开放至午夜。' });
    assert.equal(work.comment_count, 1);
    assert.equal(work.heat_score, 27);
    assert.equal(work.discovery_genre, '西幻');
    assert.equal(work.worldbook_entry_count, 41);
    assert.equal(work.ui_template_count, 1);
    assert.equal(work.ui_template_variable_count, 9);
    for (const item of items) {
        for (const field of ['creator_notes', 'description', 'downloads_count', 'data']) assert.ok(!(field in item), field);
    }
    for (const id of ['returned-work', 'hidden-work']) {
        const unavailable = items.find(item => item.id === id);
        assert.deepEqual(unavailable.tags, []);
        for (const field of ['name', 'uploader_user_id', 'uploader_avatar_at', 'is_featured', 'audience', 'has_ui_templates',
            'discovery_genre', 'worldbook_entry_count', 'ui_template_count', 'ui_template_variable_count']) {
            assert.equal(unavailable[field], null, field);
        }
        for (const field of ['list_copy', 'comment_count', 'heat_score']) assert.ok(!(field in unavailable), field);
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
    const published = '欢迎探索。第二句！这句在详情。\nV1.10：修复地图。';
    insert.run('edition', '藏书馆V1.10', 'approved', author, '#西幻#沙盒\n' + published, description);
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
    assert.deepEqual(list_copy, { tags: ['西幻', '沙盒'], excerpt: '欢迎探索。第二句！', intro: description.slice(0,139) + '…', has_note: true });
    assert.deepEqual(tags, ['西幻', '沙盒']);
    assert.equal(is_r18, false);
    const details = await fetch(base + '/api/cards/edition').then(r => r.json());
    assert.deepEqual(details.list_copy, list_copy);
    assert.equal(details.is_r18, false);
    assert.equal(details.description, body);
    assert.equal(details.creator_notes, authorNotes);
    db.prepare(`UPDATE character_cards SET created_at = '2026-01-01', latest_rank_at = '2026-01-02',
        updated_at = '2026-01-02' WHERE id = 'edition'`).run();
    const releasesUrl = base + '/api/cards?zone=reviewed&sort=releases&view=list';
    for (const suffix of ['', '&excerpt=expanded', '']) {
        const [release] = await fetch(releasesUrl + suffix).then(r => r.json());
        assert.deepEqual(release.list_copy, suffix ? {
            ...list_copy, excerpt: published.replace('\n', ' '), update: { version: 'V1.10', text: '修复地图。' }
        } : list_copy);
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
    assert.equal((await fetch(base + '/api/cards/rated', { headers }).then(r => r.json())).is_r18, true);
    assert.ok(rated.tags.includes('r18'));
    assert.deepEqual(rated.list_copy.tags, ['西幻', '沙盒']);
    assert.deepEqual((await get({ view: 'list', exclude_r18: '1' }, headers)).map(card => card.id), ['edition']);
    assert.ok((await get({ view: 'list', sort: 'latest', mine: '1' }, headers)).some(card => card.id === 'pending'));
    assert.deepEqual(await get({ view: 'list', ids_only: '1' }), ['edition']);

    db.prepare(`INSERT INTO card_revisions (card_id, author_id, creator_notes, submitted_at)
        VALUES ('edition', ?, '待审稿备注', CURRENT_TIMESTAMP)`).run(author);
    // 列表同时返回摘要和备注，仍只用公开版本，点击直接交给现有详情接口。
    for (const viewer of [undefined, headers]) {
        const [row] = await get({ view:'list', q:'藏书馆' }, viewer);
        assert.deepEqual(row.list_copy, list_copy);
        assert.equal(Object.hasOwn(row, 'description'), false);
        assert.equal(Object.hasOwn(row, 'creator_notes'), false);
        const direct = await fetch(base + '/api/cards/edition', { headers: viewer }).then(r => r.json());
        assert.equal(direct.creator_notes, viewer ? '待审稿备注' : authorNotes);
        assert.deepEqual(direct.list_copy, list_copy);
    }
    const pending = await fetch(base + '/api/cards/pending', { headers }).then(r => r.json());
    assert.equal(pending.review_status, 'pending');
    assert.ok(!('list_copy' in pending));
    assert.equal(db.prepare("SELECT views_count FROM character_cards WHERE id = 'edition'").pluck().get(), 0);
});

test('plaza review roles, public tag library and reading history use the original visibility rules', async t => {
    const { db, base, password } = await startForum(t);
    const addUser = db.prepare(`INSERT INTO users(username,password_hash,email,email_verified,is_moderator)
        SELECT ?,password_hash,?,1,? FROM admin_users LIMIT 1`);
    const owner = addUser.run('author', '123456701@qq.com', 0).lastInsertRowid;
    addUser.run('reviewer', '123456702@qq.com', 1);
    const post = async (url, body) => {
        const r = await fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        assert.equal(r.status, 200);
        return r;
    };
    const session = await post('/api/auth/login', { password });
    const admin = { cookie: session.headers.get('set-cookie').split(';')[0] };
    const login = await post('/api/user/login', { username: 'reviewer', password });
    const mod = { authorization: 'Bearer ' + (await login.json()).token };
    const call = async (headers, route, method = 'GET', body, status = 200) => {
        const result = await fetch(base + '/api/' + route, { method, headers: { origin: base, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
        assert.equal(result.status, status, method + ' ' + route);
        return result.json();
    };
    const ids = ['approved', 'pending', 'rejected', 'unreviewed', 'hidden', 'adult'];
    for (const id of ids) {
        const status = ['hidden', 'adult'].includes(id) ? 'approved' : id;
        db.prepare(`INSERT INTO character_cards (id,name,review_status,reviewed_at,uploader_user_id,comment_count_override)
            VALUES (?,?,?,CURRENT_TIMESTAMP,?,97)`).run(id, id, status, owner);
        db.prepare('INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES (?,?,?)').run(id, id, id);
    }
    db.prepare("INSERT INTO character_card_tags(card_id,tag,tag_key) VALUES ('adult','R18','r18')").run();
    db.prepare("INSERT INTO card_visibility(card_id,author_hidden) VALUES ('hidden',1)").run();
    const path = 'cards?sort=lookup&view=list&ids=' + encodeURIComponent(JSON.stringify(ids));
    const lookup = async headers => (await call(headers, path)).map(item => item.id);
    assert.deepEqual(await lookup({}), ['approved','unreviewed']);
    assert.deepEqual(await lookup(mod), ['adult','approved','unreviewed']);
    await call(mod, path + '&mine=1', 'GET', undefined, 400);
    assert.ok((await call(mod, 'cards/tags')).some(row => row.tag === 'pending'));
    assert.deepEqual((await call(mod, 'cards/tags?scope=public')).map(row => row.tag).sort(), ['R18', 'adult', 'approved']);
    assert.deepEqual((await call({}, 'cards/tags?scope=public')).map(row => row.tag), ['approved']);
    const comment = db.prepare('INSERT INTO character_comments (id,card_id,user_id,content) VALUES (?,\'approved\',?,\'text\')');
    comment.run('c1', owner);
    comment.run('c2', owner);
    await call(mod, 'cards/approved/feature', 'PUT', {}, 401);
    await call(mod, 'cards/approved/heat', 'PUT', { views_count: 1 }, 401);
    await call(mod, 'comments/c1', 'DELETE', undefined, 403);
    const metrics = () => call({}, 'cards/approved');
    assert.equal((await metrics()).comment_heat_count, 2);
    assert.equal((await call(admin, 'cards/approved/feature', 'PUT', {})).is_featured, 1);
    const result = await call(admin, 'cards/approved/heat', 'PUT', { views_count: 12, comment_heat_count: 7, downloads_count: 10 });
    assert.deepEqual([result.comment_count, result.comment_heat_count, result.heat_score], [2, 7, 51]);
    assert.equal((await metrics()).heat_score, 51);
    assert.equal((await call({}, path))[0].comment_heat_count, 7);
    const after = await call(admin, 'comments/c1', 'DELETE');
    assert.deepEqual([after.card_metrics.comment_count, after.card_metrics.comment_heat_count, after.card_metrics.heat_score], [1, 6, 49]);
    assert.equal((await call({}, path))[0].comment_heat_count, 6);
    comment.run('c3', owner);
    assert.equal((await metrics()).heat_score, 51);
    await call(admin, 'cards/approved/heat', 'PUT', { comment_heat_count: 2 });
    assert.equal(db.prepare('SELECT COUNT(*) FROM card_comment_heat').pluck().get(), 0);
    await call(mod, 'moderation/cards/approved/hold', 'PUT', { action: 'hold', reason: 'test' });
    assert.deepEqual(await lookup(mod), ['adult','unreviewed']);
    await call(mod, 'cards/pending', 'DELETE');
    assert.equal(db.prepare("SELECT COUNT(*) FROM character_cards WHERE id = 'pending'").pluck().get(), 0);
    db.prepare("INSERT INTO ui_templates(id,title,file_name,content,review_status) VALUES ('ui','ui','ui.html','','approved')").run();
    await call(mod, 'ui-templates/ui/heat', 'PUT', { views_count: 1 }, 401);
    const heat = await call(admin, 'ui-templates/ui/heat', 'PUT', { comment_heat_count: 3 });
    assert.deepEqual([heat.comment_count, heat.comment_heat_count, heat.heat_score], [0, 3, 6]);
    db.prepare("DELETE FROM ui_templates WHERE id='ui'").run();
    assert.equal(db.prepare('SELECT COUNT(*) FROM template_comment_heat').pluck().get(), 0);
});

test('review queues count only eligible works and keep personal and public lists separate', async t => {
    const { db, base, password } = await startForum(t);
    const addUser = db.prepare(`INSERT INTO users(username, password_hash, email, email_verified, is_moderator)
        SELECT ?, password_hash, ?, 1, ? FROM admin_users LIMIT 1`);
    const authorId = addUser.run('author', '123456703@qq.com', 0).lastInsertRowid;
    const reviewerId = addUser.run('reviewer', '123456704@qq.com', 1).lastInsertRowid;
    async function login(username) {
        const response = await fetch(base + (username ? '/api/user/login' : '/api/auth/login'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
        });
        assert.equal(response.status, 200);
        if (!username) return { cookie: response.headers.get('set-cookie').split(';')[0] };
        return { authorization: 'Bearer ' + (await response.json()).token };
    }
    const admin = await login();
    const mod = await login('reviewer');
    const author = await login('author');
    const addCard = db.prepare(`INSERT INTO character_cards(id, name, review_status, uploader_user_id, created_at, reviewed_at)
        VALUES (?, ?, ?, ?, ?, ?)`);
    const addRevision = db.prepare(`INSERT INTO card_revisions(card_id, revision_version, name, status, submitted_at)
        VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)`);
    addCard.run('fresh', 'Harbor', 'pending', authorId, '2026-10-08', null);
    addCard.run('rework', 'Station', 'approved', authorId, '2026-10-07', '2026-10-08');
    addCard.run('both', 'Overlap', 'pending', reviewerId, '2026-10-06', null);
    addCard.run('live', 'Published', 'approved', reviewerId, '2026-10-05', '2026-10-06');
    addCard.run('returned', 'Old edition', 'approved', reviewerId, '2026-10-04', '2026-10-05');
    addCard.run('declined', 'Declined', 'rejected', authorId, '2026-10-03', '2026-10-04');
    addCard.run('outside', 'Other zone', 'unreviewed', authorId, '2026-10-02', null);
    addRevision.run('rework', 'v2', 'New station', 'pending');
    addRevision.run('both', 'v3', 'New overlap', 'pending');
    addRevision.run('returned', 'v4', 'Returned draft', 'rejected');
    addRevision.run('outside', 'v5', 'Other zone draft', 'pending');
    const tag = db.prepare("INSERT INTO character_card_tags(card_id, tag, tag_key) VALUES (?, 'Sea', 'sea')");
    for (const id of ['fresh', 'both', 'live']) tag.run(id);
    const addTemplate = db.prepare(`INSERT INTO ui_templates(id, title, review_status, uploader_user_id, created_at, reviewed_at, file_name, content)
        VALUES (?, ?, ?, ?, ?, ?, 'test.html', '<section>preview</section>')`);
    addTemplate.run('panel', 'Panel', 'pending', authorId, '2026-10-08', null);
    addTemplate.run('watch', 'Watch', 'pending', reviewerId, '2026-10-07', null);
    addTemplate.run('ready', 'Panel public', 'approved', authorId, '2026-10-06', '2026-10-07');
    addTemplate.run('old', 'Panel returned', 'rejected', authorId, '2026-10-05', '2026-10-06');

    const queue = { sort: 'latest', zone: 'reviewed', view: 'list', mine: 1, limit: 2, offset: 0 };
    async function request(route, headers, params, status = 200) {
        const url = base + '/api/' + route + '?' + new URLSearchParams(params);
        const response = await fetch(url, { headers });
        assert.equal(response.status, status, url);
        return response;
    }
    async function page(route, headers, params, ids, total = ids.length) {
        const response = await request(route, headers, params);
        assert.equal(response.headers.get('X-Total-Count'), String(total));
        const rows = await response.json();
        assert.deepEqual(rows.map(row => row.id), ids);
        return rows;
    }
    async function count(route, headers, params, expected) {
        const response = await request(route, headers, { ...params, count_only: 1 });
        assert.equal(response.headers.get('X-Total-Count'), String(expected));
        assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
        assert.deepEqual(await response.json(), []);
    }

    await t.test('new cards and pending revisions paginate once per card across repeated reads', async () => {
        for (const role of [mod, admin]) {
            const [, revised] = await page('cards', role, queue, ['fresh', 'rework'], 4);
            assert.equal(revised.name, 'New station');
            assert.equal(revised.pending_revision.status, 'pending');
            assert.equal(revised.card_version, 'revision:v2');
            await count('cards', role, queue, 4);
            await count('cards', role, { mine: 1 }, 4);
            await page('cards', role, queue, ['fresh', 'rework'], 4);
            // 无收益区公开着的卡改了稿，也要进队列。
            const [both, outside] = await page('cards', role, { ...queue, offset: 2 }, ['both', 'outside'], 4);
            assert.equal(both.card_version, 'revision:v3');
            assert.equal(outside.card_version, 'revision:v5');
            await count('ui-templates', role, { mine: 1 }, 2);
            await page('ui-templates', role, { mine: 1, limit: 1, offset: 1 }, ['watch'], 2);
        }
    });
    await t.test('counts respect search and tag filters, not pagination', async () => {
        const filtered = { ...queue, tag: 'Sea', limit: 1, offset: 1 };
        await page('cards', mod, filtered, ['both'], 2);
        await count('cards', mod, filtered, 2);
        await count('cards', mod, { ...queue, q: 'Harbor', search_scope: 'work' }, 1);
        await count('cards', mod, { ...queue, q: 'Published' }, 0);
        await count('ui-templates', admin, { mine: 1, q: 'Panel', offset: 10 }, 1);
    });
    await t.test('count-only requests require reviewer scope and never expose personal or public counts', async () => {
        for (const route of ['cards', 'ui-templates']) {
            for (const headers of [{}, author]) {
                await request(route, headers, { mine: 1, count_only: 1 }, 403);
            }
            await request(route, mod, { count_only: 1 }, 403);
            await request(route, admin, { mine: 1, count_only: 1, author: authorId }, 403);
        }
        await request('cards', mod, { ...queue, count_only: 1, owned: 1 }, 403);
        await request('cards', admin, { ...queue, count_only: 1, ids_only: 1 }, 403);
        await request('cards', mod, { ...queue, count_only: 1, zone: 'unreviewed' }, 403);
        await page('cards', {}, queue, []);
        await page('cards', author, { mine: 1 }, ['fresh', 'rework', 'declined', 'outside']);
        await page('cards', mod, { mine: 1, owned: 1 }, ['both', 'live', 'returned']);
        await page('ui-templates', author, { mine: 1 }, ['panel', 'ready', 'old']);
        const [published] = await page('cards', {}, { author: authorId, view: 'list' }, ['rework']);
        assert.equal(published.name, 'Station');
        assert.equal(published.pending_revision, undefined);
    });
    await t.test('the single private work summary counts both zones, pending updates and approved templates', async () => {
        await request('user/work-summary', {}, {}, 401);
        for (const [headers, expected] of [
            [author, { id: authorId, card_count: 4, template_count: 1, waiting: 3, returned: 1 }],
            [mod, { id: reviewerId, card_count: 3, template_count: 0, waiting: 1, returned: 1 }]
        ]) {
            const response = await request('user/work-summary', headers, { author: authorId });
            assert.equal(response.headers.get('cache-control'), 'private, no-store');
            assert.deepEqual(await response.json(), expected);
        }
    });
    await t.test('home shelves omit counts without changing pagination or exposing pending entries', async () => {
        for (const sort of ['newest', 'releases', 'daily', 'weekly', 'monthly', 'featured']) {
            const params = { view: 'list', limit: 42, sort };
            const plain = await request('cards', {}, params);
            const rows = await plain.json();
            assert.equal(plain.headers.get('X-Total-Count'), String(rows.length));
            for (const headers of [{}, mod]) {
                const shelf = await request('cards', headers, { ...params, shelf: 1 });
                assert.equal(shelf.headers.get('X-Total-Count'), null);
                assert.deepEqual((await shelf.json()).map(c => c.id), rows.map(c => c.id));
                const list = await request('cards', headers, params);
                assert.equal(list.headers.get('X-Total-Count'), String((await list.json()).length));
            }
        }
        await page('cards', mod, { ...queue, shelf: 1 }, ['fresh', 'rework'], 4);
        const blocked = await request('cards', mod, { view: 'list', sort: 'newest', shelf: 1, blocked_authors: JSON.stringify([authorId]) });
        assert.deepEqual((await blocked.json()).map(c => c.id), ['live','returned']);
    });
    await t.test('paginated rankings always count published works and keep the moderator catalog separate', async () => {
        for (const sort of ['hot', 'favorites', 'daily', 'weekly', 'monthly']) {
            const list = { zone: 'reviewed', sort, view: 'list', limit: 2 };
            const board = { ...list, ranking: 1 };
            const ordinary = await request('cards', mod, list);
            const expected = (await (await request('cards', {}, { ...list, limit: 10 })).json()).map(row => row.id);
            assert.equal(expected.length, 3);
            for (const headers of [mod, author, admin, {}]) {
                await page('cards', headers, board, expected.slice(0, 2), 3);
                await page('cards', headers, { ...board, offset: 2 }, expected.slice(2), 3);
            }
            const again = await request('cards', mod, list);
            assert.equal(again.headers.get('X-Total-Count'), ordinary.headers.get('X-Total-Count'));
            assert.equal(again.headers.get('X-Total-Count'), sort === 'favorites' ? '3' : '6');
        }
        await page('cards', mod, { sort: 'hot', view: 'list', ranking: 1,
            blocked_authors: JSON.stringify([authorId]) }, ['live', 'returned']);
    });
    await t.test('a reviewed draft and template leave both the list and the count immediately', async () => {
        db.prepare("UPDATE card_revisions SET status = 'rejected' WHERE card_id = 'rework'").run();
        db.prepare("UPDATE ui_templates SET review_status = 'rejected' WHERE id = 'watch'").run();
        await count('cards', mod, queue, 3);
        await page('cards', mod, queue, ['fresh', 'both'], 3);
        await count('ui-templates', mod, { mine: 1 }, 1);
        await page('ui-templates', mod, { mine: 1 }, ['panel']);
    });
});
