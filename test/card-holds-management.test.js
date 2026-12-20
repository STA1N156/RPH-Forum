// 下架管理：被下架的卡、被退回的卡和原无审核区系统下架的卡一起列出，审核员可以按类筛选并直接删除。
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

test('下架管理列出下架、退回和原无审核区的卡，审核员能删退回的卡', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-holds-'));
    const host = '127.0.0.1';
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://' + host + ':' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-password', JWT_SECRET: 'fixture-jwt-secret', NODE_PATH: process.env.NODE_PATH || '' },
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
    db.prepare(`INSERT INTO users (username, password_hash, email, email_verified, is_moderator) VALUES ('mod', ?, '100000091@qq.com', 1, 1)`)
        .run(bcrypt.hashSync('mod-secret', 4));
    const { lastInsertRowid: author } = db.prepare(`INSERT INTO users (username, password_hash) VALUES ('author', ?)`).run(bcrypt.hashSync('a-secret', 4));
    const now = new Date().toISOString();
    const card = (id, status, reason = null) => db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at, rejection_reason, uploader_user_id)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, id, status, status === 'pending' ? null : now, reason, author);
    card('held', 'approved');
    card('revised', 'approved');
    card('returned', 'rejected', '描述不完整');
    card('zone', 'rejected', '无审核区已关闭，这张卡已下架。想继续公开，请编辑后提交正常审核。');
    // 原无审核区的卡改过重新提交，又被审核员退回：退回原因不是系统那句，算作已退回。
    card('zone-returned', 'rejected', '封面不合规');
    card('public', 'approved');
    card('waiting', 'pending');
    db.prepare(`INSERT INTO card_visibility (card_id, author_hidden, moderation_state, moderation_reason, moderated_at, revised_at, visibility_version)
        VALUES ('held', 0, 'needs_changes', '封面问题', ?, NULL, 'v1'), ('revised', 0, 'revised', '崩溃存档', ?, ?, 'v2')`).run(now, now, now);
    db.prepare(`INSERT INTO closed_unreviewed_cards (card_id, closed_at) VALUES ('zone', ?), ('zone-returned', ?)`).run(now, now);

    const token = (await (await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'mod', password: 'mod-secret' }) })).json()).token;
    const list = async (state = '') => {
        const res = await fetch(base + '/api/moderation/card-holds?page=1&limit=20' + (state ? '&state=' + state : ''), { headers: { Authorization: 'Bearer ' + token } });
        assert.equal(res.status, 200);
        return res.json();
    };
    const all = await list();
    assert.deepEqual({ ...all.counts }, { total: 5, needs_changes: 1, revised: 1, rejected: 2, zone: 1 });
    // 原无审核区的卡退回时间最新，也排在最后；要处理的下架卡排在最前。
    db.prepare("UPDATE character_cards SET reviewed_at = ? WHERE id = 'zone'").run(new Date(Date.now() + 60000).toISOString());
    assert.deepEqual((await list()).rows.map(r => r.id), ['revised', 'held', 'returned', 'zone-returned', 'zone']);
    const zone = await list('zone');
    assert.deepEqual(zone.rows.map(r => [r.id, r.zone_closed, r.review_status]), [['zone', 1, 'rejected']]);
    assert.deepEqual((await list('rejected')).rows.map(r => [r.id, r.rejection_reason, r.zone_closed]).sort(),
        [['returned', '描述不完整', 0], ['zone-returned', '封面不合规', 0]]);
    assert.deepEqual((await list('revised')).rows.map(r => r.id), ['revised']);
    const bad = await fetch(base + '/api/moderation/card-holds?state=public', { headers: { Authorization: 'Bearer ' + token } });
    assert.equal(bad.status, 400);

    // 审核员直接删掉一张退回的卡。
    const removed = await fetch(base + '/api/cards/returned', { method: 'DELETE', headers: { Authorization: 'Bearer ' + token } });
    assert.equal(removed.status, 200);
    assert.equal(db.prepare("SELECT 1 FROM character_cards WHERE id = 'returned'").get(), undefined);
    assert.equal((await list()).counts.rejected, 1);
});
