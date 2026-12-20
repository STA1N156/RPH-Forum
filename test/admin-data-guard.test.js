// 后台的两道防线：设置接口不发密钥原文；导出、导入整个数据库前要再输一次管理员密码。
// 12/20 有人在模板里塞脚本，想借管理员的登录状态读后台密钥；只凭登录状态就能导出、替换整个库也是同一类风险。
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const Database = require('better-sqlite3');

test('设置接口不发密钥，导出导入要再输管理员密码', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-guard-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: '管理员-fixture', JWT_SECRET: 'fixture-jwt-secret', NODE_PATH: process.env.NODE_PATH || '' },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const exited = once(child, 'exit');
    t.after(async () => {
        if (child.exitCode === null) child.kill();
        await exited;
        await fs.rm(dir, { recursive: true, force: true });
    });
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline, 'Forum failed to start: ' + errors);
        await delay(50);
    }
    const dbPath = path.join(dir, 'forum.db');
    let db = new Database(dbPath, { fileMustExist: true });
    const put = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of [['resend_api_key', 're_secret_value'], ['newapi_admin_token', 'newapi-secret-value'],
        ['turnstile_secret_key', 'turnstile-secret-value'], ['some_future_secret', 'future-secret-value'],
        ['site_name', '万相广场'], ['plaza_showcase', '{"pins":[]}']]) put.run(key, value);
    db.close();

    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: '管理员-fixture' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const admin = (extra = {}) => ({ Cookie: cookie, Origin: base, ...extra });

    // 设置接口只给后台页面要用的几项，密钥一项都不给。
    const settings = await (await fetch(base + '/api/admin/settings', { headers: admin() })).json();
    assert.equal(settings.site_name, '万相广场');
    assert.equal(settings.plaza_showcase, '{"pins":[]}');
    assert.equal(settings.referer_image_hosts, 'img.typhoon8191.uk');
    const body = JSON.stringify(settings);
    for (const secret of ['re_secret_value', 'newapi-secret-value', 'turnstile-secret-value', 'future-secret-value']) {
        assert.ok(!body.includes(secret), secret);
    }

    // 导出：没密码、密码错都不行；密码对才生成下载，并记进操作日志。
    const exportToken = password => fetch(base + '/api/admin/export-token', {
        method: 'POST', headers: admin({ 'Content-Type': 'application/json' }), body: JSON.stringify(password === undefined ? {} : { password })
    });
    assert.equal((await exportToken()).status, 403);
    assert.equal((await exportToken('wrong-password')).status, 403);
    const prepared = await exportToken('管理员-fixture');
    assert.equal(prepared.status, 200);
    assert.match((await prepared.json()).filename, /\.db$/);

    // 给备份脚本用的直接导出：要在请求头里带编码后的密码。
    assert.equal((await fetch(base + '/api/admin/export', { headers: admin() })).status, 403);
    const direct = await fetch(base + '/api/admin/export', { headers: admin({ 'X-Admin-Password': encodeURIComponent('管理员-fixture') }) });
    assert.equal(direct.status, 200);
    const snapshot = Buffer.from(await direct.arrayBuffer());
    assert.equal(snapshot.toString('ascii', 0, 15), 'SQLite format 3');

    // 导入：没密码直接拒绝，库不变。
    const before = (await fs.stat(dbPath)).size;
    const refused = await fetch(base + '/api/admin/import', {
        method: 'POST', headers: admin({ 'Content-Type': 'application/octet-stream' }), body: snapshot
    });
    assert.equal(refused.status, 403);
    db = new Database(dbPath, { readonly: true });
    const logged = db.prepare("SELECT action, details FROM operation_logs WHERE action = 'admin_export_database' ORDER BY id").all();
    assert.equal(logged.length, 2);
    assert.match(logged[1].details, /"direct":true/);
    db.close();
    assert.ok((await fs.stat(dbPath)).size >= before);

    // 密码对就导入；服务随后重启，新库里记着这次导入。
    const imported = await fetch(base + '/api/admin/import', {
        method: 'POST', headers: admin({ 'Content-Type': 'application/octet-stream', 'X-Admin-Password': encodeURIComponent('管理员-fixture') }), body: snapshot
    });
    assert.equal(imported.status, 200);
    await exited;
    db = new Database(dbPath, { readonly: true });
    const record = db.prepare("SELECT username, details FROM operation_logs WHERE action = 'admin_import_database'").get();
    db.close();
    assert.ok(record, 'import recorded');
    assert.match(record.details, /"backup":"forum-pre-import-\d+\.db\.bak"/);
});
