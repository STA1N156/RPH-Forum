// 登录安全：令牌密钥不再由管理员密码派生；管理员可以让所有人重新登录；
// 已绑邮箱的账号换邮箱要输当前密码；工作台简介不再放行能执行脚本的标签。
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

async function freePort(host) {
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

async function startForum(dir, port, extraEnv = {}, host = '127.0.0.1') {
    // 故意不给 JWT_SECRET：模拟线上没配置的情况。
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-password', NODE_PATH: process.env.NODE_PATH || '', ...extraEnv },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const exited = once(child, 'exit');
    const base = 'http://' + host + ':' + port;
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline, 'Forum failed to start: ' + errors);
        await delay(50);
    }
    return { base, stop: async () => { child.kill(); await exited; } };
}

test('令牌密钥随机生成并保存；全员重新登录让所有旧令牌失效；重启后新令牌仍有效', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-sessions-'));
    const port = await freePort('127.0.0.1');
    let forum = await startForum(dir, port);
    let db;
    t.after(async () => {
        await forum.stop();
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const secretFile = path.join(dir, 'jwt-secret');
    const firstSecret = (await fs.readFile(secretFile, 'utf8')).trim();
    assert.match(firstSecret, /^[a-f0-9]{96}$/);
    assert.equal((await fs.stat(secretFile)).mode & 0o777, 0o600);
    // 不能再由管理员密码推出来。
    assert.notEqual(firstSecret, crypto.createHash('sha256').update('rp-forum:fixture-password').digest('hex'));

    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    db.prepare(`INSERT INTO users (username, password_hash, email, email_verified) VALUES ('victim', ?, '100000031@qq.com', 1)`)
        .run(bcrypt.hashSync('victim-password', 4));
    const json = async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) });
    const login = async () => (await json(await fetch(forum.base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'victim', password: 'victim-password' })
    }))).body.token;
    const me = async token => (await fetch(forum.base + '/api/user/me', { headers: { Authorization: 'Bearer ' + token } })).status;

    const oldToken = await login();
    assert.equal(await me(oldToken), 200);
    const adminLogin = await fetch(forum.base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    assert.ok(adminCookie);

    // 普通用户不能触发。
    assert.equal((await fetch(forum.base + '/api/admin/sessions/revoke-all', { method: 'POST', headers: { Authorization: 'Bearer ' + oldToken } })).status, 401);

    // 带管理员 cookie 的写请求要有同源的 Origin，浏览器会自动带上。
    const revoke = await json(await fetch(forum.base + '/api/admin/sessions/revoke-all', { method: 'POST', headers: { Cookie: adminCookie, Origin: forum.base } }));
    assert.equal(revoke.status, 200);
    assert.equal(revoke.body.secret_rotated, true);
    assert.ok(revoke.body.users >= 1 && revoke.body.admins >= 1);
    const secondSecret = (await fs.readFile(secretFile, 'utf8')).trim();
    assert.notEqual(secondSecret, firstSecret);

    // 旧的用户令牌和管理员登录都失效。
    assert.equal(await me(oldToken), 401);
    assert.equal((await fetch(forum.base + '/api/admin/settings', { headers: { Cookie: adminCookie } })).status, 401);
    // 用旧密钥伪造的令牌也不行。
    const user = db.prepare("SELECT id, username, token_version FROM users WHERE username = 'victim'").get();
    const jwt = require('jsonwebtoken');
    const forged = jwt.sign({ id: user.id, username: user.username, role: 'user', token_version: user.token_version }, firstSecret, { expiresIn: '7d' });
    assert.equal(await me(forged), 401);

    // 重新登录可用；服务重启后不会再把大家踢下线。
    const newToken = await login();
    assert.equal(await me(newToken), 200);
    await forum.stop();
    forum = await startForum(dir, port);
    assert.equal(await me(newToken), 200);
});

