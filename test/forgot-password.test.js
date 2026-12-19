// 找回密码分两步：先核对邮箱验证码（不用掉），对上了页面进入「设置新密码」；设新密码时才用掉验证码。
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

const secret = 'fixture-jwt-secret';

test('先核对验证码进入设置新密码，设好后旧密码失效、验证码不能再用', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-forgot-'));
    const host = '127.0.0.1';
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://' + host + ':' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-password', JWT_SECRET: secret, NODE_PATH: process.env.NODE_PATH || '' },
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
    const post = async (endpoint, body, expected) => {
        const res = await fetch(base + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify(body) });
        const data = await res.json();
        assert.equal(res.status, expected, endpoint + ': ' + (data.error || ''));
        return data;
    };
    const email = '100000021@qq.com';
    const { lastInsertRowid: userId } = db.prepare(`INSERT INTO users (username, password_hash, email, email_verified)
        VALUES ('forgetful', ?, ?, 1)`).run(bcrypt.hashSync('old-password', 4), email);
    const code = '246810';
    const hash = crypto.createHmac('sha256', secret).update(`${email}:reset_password:${userId}:${code}`).digest('hex');
    db.prepare(`INSERT INTO email_verification_codes (email, purpose, user_id, code_hash, expires_at, ip_address)
        VALUES (?, 'reset_password', ?, ?, ?, '127.0.0.1')`).run(email, userId, hash, new Date(Date.now() + 600000).toISOString());
    const row = () => db.prepare('SELECT attempts, used_at FROM email_verification_codes WHERE email = ?').get(email);

    // 第一步：输错记一次；输对了只核对、不用掉，可以再核对一次。
    await post('/api/user/forgot-password/verify', { email, emailCode: '135791' }, 400);
    assert.equal(row().attempts, 1);
    const ok = await post('/api/user/forgot-password/verify', { email, emailCode: code }, 200);
    assert.match(ok.email, /\*/);
    assert.equal(row().used_at, null);
    await post('/api/user/forgot-password/verify', { email, emailCode: code }, 200);

    // 第二步：设新密码时才用掉验证码。
    await post('/api/user/forgot-password/reset', { email, emailCode: code, newPassword: 'new-password' }, 200);
    assert.ok(row().used_at);
    await post('/api/user/login', { username: 'forgetful', password: 'old-password' }, 401);
    await post('/api/user/login', { username: email, password: 'new-password' }, 200);
    await post('/api/user/forgot-password/verify', { email, emailCode: code }, 400);
});
