// UI 模板：已公开的模板改名称或简介也要重新审核；新模板和角色卡共用每周投稿名额。
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

test('模板改名称或简介要重审，新模板占每周投稿名额', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-templates-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: 'fixture-password', JWT_SECRET: 'fixture-jwt-secret', NODE_PATH: process.env.NODE_PATH || '' },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let db, errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const exited = once(child, 'exit');
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline, 'Forum failed to start: ' + errors);
        await delay(50);
    }
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    let mailbox = 100000100;
    const addUser = (name, moderator = 0) => db.prepare(`INSERT INTO users (username, password_hash, email, email_verified, is_moderator)
        VALUES (?, ?, ?, 1, ?)`).run(name, bcrypt.hashSync(name + '-secret', 4), `${++mailbox}@qq.com`, moderator).lastInsertRowid;
    const full = addUser('fullauthor'), author = addUser('author'), mod = addUser('reviewer', 1);
    const login = async name => (await (await fetch(base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: name, password: name + '-secret' })
    })).json()).token;
    const tokens = { full: await login('fullauthor'), author: await login('author'), mod: await login('reviewer') };
    const call = (who, method, url, body) => fetch(base + url, {
        method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens[who] }, body: body && JSON.stringify(body)
    });
    const upload = who => call(who, 'POST', '/api/ui-templates', { title: '模板', description: '简介', file_name: 'ui.json', content: '{"html":"<div></div>"}' });
    const slot = id => db.prepare('SELECT approved FROM card_publication_slots WHERE card_id = ?').get('ui_template:' + id);
    const status = id => db.prepare('SELECT review_status FROM ui_templates WHERE id = ?').pluck().get(id);
    const quota = async who => (await (await call(who, 'GET', '/api/user/card-submission-quota')).json());

    // 本周名额已被三张卡用完的作者，传不了新模板。
    const now = Math.floor(Date.now() / 1000);
    for (const card of ['a', 'b', 'c']) db.prepare('INSERT INTO card_publication_slots (card_id, user_id, reserved_at, approved) VALUES (?, ?, ?, 0)').run(card, full, now);
    const blocked = await upload('full');
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).code, 'CARD_WEEKLY_QUOTA_FULL');

    // 传模板占 1 个名额；退回返还，改完重新送审再占，过审转正。
    const created = await upload('author');
    assert.equal(created.status, 200);
    const id = (await created.json())[0].id;
    assert.deepEqual(slot(id), { approved: 0 });
    assert.equal((await quota('author')).used, 1);
    const review = (decision, reason) => call('mod', 'PUT', `/api/admin/ui-templates/${id}/review`, { status: decision, reason });
    assert.equal((await review('rejected', '缺少说明')).status, 200);
    assert.equal(slot(id), undefined);
    assert.equal((await quota('author')).used, 0);
    assert.equal((await call('author', 'PUT', `/api/ui-templates/${id}`, { title: '模板', description: '补上了说明' })).status, 200);
    assert.equal(status(id), 'pending');
    assert.deepEqual(slot(id), { approved: 0 });
    assert.equal((await review('approved')).status, 200);
    assert.deepEqual(slot(id), { approved: 1 });

    // 已公开的模板：原样保存不重审；改名称或简介要重审，但不另占名额。
    const unchanged = await call('author', 'PUT', `/api/ui-templates/${id}`, { title: '模板', description: '补上了说明' });
    assert.equal(unchanged.status, 200);
    assert.equal(status(id), 'approved');
    assert.equal((await call('author', 'PUT', `/api/ui-templates/${id}`, { title: '模板', description: '<iframe srcdoc="x"></iframe>' })).status, 200);
    assert.equal(status(id), 'pending');
    assert.deepEqual(slot(id), { approved: 1 });
    assert.equal((await quota('author')).used, 1);
    const edit = db.prepare("SELECT details FROM operation_logs WHERE action = 'edit_ui_template' ORDER BY id DESC LIMIT 1").pluck().get();
    assert.deepEqual(JSON.parse(edit).changed, ['简介']);
    assert.equal(JSON.parse(edit).review_reset, true);

    // 管理员改名称不重审。
    assert.equal((await review('approved')).status, 200);
    const adminLogin = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' })
    });
    const cookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const adminEdit = await fetch(base + `/api/ui-templates/${id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base }, body: JSON.stringify({ title: '管理员改的名' })
    });
    assert.equal(adminEdit.status, 200);
    assert.equal(status(id), 'approved');

    // 删除：已过审的不还名额。
    assert.equal((await call('author', 'DELETE', `/api/ui-templates/${id}`)).status, 200);
    assert.deepEqual(slot(id), { approved: 1 });
    assert.equal((await quota('author')).used, 1);
});

test('还没过审就删掉的模板返还名额', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-templates-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: 'fixture-password', JWT_SECRET: 'fixture-jwt-secret', NODE_PATH: process.env.NODE_PATH || '' },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let db;
    const exited = once(child, 'exit');
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline);
        await delay(50);
    }
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    db.prepare(`INSERT INTO users (username, password_hash, email, email_verified) VALUES ('writer', ?, '100000201@qq.com', 1)`).run(bcrypt.hashSync('writer-secret', 4));
    const token = (await (await fetch(base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'writer', password: 'writer-secret' })
    })).json()).token;
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };
    const created = await fetch(base + '/api/ui-templates', { method: 'POST', headers,
        body: JSON.stringify({ title: '待审模板', file_name: 'ui.json', content: '{"html":"<div></div>"}' }) });
    const id = (await created.json())[0].id;
    assert.equal(db.prepare('SELECT COUNT(*) FROM card_publication_slots').pluck().get(), 1);
    assert.equal((await fetch(base + `/api/ui-templates/${id}`, { method: 'DELETE', headers })).status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) FROM card_publication_slots').pluck().get(), 0);
});