test('已绑邮箱的账号换邮箱要输对当前密码；第一次绑定不需要', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-rebind-'));
    const port = await freePort('127.0.0.1');
    const forum = await startForum(dir, port);
    let db;
    t.after(async () => {
        await forum.stop();
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    const secret = (await fs.readFile(path.join(dir, 'jwt-secret'), 'utf8')).trim();
    const addCode = (email, userId, code) => db.prepare(`INSERT INTO email_verification_codes (email, purpose, user_id, code_hash, expires_at, ip_address)
        VALUES (?, 'bind', ?, ?, ?, '127.0.0.1')`).run(email, userId,
        crypto.createHmac('sha256', secret).update(`${email}:bind:${userId}:${code}`).digest('hex'), new Date(Date.now() + 600000).toISOString());
    const { lastInsertRowid: ownerId } = db.prepare(`INSERT INTO users (username, password_hash, email, email_verified) VALUES ('owner', ?, '100000041@qq.com', 1)`)
        .run(bcrypt.hashSync('owner-password', 4));
    const { lastInsertRowid: freshId } = db.prepare(`INSERT INTO users (username, password_hash) VALUES ('fresh', ?)`).run(bcrypt.hashSync('fresh-password', 4));
    const token = async (username, password) => (await (await fetch(forum.base + '/api/user/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password })
    })).json()).token;
    const bind = async (auth, body) => {
        const res = await fetch(forum.base + '/api/user/bind-email', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth }, body: JSON.stringify(body)
        });
        return { status: res.status, error: (await res.json().catch(() => ({}))).error || '' };
    };

    const ownerToken = await token('owner', 'owner-password');
    addCode('100000042@qq.com', ownerId, '112233');
    let r = await bind(ownerToken, { email: '100000042@qq.com', emailCode: '112233' });
    assert.equal(r.status, 400);
    assert.match(r.error, /当前密码/);
    r = await bind(ownerToken, { email: '100000042@qq.com', emailCode: '112233', currentPassword: 'wrong-password' });
    assert.equal(r.status, 403);
    assert.equal(db.prepare('SELECT email FROM users WHERE id = ?').get(ownerId).email, '100000041@qq.com');
    r = await bind(ownerToken, { email: '100000042@qq.com', emailCode: '112233', currentPassword: 'owner-password' });
    assert.equal(r.status, 200, r.error);
    assert.equal(db.prepare('SELECT email FROM users WHERE id = ?').get(ownerId).email, '100000042@qq.com');

    const freshToken = await token('fresh', 'fresh-password');
    addCode('100000043@qq.com', freshId, '445566');
    r = await bind(freshToken, { email: '100000043@qq.com', emailCode: '445566' });
    assert.equal(r.status, 200, r.error);
});

test('工作台简介的排版清单不再放行 iframe、srcdoc、脚本和行内事件', async () => {
    const source = await fs.readFile(path.join(__dirname, '../public/studio-core.js'), 'utf8');
    const start = source.indexOf('const cleanConfig = {', source.indexOf('const renderMarkdownUncached'));
    const config = source.slice(start, source.indexOf('};', start));
    const list = name => (config.match(new RegExp(name + ':\\s*\\[([^\\]]*)\\]')) || [, ''])[1];
    for (const tag of ['iframe', 'script', 'button', 'input']) {
        assert.doesNotMatch(list('ADD_TAGS'), new RegExp(`'${tag}'`));
        assert.match(list('FORBID_TAGS'), new RegExp(`'${tag}'`));
    }
    for (const attr of ['srcdoc', 'onclick', 'sandbox', 'allow']) {
        assert.doesNotMatch(list('ADD_ATTR'), new RegExp(`'${attr}'`));
        assert.match(list('FORBID_ATTR'), new RegExp(`'${attr}'`));
    }
    // 以 <iframe 开头的简介整体放进沙箱。
    assert.match(source, /startsWithBlockHtml = \/\^\\s\*<\([^)]*\biframe\b/);
});

