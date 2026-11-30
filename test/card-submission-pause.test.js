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

async function startForum(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-submissions-'));
    const host = '127.0.0.1';
    const listener = net.createServer().listen(0, host);
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));

    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port) },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const exited = once(child, 'exit');
    let db;
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const base = 'http://' + host + ':' + port;
    const startupDeadline = Date.now() + 10_000;
    while (true) {
        if (child.exitCode !== null) throw new Error('Forum startup failed: ' + errors);
        if (await fetch(base + '/health').then(r => r.ok, () => false)) break;
        if (Date.now() >= startupDeadline) throw new Error('Forum startup timed out: ' + errors);
        await delay(100);
    }
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    async function request(method, endpoint, token, data, expected = 200) {
        const headers = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        const response = await fetch(base + endpoint, { method, headers, body: JSON.stringify(data) });
        const body = await response.json();
        assert.equal(response.status, expected, method + ' ' + endpoint + ': ' + (body.error || response.status));
        return body;
    }
    return { db, request };
}

test('a moderation pause applies to new cards and all resubmissions by the same author', async t => {
    const { db, request } = await startForum(t);
    const password = 'fixture-password';
    const passwordHash = bcrypt.hashSync(password, 4);
    async function account(username, email, isModerator = false) {
        const { lastInsertRowid: id } = db.prepare(`
            INSERT INTO users (username, password_hash, email, email_verified, is_moderator)
            VALUES (?, ?, ?, 1, ?)
        `).run(username, passwordHash, email, Number(isModerator));
        const { token } = await request('POST', '/api/user/login', null, { username, password });
        return { id, token };
    }
    const author = await account('author', '100000001@qq.com');
    const other = await account('other', '100000002@qq.com');
    const moderator = await account('reviewer', '100000003@qq.com', true);
    const quota = () => request('GET', '/api/user/card-submission-quota', author.token);
    const review = pauseHours => request('PUT', '/api/admin/cards/revision/review', moderator.token, {
        status: 'rejected', reason: '请补充角色设定后再重新提交。', pause_hours: pauseHours
    });
    const newCard = name => ({ name, data: { name, extensions: { rp_hub_watermark: 'rp-hub' } } });

    // Existing submissions are fixtures so the per-minute upload limit never masks the moderation result.
    for (const [id, status] of [['revision', 'pending'], ['published', 'approved'], ['queued', 'pending']]) {
        db.prepare('INSERT INTO character_cards (id, uploader_user_id, name, review_status) VALUES (?, ?, ?, ?)')
            .run(id, author.id, id, status);
    }
    for (const id of ['revision', 'queued']) {
        db.prepare("INSERT INTO card_submissions (card_id, user_id, submitted_at) VALUES (?, ?, unixepoch('now'))")
            .run(id, author.id);
    }
    await review(0);
    assert.equal((await quota()).upload_paused_until, null);
    const correction = { description: '修订了世界书' };
    await request('PUT', '/api/cards/revision', author.token, correction);

    await review(4);
    const pause = await quota();
    assert.ok(pause.upload_paused_until > Date.now());
    assert.equal(pause.used, 2);
    const cards = () => db.prepare(`SELECT id, review_status, rejection_reason, reviewed_at, data, data_hash,
        name, description, creator_notes, avatar_url, latest_rank_at, updated_at FROM character_cards WHERE uploader_user_id = ? ORDER BY id`)
        .all(author.id);
    const before = cards();
    const replacement = { ...newCard('新版'), reupload_replace: true };
    for (const [method, endpoint, data] of [
        ['POST', '/api/cards', newCard('新作')],
        ['PUT', '/api/cards/revision', correction],
        ['PUT', '/api/cards/published', { creator_notes: '更新作者备注' }],
        ['PUT', '/api/cards/published', replacement],
        ['PUT', '/api/cards/queued', replacement]
    ]) {
        const denied = await request(method, endpoint, author.token, data, 429);
        assert.equal(denied.code, 'CARD_SUBMISSION_PAUSED');
        assert.equal(denied.quota.upload_paused_until, pause.upload_paused_until);
    }
    assert.deepEqual(cards(), before);
    assert.equal((await quota()).used, 2);
    await request('POST', '/api/cards', other.token, newCard('其他作者的新作'));
    const approval = await request('PUT', '/api/admin/cards/queued/review', moderator.token, { status: 'approved' });
    assert.equal(approval.card.review_status, 'approved');
    assert.equal((await quota()).upload_paused_until, pause.upload_paused_until);

    // Move only this fixture's deadline into the past, leaving the same session and weekly ledger in place.
    db.prepare("UPDATE submission_pauses SET until_ms = ? WHERE user_id = ? AND scope = 'upload'").run(Date.now() - 1, author.id);
    const [created] = await request('POST', '/api/cards', author.token, newCard('新作'));
    assert.equal(created.review_status, 'pending');
    const full = await quota();
    assert.equal(full.upload_paused_until, null);
    assert.equal(full.used, full.limit);
    const [resubmitted] = await request('PUT', '/api/cards/revision', author.token, correction);
    assert.equal(resubmitted.review_status, 'pending');
    const [updated] = await request('PUT', '/api/cards/published', author.token, replacement);
    assert.equal(updated.review_status, 'pending');
    assert.equal((await quota()).used, full.limit);
});
