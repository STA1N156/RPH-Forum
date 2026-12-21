// 被要求更换密码、又收不到邮件的人，可以输入当前密码换新密码。
// 审核员、12 月 19 日以后换过邮箱或密码的账号仍只认邮箱验证码；后台可以关掉这条路。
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

async function freePort() {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    return port;
}

async function startForum(t, extraEnv = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-renewal-'));
    const port = await freePort();
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: {
            DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: 'fixture-password',
            NODE_PATH: process.env.NODE_PATH || '', ...extraEnv
        },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const exited = once(child, 'exit');
    const base = 'http://127.0.0.1:' + port;
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline, 'Forum failed to start: ' + errors);
        await delay(50);
    }
    const db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    t.after(async () => {
        child.kill();
        await exited;
        db.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const call = async (url, options = {}) => {
        const res = await fetch(base + url, options);
        return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
    };
    const post = (url, body, headers = {}) => call(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    return { base, db, call, post };
}

function addUser(db, username, password, { email = '', moderator = 0, flagged = 1 } = {}) {
    return Number(db.prepare(`
        INSERT INTO users (username, password_hash, email, email_verified, is_moderator, must_change_password)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(username, bcrypt.hashSync(password, 4), email || null, email ? 1 : 0, moderator, flagged).lastInsertRowid);
}

function addLog(db, userId, username, action, createdAt) {
    db.prepare(`INSERT INTO operation_logs (user_type, user_id, username, action, target_type, target_id, created_at)
        VALUES ('user', ?, ?, ?, 'user', ?, ?)`).run(userId, username, action, String(userId), createdAt);
}

test('普通用户用当前密码换新密码：旧登录作废，新密码能登录，后台日志记在账号类', async t => {
    const forum = await startForum(t, { USER_LOGIN_RATE_MAX_PER_NAME: '50', USER_LOGIN_RATE_MAX_PER_IP: '200' });
    const { db, call, post } = forum;
    const readerId = addUser(db, 'reader', 'reader-password', { email: '100000051@qq.com' });
    const renew = body => post('/api/user/password-renewal', body);

    const wrong = await renew({ username: 'reader', currentPassword: 'not-it', newPassword: 'reader-new-1' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, '账号或当前密码不正确');
    const unknown = await renew({ username: 'nobody', currentPassword: 'whatever', newPassword: 'reader-new-1' });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.error, wrong.body.error, '不存在的账号和密码不对，回复一样');
    assert.equal((await renew({ username: 'reader', currentPassword: 'reader-password', newPassword: '12345' })).status, 400);
    const same = await renew({ username: 'reader', currentPassword: 'reader-password', newPassword: 'reader-password' });
    assert.equal(same.status, 400);
    assert.match(same.body.error, /不能和旧密码一样/);

    // 被要求改密码时登录拿到的令牌，换好以后作废。
    const flaggedLogin = await post('/api/user/login', { username: 'reader', password: 'reader-password' });
    assert.equal(flaggedLogin.status, 200);
    assert.equal(flaggedLogin.body.must_change_password, true);
    const oldToken = flaggedLogin.body.token;
    assert.equal((await call('/api/user/me', { headers: { Authorization: 'Bearer ' + oldToken } })).status, 403);

    // 用已验证的邮箱当账号名也行，和登录一样。
    const done = await renew({ username: '100000051@qq.com', currentPassword: 'reader-password', newPassword: 'reader-new-1' });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.success, true);
    assert.equal(db.prepare('SELECT must_change_password FROM users WHERE id = ?').get(readerId).must_change_password, 0);
    assert.equal((await call('/api/user/me', { headers: { Authorization: 'Bearer ' + oldToken } })).status, 401);
    assert.equal((await post('/api/user/login', { username: 'reader', password: 'reader-password' })).status, 401);
    const fresh = await post('/api/user/login', { username: 'reader', password: 'reader-new-1' });
    assert.equal(fresh.status, 200);
    assert.equal(fresh.body.must_change_password, undefined);
    assert.equal((await call('/api/user/me', { headers: { Authorization: 'Bearer ' + fresh.body.token } })).status, 200);

    // 换好以后不能再走这条路（平时改密码仍要邮箱验证码）。
    const again = await renew({ username: 'reader', currentPassword: 'reader-new-1', newPassword: 'reader-new-2' });
    assert.equal(again.status, 400);
    assert.match(again.body.error, /不用更换密码/);

    const log = db.prepare(`SELECT ip_address, details FROM operation_logs WHERE action = 'renew_password_by_old_password' AND user_id = ?`).all(readerId);
    assert.equal(log.length, 1);
    assert.ok(log[0].ip_address);
    assert.deepEqual(JSON.parse(log[0].details), { email_bound: true });

    const adminLogin = await fetch(forum.base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' })
    });
    const adminCookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const accountLogs = await call('/api/admin/logs?category=account&limit=100', { headers: { Cookie: adminCookie } });
    assert.equal(accountLogs.status, 200);
    assert.ok(accountLogs.body.logs.some(row => row.action === 'renew_password_by_old_password' && row.username === 'reader'));
});

test('审核员、事件期间换过邮箱或密码的账号只能用邮箱验证码；事件前改过的不受影响', async t => {
    const { db, post } = await startForum(t, { USER_LOGIN_RATE_MAX_PER_NAME: '50', USER_LOGIN_RATE_MAX_PER_IP: '200' });
    const renew = (username, currentPassword) => post('/api/user/password-renewal', { username, currentPassword, newPassword: currentPassword + '-new' });

    addUser(db, 'mod', 'mod-password', { email: '100000052@qq.com', moderator: 1 });
    const mod = await renew('mod', 'mod-password');
    assert.equal(mod.status, 403);
    assert.equal(mod.body.code, 'OLD_PASSWORD_RENEWAL_DENIED');
    assert.match(mod.body.error, /审核员/);
    // 密码不对时不透露账号是不是审核员。
    assert.equal((await renew('mod', 'wrong-password')).status, 401);

    const reboundId = addUser(db, 'rebound', 'rebound-password', { email: '100000053@qq.com' });
    addLog(db, reboundId, 'rebound', 'bind_email', '2026-12-20T16:30:00.000Z');
    const rebound = await renew('rebound', 'rebound-password');
    assert.equal(rebound.status, 403);
    assert.equal(rebound.body.code, 'OLD_PASSWORD_RENEWAL_DENIED');
    assert.match(rebound.body.error, /12 月 19 日以后换过邮箱或密码/);

    // 日志里老格式的时间（没有 T 和 Z）也要认出来。
    const resetId = addUser(db, 'reset', 'reset-password', { email: '100000054@qq.com' });
    addLog(db, resetId, 'reset', 'reset_password_by_email', '2026-12-19 10:15:00');
    assert.equal((await renew('reset', 'reset-password')).status, 403);

    const olderId = addUser(db, 'older', 'older-password', { email: '100000055@qq.com' });
    addLog(db, olderId, 'older', 'bind_email', '2026-12-01T08:00:00.000Z');
    addLog(db, olderId, 'older', 'login', '2026-12-20T16:30:00.000Z');
    assert.equal((await renew('older', 'older-password')).status, 200);

    // 没绑邮箱的账号也能换；换好后照常要先绑邮箱才能进广场。
    addUser(db, 'unbound', 'unbound-password');
    assert.equal((await renew('unbound', 'unbound-password')).status, 200);
    const unboundLogin = await post('/api/user/login', { username: 'unbound', password: 'unbound-password-new' });
    assert.equal(unboundLogin.status, 200);
    assert.equal(unboundLogin.body.user.requires_email_binding, true);

    addUser(db, 'banned', 'banned-password', { email: '100000056@qq.com' });
    db.prepare(`UPDATE users SET is_banned = 1 WHERE username = 'banned'`).run();
    assert.equal((await renew('banned', 'banned-password')).status, 403);
});

test('和登录共用一份尝试次数，猜不出更多机会', async t => {
    const { db, post } = await startForum(t, { USER_LOGIN_RATE_MAX_PER_NAME: '3', USER_LOGIN_RATE_MAX_PER_IP: '200' });
    addUser(db, 'target', 'target-password', { email: '100000057@qq.com' });
    for (let i = 0; i < 3; i++) {
        assert.equal((await post('/api/user/password-renewal', { username: 'target', currentPassword: 'guess-' + i, newPassword: 'whatever-1' })).status, 401);
    }
    assert.equal((await post('/api/user/password-renewal', { username: 'target', currentPassword: 'target-password', newPassword: 'whatever-1' })).status, 429);
    assert.equal((await post('/api/user/login', { username: 'target', password: 'target-password' })).status, 429);
});

test('后台能关掉这条路，工作台读到的公开设置跟着变', async t => {
    const forum = await startForum(t, { USER_LOGIN_RATE_MAX_PER_NAME: '50', USER_LOGIN_RATE_MAX_PER_IP: '200' });
    const { db, call, post } = forum;
    addUser(db, 'reader', 'reader-password', { email: '100000058@qq.com' });
    assert.equal((await call('/api/settings')).body.old_password_renewal, 'true');

    const adminLogin = await fetch(forum.base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' })
    });
    const adminCookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const adminPut = value => call('/api/admin/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: adminCookie, Origin: forum.base },
        body: JSON.stringify({ old_password_renewal: value })
    });
    assert.equal((await adminPut(false)).status, 200);
    assert.equal((await call('/api/settings')).body.old_password_renewal, 'false');
    assert.equal((await call('/api/admin/settings', { headers: { Cookie: adminCookie } })).body.old_password_renewal, 'false');
    const off = await post('/api/user/password-renewal', { username: 'reader', currentPassword: 'reader-password', newPassword: 'reader-new-1' });
    assert.equal(off.status, 403);
    assert.equal(off.body.code, 'OLD_PASSWORD_RENEWAL_OFF');

    // 普通用户改不了这个开关。
    const user = await post('/api/user/login', { username: 'reader', password: 'reader-password' });
    assert.equal((await call('/api/admin/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + user.body.token },
        body: JSON.stringify({ old_password_renewal: 'true' })
    })).status, 401);

    assert.equal((await adminPut('yes please')).status, 200);
    assert.equal((await call('/api/settings')).body.old_password_renewal, 'false', '不认识的值当作关');
    assert.equal((await adminPut('true')).status, 200);
    assert.equal((await post('/api/user/password-renewal', { username: 'reader', currentPassword: 'reader-password', newPassword: 'reader-new-1' })).status, 200);
});