test('被要求更换密码的账号：改好前和访客一样；用绑定邮箱的验证码更换（旧的改密码接口已删）；没绑邮箱的先绑定', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-forced-'));
    const port = await freePort('127.0.0.1');
    const forum = await startForum(dir, port);
    let db;
    t.after(async () => {
        await forum.stop();
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    const secret = (await fs.readFile(path.join(dir, 'jwt-secret'), 'utf8')).trim();
    const addCode = (email, purpose, userId, code) => db.prepare(`INSERT INTO email_verification_codes (email, purpose, user_id, code_hash, expires_at, ip_address)
        VALUES (?, ?, ?, ?, ?, '127.0.0.1')`).run(email, purpose, userId,
        crypto.createHmac('sha256', secret).update(`${email}:${purpose}:${userId}:${code}`).digest('hex'), new Date(Date.now() + 600000).toISOString());
    const { lastInsertRowid: flaggedId } = db.prepare(`INSERT INTO users (username, password_hash, email, email_verified, must_change_password) VALUES ('flagged', ?, '100000051@qq.com', 1, 1)`)
        .run(bcrypt.hashSync('old-secret', 4));
    const call = async (method, url, token, body) => {
        const res = await fetch(forum.base + url, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body && JSON.stringify(body) });
        return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const login = await call('POST', '/api/user/login', null, { username: 'flagged', password: 'old-secret' });
    assert.equal(login.status, 200);
    assert.equal(login.body.must_change_password, true);
    const pending = login.body.token;

    // 改好前和访客一样：需要登录的接口都拒绝，公开列表照常能看。
    const me = await call('GET', '/api/user/me', pending);
    assert.equal(me.status, 403);
    assert.equal(me.body.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal((await call('PUT', '/api/user/bio', pending, { bio: 'x' })).status, 403);
    assert.equal((await call('GET', '/api/cards?limit=1', pending)).status, 200);
    // 只凭旧密码修改的接口已经没有了；已绑邮箱的账号也不能趁机换绑邮箱。
    assert.equal((await call('PUT', '/api/user/password', pending, { currentPassword: 'old-secret', newPassword: 'brand-new-1' })).status, 404);
    addCode('100000052@qq.com', 'bind', flaggedId, '778899');
    assert.equal((await call('POST', '/api/user/bind-email', pending, { email: '100000052@qq.com', emailCode: '778899', currentPassword: 'old-secret' })).status, 403);

    // 用绑定邮箱的验证码更换：标记清除，旧令牌失效，新密码登录不再要求更换。
    addCode('100000051@qq.com', 'reset_password', flaggedId, '135790');
    assert.equal((await call('POST', '/api/user/forgot-password/reset', null, { email: '100000051@qq.com', emailCode: '135790', newPassword: 'brand-new-1' })).status, 200);
    assert.equal(db.prepare('SELECT must_change_password FROM users WHERE id = ?').get(flaggedId).must_change_password, 0);
    assert.equal((await call('GET', '/api/user/me', pending)).status, 401);
    const again = await call('POST', '/api/user/login', null, { username: 'flagged', password: 'brand-new-1' });
    assert.equal(again.status, 200);
    assert.equal(again.body.must_change_password, undefined);
    assert.equal((await call('GET', '/api/user/me', again.body.token)).status, 200);

    // 还没绑邮箱的账号：可以先用这次登录绑定邮箱，绑好后仍要更换密码。
    const { lastInsertRowid: bareId } = db.prepare(`INSERT INTO users (username, password_hash, must_change_password) VALUES ('bare', ?, 1)`)
        .run(bcrypt.hashSync('bare-secret', 4));
    const bare = await call('POST', '/api/user/login', null, { username: 'bare', password: 'bare-secret' });
    assert.equal(bare.body.must_change_password, true);
    addCode('100000053@qq.com', 'bind', bareId, '246802');
    const bound = await call('POST', '/api/user/bind-email', bare.body.token, { email: '100000053@qq.com', emailCode: '246802' });
    assert.equal(bound.status, 200, bound.body.error);
    assert.equal(db.prepare('SELECT must_change_password, email_verified FROM users WHERE id = ?').get(bareId).must_change_password, 1);

    // 全员重新登录时可以顺带要求所有人更换密码。
    const adminLogin = await fetch(forum.base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' }) });
    const cookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const revoke = await fetch(forum.base + '/api/admin/sessions/revoke-all', {
        method: 'POST', headers: { Cookie: cookie, Origin: forum.base, 'Content-Type': 'application/json' }, body: JSON.stringify({ require_password_change: true })
    });
    assert.equal(revoke.status, 200);
    assert.equal(db.prepare('SELECT must_change_password FROM users WHERE id = ?').get(flaggedId).must_change_password, 1);
});

test('正式环境第一次启动新版本时，已有账号都要重设密码；只执行一次', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-onetime-'));
    const port = await freePort('127.0.0.1');
    let forum = await startForum(dir, port);
    let db;
    t.after(async () => {
        await forum.stop();
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    db.prepare(`INSERT INTO users (username, password_hash) VALUES ('before', ?)`).run(bcrypt.hashSync('x-password', 4));
    // 无审核区里的一张卡，和一张正常公开的卡。
    db.prepare(`INSERT INTO character_cards (id, name, review_status) VALUES ('zone-card', '无审核区的卡', 'unreviewed')`).run();
    // 关闭前被审核员暂时下架的无审核区卡；另一张作者自己也隐藏了。都属于一位作者，且是早就公开过的旧卡。
    const { lastInsertRowid: zoneAuthor } = db.prepare(`INSERT INTO users (username, password_hash) VALUES ('zone-author', ?)`).run(bcrypt.hashSync('z-password', 4));
    for (const [id, hidden] of [['held-card', 0], ['hidden-held-card', 1]]) {
        db.prepare(`INSERT INTO character_cards (id, name, review_status, uploader_user_id, created_at) VALUES (?, ?, 'unreviewed', ?, '2026-10-01T08:00:00.000Z')`)
            .run(id, id, zoneAuthor);
        db.prepare(`INSERT INTO card_visibility (card_id, author_hidden, moderation_state, moderation_reason, moderated_at, visibility_version)
            VALUES (?, ?, 'needs_changes', '图片侵权，请替换', '2026-12-01T00:00:00.000Z', 'v-1')`).run(id, hidden);
    }
    db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at) VALUES ('public-card', '公开的卡', 'approved', ?)`).run(new Date().toISOString());
    await forum.stop();
    forum = await startForum(dir, port, { NODE_ENV: 'production' });
    const flag = name => db.prepare('SELECT must_change_password FROM users WHERE username = ?').get(name).must_change_password;
    const status = id => db.prepare('SELECT review_status, rejection_reason FROM character_cards WHERE id = ?').get(id);
    assert.equal(flag('before'), 1);
    assert.ok(db.prepare("SELECT value FROM settings WHERE key = 'forced_password_change_20261221'").get());
    // 无审核区关闭：区里的卡改为退回并写明原因，记下原状态；公开的卡不受影响。
    assert.equal(status('zone-card').review_status, 'rejected');
    assert.match(status('zone-card').rejection_reason, /无审核区已关闭/);
    assert.equal(db.prepare("SELECT review_status FROM character_card_catalog WHERE id = 'zone-card'").get().review_status, 'rejected');
    assert.ok(db.prepare("SELECT 1 FROM closed_unreviewed_cards WHERE card_id = 'zone-card'").get());
    assert.equal(status('public-card').review_status, 'approved');
    // 收尾：下架复核解开（作者自己的隐藏保留），原状态和下架原因都留着；补上已发布的名额记录，不占本周名额。
    assert.equal(db.prepare("SELECT 1 FROM card_visibility WHERE card_id = 'held-card'").get(), undefined);
    const hidden = db.prepare("SELECT author_hidden, moderation_state FROM card_visibility WHERE card_id = 'hidden-held-card'").get();
    assert.deepEqual({ ...hidden }, { author_hidden: 1, moderation_state: null });
    assert.match(status('held-card').rejection_reason, /^无审核区已关闭.*此前下架原因：图片侵权，请替换$/);
    assert.match(db.prepare("SELECT previous_visibility FROM closed_unreviewed_cards WHERE card_id = 'held-card'").get().previous_visibility, /needs_changes/);
    const slots = db.prepare("SELECT card_id, approved, reserved_at FROM card_publication_slots WHERE user_id = ? ORDER BY card_id").all(zoneAuthor);
    assert.deepEqual(slots.map(r => [r.card_id, r.approved]), [['held-card', 1], ['hidden-held-card', 1]]);
    assert.ok(slots.every(r => r.reserved_at < Date.now() / 1000 - 14 * 86400));
    assert.ok(db.prepare("SELECT value FROM settings WHERE key = 'unreviewed_zone_followup_20261221'").get());
    // 作者改完重新送审后，审核员能正常通过，不再被下架复核挡住（以前两边都返回 409）。
    db.prepare("UPDATE character_cards SET review_status = 'pending', reviewed_at = NULL, rejection_reason = NULL WHERE id = 'held-card'").run();
    db.prepare(`INSERT INTO users (username, password_hash, email, email_verified, is_moderator) VALUES ('mod', ?, '100000071@qq.com', 1, 1)`)
        .run(bcrypt.hashSync('m-password', 4));
    const modToken = (await (await fetch(forum.base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'mod', password: 'm-password' }) })).json()).token;
    const review = await fetch(forum.base + '/api/admin/cards/held-card/review', { method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + modToken }, body: JSON.stringify({ status: 'approved' }) });
    assert.equal(review.status, 200, (await review.clone().json().catch(() => ({}))).error);
    assert.equal(status('held-card').review_status, 'approved');
    const zoneList = await fetch(forum.base + '/api/cards?zone=unreviewed&limit=20').then(r => r.json());
    assert.deepEqual((Array.isArray(zoneList) ? zoneList : zoneList.items || []).map(c => c.id), []);
    db.prepare(`INSERT INTO users (username, password_hash) VALUES ('after', ?)`).run(bcrypt.hashSync('y-password', 4));
    db.prepare(`UPDATE character_cards SET review_status = 'unreviewed' WHERE id = 'public-card'`).run();
    await forum.stop();
    forum = await startForum(dir, port, { NODE_ENV: 'production' });
    // 两项都只执行一次。
    assert.equal(flag('after'), 0);
    assert.equal(status('public-card').review_status, 'unreviewed');
});

