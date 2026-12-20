// 后台操作日志：按分类看（模板、提现等以前在筛选里选不到），按人、按 IP 只看一个人的记录。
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

test('操作日志按分类、按人、按 IP 查看', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-logs-'));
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
    db.prepare('DELETE FROM operation_logs').run();
    const add = db.prepare(`INSERT INTO operation_logs (user_type, user_id, username, action, target_type, target_id, ip_address, details)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    const { lastInsertRowid: authorId } = db.prepare("INSERT INTO users (username, password_hash) VALUES ('真名作者', 'x')").run();
    const rows = [
        ['user', 8, '读者八', 'tip_author', 'user', String(authorId), '2.2.2.2', { author: '旧名', cookies: 3 }],
        ['user', 7, '作者七', 'upload_pending', 'card', 'c1', '1.1.1.1', { name: '卡一' }],
        ['user', 7, '作者七', 'upload_ui_template_pending', 'ui_template', 't1', '1.1.1.1', { title: '模板一' }],
        ['user', 7, '作者七', 'newapi_redeem', 'user', '7', '1.1.1.1', { cookies: 120, newapi_user_id: 42, quota_before: 10, quota_after: 130 }],
        ['user', 8, '读者八', 'tip_author', 'user', '7', '2.2.2.2', { author: '作者七', cookies: 5 }],
        ['user', 8, '读者八', 'login', 'user', '8', '2.2.2.2', {}],
        ['user', 9, '审核九', 'card_hold', 'card', 'c1', '3.3.3.3', { name: '卡一', reason: '封面' }],
        ['user', 9, '审核九', 'moderator_approve_ui_template', 'ui_template', 't1', '3.3.3.3', { title: '模板一' }],
        ['user', 9, '审核九', 'approve_card_revision', 'card', 'c1', '3.3.3.3', { name: '卡一' }],
        ['admin', 7, 'admin', 'admin_delete_ui_template_comment', 'ui_template_comment', '5', '4.4.4.4', {}],
        ['user', 8, '读者八', 'newapi_future_refund', 'user', '8', '2.2.2.2', {}],
        ['user', 8, '读者八', 'brand_new_thing', 'user', '8', '2.2.2.2', {}]
    ];
    for (const [type, id, name, action, targetType, targetId, ip, details] of rows) {
        add.run(type, id, name, action, targetType, targetId, ip, JSON.stringify(details));
    }

    const adminLogin = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' })
    });
    const cookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const get = async (pathAndQuery, status = 200) => {
        const res = await fetch(base + pathAndQuery, { headers: { Cookie: cookie } });
        assert.equal(res.status, status, pathAndQuery);
        return res.json();
    };

    // 普通用户看不到。
    assert.equal((await fetch(base + '/api/admin/logs/summary')).status, 401);

    const summary = await get('/api/admin/logs/summary');
    const counts = Object.fromEntries(summary.categories.map(item => [item.key, item.count]));
    // 刚才的管理员登录也记了一条，算在系统与安全里。
    assert.deepEqual(counts, { card: 1, template: 1, review: 3, comment: 1, money: 4, account: 1, system: 1, other: 1 });
    assert.equal(summary.actions.find(item => item.action === 'newapi_future_refund').category, 'money');

    const actionsOf = async query => (await get('/api/admin/logs?' + query)).logs.map(log => log.action).sort();
    assert.deepEqual(await actionsOf('category=template'), ['upload_ui_template_pending']);
    assert.deepEqual(await actionsOf('category=money'), ['newapi_future_refund', 'newapi_redeem', 'tip_author', 'tip_author']);
    // 打赏的「目标」是被打赏的作者：查得到用户就用现在的名字，查不到再用日志里记的作者名。
    const tips = (await get('/api/admin/logs?action=tip_author')).logs.map(log => [log.username, log.target_label]).sort();
    assert.deepEqual(tips, [['读者八', '作者七'], ['读者八', '真名作者']]);
    // 给自己的操作（提现）查不到用户时，目标就是操作人自己。
    assert.equal((await get('/api/admin/logs?action=newapi_redeem')).logs[0].target_label, '作者七');
    assert.deepEqual(await actionsOf('category=review'), ['approve_card_revision', 'card_hold', 'moderator_approve_ui_template']);
    assert.deepEqual(await actionsOf('category=other'), ['brand_new_thing']);
    assert.deepEqual(await actionsOf('category=money&action=tip_author'), ['tip_author', 'tip_author']);
    // 只看某个人：管理员 7 号和用户 7 号不混在一起。
    assert.deepEqual(await actionsOf('user_id=7&user_type=user'), ['newapi_redeem', 'upload_pending', 'upload_ui_template_pending']);
    assert.deepEqual(await actionsOf('user_id=7&user_type=admin'), ['admin_delete_ui_template_comment']);
    assert.deepEqual(await actionsOf('ip=3.3.3.3'), ['approve_card_revision', 'card_hold', 'moderator_approve_ui_template']);
    assert.deepEqual(await actionsOf('ip=3.3.3.3&category=review&search=模板一'), ['moderator_approve_ui_template']);
    await get('/api/admin/logs?category=nonsense', 400);
});
