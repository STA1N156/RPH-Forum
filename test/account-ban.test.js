// 封禁账号：只有管理员能封能解。封了以后所有设备下线，用过的浏览器里当游客、另注册都不行；解封后自动恢复。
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

const PASSWORD = 'fixture-password';

async function startForum(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-ban-'));
    const host = '127.0.0.1';
    const listener = net.createServer().listen(0, host);
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));
    const env = { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-only', NODE_PATH: process.env.NODE_PATH || '' };
    const base = 'http://' + host + ':' + port;
    let child, exited, db;
    async function launch() {
        child = spawn(process.execPath, [require.resolve('../server')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
        let errors = '';
        child.stderr.on('data', chunk => { errors += chunk; });
        exited = once(child, 'exit');
        const deadline = Date.now() + 15_000;
        while (!await fetch(base + '/health').then(r => r.ok, () => false)) {
            if (child.exitCode !== null || Date.now() >= deadline) throw new Error('广场没有起来：' + errors);
            await delay(100);
        }
    }
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    await launch();
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    const hash = bcrypt.hashSync(PASSWORD, 4);
    const addUser = (name, number, moderator = 0) => db.prepare(`INSERT INTO users (username, password_hash, email, email_verified, is_moderator, is_certified_author)
        VALUES (?, ?, ?, 1, ?, 1)`).run(name, hash, number + '@qq.com', moderator).lastInsertRowid;

    // 一个浏览器：记得住 cookie，也记得住登录令牌。
    function browser() {
        const jar = new Map();
        const self = {
            jar, token: '',
            async send(method, url, { body, page = false, token = self.token } = {}) {
                const headers = { Accept: page ? 'text/html' : '*/*', Cookie: [...jar].map(pair => pair.join('=')).join('; ') };
                if (token) headers.Authorization = 'Bearer ' + token;
                if (method !== 'GET') Object.assign(headers, { 'Content-Type': 'application/json', Origin: base });
                const res = await fetch(base + url, { method, headers, body: body && JSON.stringify(body), redirect: 'manual' });
                for (const line of res.headers.getSetCookie()) {
                    const [, name, value] = line.match(/^([^=]+)=([^;]*)/);
                    if (/expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(name);
                    else jar.set(name, value);
                }
                const text = await res.text();
                let data = null;
                try { data = JSON.parse(text); } catch { /* 网页 */ }
                return { status: res.status, body: data, text, headers: res.headers };
            },
            get: (url, options) => self.send('GET', url, options),
            open: url => self.send('GET', url, { page: true, token: '' }),
            async login(username, password = PASSWORD) {
                const result = await self.send('POST', '/api/user/login', { body: { username, password }, token: '' });
                if (result.status === 200) self.token = result.body.token;
                return result;
            }
        };
        return self;
    }
    const admin = browser();
    assert.equal((await admin.send('POST', '/api/auth/login', { body: { password: 'fixture-only' } })).status, 200);
    const ban = (id, reason = '', banned = true, who = admin) => who.send('PUT', '/api/admin/users/' + id + '/ban', { body: { banned, reason } });
    return { base, db, env, addUser, browser, admin, ban, restart: async () => { child.kill(); await exited; await launch(); } };
}

test('封禁后这个账号和它用过的浏览器都进不了广场，解封后自动恢复', async t => {
    const { db, addUser, browser, ban } = await startForum(t);
    const id = addUser('bad', 100000001);
    addUser('friend', 100000002);
    const home = browser(), phone = browser(), stranger = browser(), friend = browser();
    assert.equal((await home.login('bad')).status, 200);
    assert.equal((await phone.login('bad')).status, 200);
    assert.equal((await friend.login('friend')).status, 200);
    assert.equal((await home.get('/api/user/me')).status, 200);

    assert.equal((await ban(id, '上传恶意脚本<b>盗号</b>')).status, 200);

    // 还开着的页面：下一个请求就说明是封禁，不再是含糊的「登录失效」；不要求登录的接口也一样。
    const me = await home.get('/api/user/me');
    assert.equal(me.status, 403);
    assert.deepEqual(me.body, { error: '账号已被封禁：上传恶意脚本<b>盗号</b>', code: 'USER_BANNED' });
    assert.equal((await phone.get('/api/cards?limit=1')).body.code, 'USER_BANNED');

    // 之后在这个浏览器里退出登录、当游客、另注册、换别的账号登录，都只有说明页。
    home.token = '';
    for (const url of ['/', '/index.html', '/studio.html', '/author/1', '/card/x', '/events/typhon.html', '/recommendation-rules.html', '/STUDIO.html', '/image-relay/x']) {
        const page = await home.open(url);
        assert.equal(page.status, 403, url);
        assert.match(page.text, /账号已被封禁/, url);
        assert.match(page.headers.get('cache-control'), /no-store/);
    }
    const notice = (await home.open('/')).text;
    assert.match(notice, /「bad」/);
    // 原因里的尖括号只当文字显示。
    assert.ok(notice.includes('上传恶意脚本&#60;b&#62;盗号&#60;/b&#62;') && !notice.includes('<b>盗号'));
    assert.equal((await home.get('/api/cards?limit=1')).status, 403);
    assert.equal((await home.get('/API/cards?limit=1')).status, 403);
    assert.equal((await home.send('POST', '/api/user/register', { body: { username: 'bad2', password: 'x'.repeat(8), email: '100000009@qq.com', emailCode: '1' } })).body.code, 'USER_BANNED');
    assert.equal((await home.login('friend')).body.code, 'USER_BANNED');

    // 在新的浏览器里：密码对了才说明原因并留下记号，密码不对什么也不说。
    assert.equal((await stranger.open('/')).status, 200);
    const guess = await stranger.login('bad', 'wrong-password');
    assert.equal(guess.status, 401);
    assert.doesNotMatch(guess.text, /封禁/);
    assert.equal((await stranger.open('/')).status, 200);
    const known = await stranger.login('bad');
    assert.equal(known.status, 403);
    assert.equal(known.body.code, 'USER_BANNED');
    assert.equal((await stranger.open('/')).status, 403);

    // 别人不受影响。被封账号的邮箱还占着，换个名字也注册不了。
    assert.equal((await friend.get('/api/user/me')).status, 200);
    assert.equal((await friend.open('/')).status, 200);
    const taken = await browser().send('POST', '/api/email/send-code', { body: { purpose: 'register', email: '100000001@qq.com' } });
    assert.equal(taken.status >= 400 && taken.status < 500, true);
    assert.equal(db.prepare('SELECT COUNT(*) FROM users WHERE email = ?').pluck().get('100000001@qq.com'), 1);

    // 解封：记号作废，页面自动恢复；登录要重新来一次。
    assert.equal((await ban(id, '', false)).status, 200);
    assert.equal((await home.open('/')).status, 200);
    assert.equal(home.jar.has('rph_banned'), false);
    const back = await stranger.open('/banned');
    assert.deepEqual([back.status, back.headers.get('location')], [302, '/']);
    assert.equal((await phone.get('/api/user/me')).status, 401);
    assert.equal((await phone.login('bad')).status, 200);
    assert.equal((await phone.get('/api/user/me')).status, 200);
});

test('只有管理员能封能解，审核员和作者都不行，也看不到谁被封了', async t => {
    const { db, addUser, browser, admin, ban } = await startForum(t);
    const id = addUser('target', 100000001);
    addUser('reviewer', 100000002, 1);
    const reviewer = browser(), target = browser();
    await reviewer.login('reviewer');
    await target.login('target');
    for (const who of [reviewer, target, browser()]) {
        assert.equal((await ban(id, '不该成功', true, who)).status, 401);
        assert.equal((await who.get('/api/admin/users?banned=1')).status, 401);
    }
    assert.equal(db.prepare('SELECT is_banned FROM users WHERE id = ?').pluck().get(id), 0);
    await ban(id, '测试');
    assert.equal((await ban(id, '', false, reviewer)).status, 401);
    assert.equal(db.prepare('SELECT is_banned FROM users WHERE id = ?').pluck().get(id), 1);

    assert.equal('is_banned' in (await reviewer.get('/api/authors/' + id)).body, false);
    assert.equal((await admin.get('/api/authors/' + id)).body.is_banned, true);
    // 后台能只列被封的，再按名字找。
    const names = async query => (await admin.get('/api/admin/users?' + query)).body.users.map(user => user.username);
    assert.deepEqual(await names('banned=1'), ['target']);
    assert.deepEqual(await names('banned=1&search=review'), []);
    assert.deepEqual(await names('search=review'), ['reviewer']);
    assert.deepEqual(db.prepare("SELECT action FROM operation_logs WHERE action LIKE 'admin_%ban_user' ORDER BY id").pluck().all(), ['admin_ban_user']);
});

test('管理员在登过被封账号的浏览器里照样能进后台解封', async t => {
    const { addUser, browser, ban } = await startForum(t);
    const id = addUser('bad', 100000001);
    const shared = browser();
    await shared.login('bad');
    await ban(id, '测试');
    await shared.get('/api/user/me');
    assert.equal((await shared.open('/')).status, 403);
    // 后台页面、登录和后台接口都开着；登上管理员以后，广场也能看。
    assert.equal((await shared.open('/admin')).status, 200);
    assert.equal((await shared.get('/api/auth/me')).status, 401);
    assert.equal((await shared.send('POST', '/api/auth/login', { body: { password: 'fixture-only' } })).status, 200);
    assert.equal((await shared.open('/')).status, 200);
    // 残留的旧令牌只当作登录失效，页面会自己清掉，不会把管理员转到封禁页。
    assert.equal((await shared.get('/api/user/me')).status, 401);
    assert.equal((await ban(id, '', false, shared)).status, 200);
    assert.equal((await shared.send('POST', '/api/auth/logout')).status, 200);
    shared.token = '';
    shared.jar.delete('rph_admin_token');
    assert.equal((await shared.open('/')).status, 200);
});

test('全员重新登录、重启都不会放走被封的浏览器；以前封的账号升级后也补上', async t => {
    const { db, addUser, browser, admin, ban, restart } = await startForum(t);
    const id = addUser('bad', 100000001), older = addUser('older', 100000002);
    const home = browser(), old = browser();
    await home.login('bad');
    await old.login('older');
    await ban(id, '测试');
    await home.get('/api/user/me');
    // 以前封的账号没有记号。
    db.prepare("UPDATE users SET is_banned = 1, token_version = token_version + 1, ban_mark = NULL WHERE id = ?").run(older);
    assert.equal((await admin.send('POST', '/api/admin/sessions/revoke-all', { body: {} })).status, 200);
    await restart();
    assert.equal((await home.open('/')).status, 403);
    assert.match(db.prepare('SELECT ban_mark FROM users WHERE id = ?').pluck().get(older), /^[0-9a-f]{32}$/);
    assert.equal((await old.login('older')).body.code, 'USER_BANNED');
    assert.equal((await old.open('/')).status, 403);
    // 解封以后又封，没来过的浏览器照样认得出；随便编一个记号不算数。
    assert.equal((await admin.send('POST', '/api/auth/login', { body: { password: 'fixture-only' } })).status, 200);
    assert.equal((await ban(id, '', false)).status, 200);
    assert.equal((await ban(id, '第二次')).status, 200);
    home.token = '';
    assert.match((await home.open('/')).text, /第二次/);
    home.jar.set('rph_banned', 'not-a-real-mark');
    assert.equal((await home.open('/')).status, 200);
    assert.equal(home.jar.has('rph_banned'), false);
});
