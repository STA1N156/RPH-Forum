// 起一个空白的真实服务器给测试用：自带建账号和带登录请求的方法，测试结束自动关掉并删除数据。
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

async function startForum(t, settings = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-creator-stats-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: 'fixture-password', NODE_PATH: process.env.NODE_PATH || '', ...settings },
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
    const hash = bcrypt.hashSync('fixture-password', 4);
    let seq = 100000000;
    const user = name => Number(db.prepare('INSERT INTO users (username, password_hash, email, email_verified) VALUES (?, ?, ?, 1)')
        .run(name, hash, ++seq + '@qq.com').lastInsertRowid);
    const tokens = new Map();
    const call = async (method, endpoint, username, data) => {
        const headers = { Origin: base, 'Content-Type': 'application/json' };
        if (username && !tokens.has(username)) {
            const login = await fetch(base + '/api/user/login', { method: 'POST', headers, body: JSON.stringify({ username, password: 'fixture-password' }) }).then(res => res.json());
            tokens.set(username, login.token);
        }
        if (username) headers.Authorization = 'Bearer ' + tokens.get(username);
        const res = await fetch(base + endpoint, { method, headers, body: data && JSON.stringify(data) });
        return { status: res.status, cache: res.headers.get('cache-control'), total: res.headers.get('x-total-count'), free: res.headers.get('x-free-queue-count'), revised: res.headers.get('x-revised-hold-count'), body: await res.json() };
    };
    const read = (endpoint, username) => call('GET', endpoint, username);
    // 管理员的登录放在 cookie 里，和用户的令牌是两套。
    let cookie = '';
    const asAdmin = async (method, endpoint, data) => {
        const headers = { Origin: base, 'Content-Type': 'application/json' };
        if (!cookie) {
            const login = await fetch(base + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify({ username: 'admin', password: 'fixture-password' }) });
            cookie = login.headers.get('set-cookie').split(';')[0];
        }
        const res = await fetch(base + endpoint, { method, headers: { ...headers, Cookie: cookie }, body: data && JSON.stringify(data) });
        return { status: res.status, body: await res.json() };
    };
    return { base, db, user, read, call, asAdmin };
}

module.exports = { startForum };
