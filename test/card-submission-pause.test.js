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
const { buildCardPng } = require('../card-png');

const newCard = name => ({ name, data: { name, extensions: { rp_hub_watermark: 'rp-hub' } } });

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
        const multipart = data instanceof FormData;
        const headers = multipart ? {} : { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = 'Bearer ' + token;
        const response = await fetch(base + endpoint, { method, headers, body: multipart ? data : JSON.stringify(data) });
        const body = await response.json();
        const allowed = Array.isArray(expected) ? expected : [expected];
        assert.ok(allowed.includes(response.status), method + ' ' + endpoint + ': ' + response.status + ' ' + (body.error || ''));
        return body;
    }
    const password = 'fixture-password';
    const passwordHash = bcrypt.hashSync(password, 4);
    async function account(username, email, isModerator = false) {
        const { lastInsertRowid: id } = db.prepare(`
            INSERT INTO users (username, password_hash, email, email_verified, is_moderator, is_certified_author)
            VALUES (?, ?, ?, 1, ?, ?)
        `).run(username, passwordHash, email, Number(isModerator), Number(!isModerator));
        const { token } = await request('POST', '/api/user/login', null, { username, password });
        return { id, token };
    }
    const author = await account('author', '100000001@qq.com');
    const moderator = await account('reviewer', '100000003@qq.com', true);
    const quota = () => request('GET', '/api/user/card-submission-quota', author.token);
    const approve = id => request('PUT', '/api/admin/cards/' + id + '/review', moderator.token, { status: 'approved' });
    const reject = (id, pauseHours = 0) => request('PUT', '/api/admin/cards/' + id + '/review', moderator.token,
        { status: 'rejected', reason: '请补充角色设定后再重新提交。', pause_hours: pauseHours });
    function seedPendingCard(id) {
        db.prepare("INSERT INTO character_cards (id, uploader_user_id, name, review_status) VALUES (?, ?, ?, 'pending')")
            .run(id, author.id, id);
        db.prepare("INSERT INTO card_publication_slots (card_id, user_id, reserved_at) VALUES (?, ?, unixepoch('now'))")
            .run(id, author.id);
    }
    async function checkSlots(pending, approved) {
        const slots = await quota();
        assert.deepEqual({ pending: slots.pending, approved: slots.approved, used: slots.used },
            { pending, approved, used: pending + approved });
    }
    return { db, request, account, author, moderator, quota, approve, reject, seedPendingCard, checkSlots };
}

test('PNG submissions preserve review, ownership, watermark and weekly slot rules', async t => {
    const { db, request, account, author, approve, checkSlots } = await startForum(t);
    const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==', 'base64');
    function upload(png, metadata) {
        const form = new FormData();
        form.set('metadata', JSON.stringify(metadata));
        form.set('card_png', new Blob([png], { type: 'image/png' }), 'fixture.png');
        return form;
    }
    const edition = newCard('初版');
    const original = buildCardPng(cover, edition.data);
    const [created] = await request('POST', '/api/cards', author.token, upload(original, { name: edition.name }));
    const endpoint = '/api/cards/' + created.id;
    const stored = () => db.prepare('SELECT avatar_url, review_status, data FROM character_cards WHERE id = ?').get(created.id);
    const first = stored();
    assert.equal(first.avatar_url, 'data:image/png;base64,' + original.toString('base64'));
    assert.equal(first.review_status, 'pending');
    assert.deepEqual(JSON.parse(first.data), edition.data);
    await checkSlots(1, 0);
    await approve(created.id);

    const revision = newCard('修订版');
    const replacement = buildCardPng(cover, revision.data);
    const other = await account('different-author', '100000005@qq.com');
    const edits = { name: revision.name, reupload_replace: true };
    await request('PUT', endpoint, other.token, upload(replacement, edits), 403);
    const unmarked = buildCardPng(cover, { name: '普通图片中的数据' });
    await request('PUT', endpoint, author.token, upload(unmarked, edits), 400);
    await request('PUT', endpoint, author.token, upload(cover, edits), 400);
    assert.equal(stored().review_status, 'approved');
    assert.equal(stored().avatar_url, first.avatar_url);

    await request('PUT', endpoint, author.token, upload(replacement, edits));
    assert.equal(stored().review_status, 'pending');
    assert.equal(stored().avatar_url, 'data:image/png;base64,' + replacement.toString('base64'));
    await checkSlots(0, 1);
});

test('a moderation pause applies to new cards and all resubmissions by the same author', async t => {
    const { db, request, account, author, approve, reject, quota, seedPendingCard } = await startForum(t);
    const other = await account('other', '100000002@qq.com');
    // Existing submissions are fixtures so the per-minute upload limit never masks the moderation result.
    for (const id of ['revision', 'published', 'queued']) seedPendingCard(id);
    await approve('published');
    await reject('revision');
    assert.equal((await quota()).upload_paused_until, null);
    const correction = { description: '修订了世界书' };
    await request('PUT', '/api/cards/revision', author.token, correction);

    await reject('revision', 4);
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
    const approval = await approve('queued');
    assert.equal(approval.card.review_status, 'approved');
    assert.equal((await quota()).upload_paused_until, pause.upload_paused_until);

    // Move only this fixture's deadline into the past, leaving the same session and weekly ledger in place.
    db.prepare("UPDATE submission_pauses SET until_ms = ? WHERE user_id = ? AND scope = 'upload'").run(Date.now() - 1, author.id);
    const restored = await quota();
    assert.equal(restored.upload_paused_until, null);
    assert.equal(restored.used, 2);
    const [resubmitted] = await request('PUT', '/api/cards/revision', author.token, correction);
    assert.equal(resubmitted.review_status, 'pending');
    await reject('revision');
    const [created] = await request('POST', '/api/cards', author.token, newCard('新作'));
    assert.equal(created.review_status, 'pending');
    const [updated] = await request('PUT', '/api/cards/published', author.token, replacement);
    assert.equal(updated.review_status, 'pending');
    assert.equal((await quota()).used, restored.limit);
});

test('a first submission reserves a slot, a rejection releases it, and approval finalizes it', async t => {
    const { request, author, approve, reject, checkSlots } = await startForum(t);
    const [card] = await request('POST', '/api/cards', author.token, newCard('初稿'));
    assert.equal(card.review_status, 'pending');
    await checkSlots(1, 0);
    const endpoint = '/api/cards/' + card.id;
    await request('PUT', endpoint, author.token, { description: '待审中补充设定' });
    await checkSlots(1, 0);
    await reject(card.id);
    await reject(card.id);
    await checkSlots(0, 0);

    await request('PUT', endpoint, author.token, { description: '已补全设定' });
    await checkSlots(1, 0);
    await approve(card.id);
    await checkSlots(0, 1);
    await approve(card.id);
    await checkSlots(0, 1);

    const [revision] = await request('PUT', endpoint, author.token, { ...newCard('第二版'), reupload_replace: true });
    assert.equal(revision.review_status, 'pending');
    await checkSlots(0, 1);
    await reject(card.id);
    await checkSlots(0, 1);
    await request('PUT', endpoint, author.token, { description: '已修订第二版' });
    await approve(card.id);
    await request('DELETE', endpoint, author.token);
    await checkSlots(0, 1);

    const [pending] = await request('POST', '/api/cards', author.token, newCard('撤回的作品'));
    await checkSlots(1, 1);
    await request('DELETE', '/api/cards/' + pending.id, author.token);
    await checkSlots(0, 1);
});

test('with a full quota only cards needing a new reservation wait for an extra slot', async t => {
    const { db, request, author, moderator, approve, reject, seedPendingCard, checkSlots } = await startForum(t);
    const [returned] = await request('POST', '/api/cards', author.token, newCard('待返修的作品'));
    await reject(returned.id);
    for (const id of ['first', 'second', 'third']) seedPendingCard(id);
    await checkSlots(3, 0);
    const endpoint = '/api/cards/' + returned.id;
    const edit = { description: '修订稿' };
    await request('POST', '/api/cards', author.token, newCard('全新作品'), 429);
    await request('PUT', endpoint, author.token, edit, 429);
    assert.equal(db.prepare('SELECT review_status FROM character_cards WHERE id = ?').get(returned.id).review_status, 'rejected');
    await request('PUT', '/api/cards/second', author.token, edit);
    await approve('first');
    await request('PUT', '/api/cards/first', author.token, { ...newCard('换档'), reupload_replace: true });
    await approve('first');
    await checkSlots(2, 1);

    const grant = await request('POST', '/api/user/submission-requests', author.token, { requested: 1, reason: '补档' }, 201);
    await request('PUT', '/api/moderation/submission-requests/' + grant.request.id, moderator.token,
        { status: 'approved', granted: 1 });
    await request('PUT', endpoint, author.token, edit);
    await checkSlots(3, 1);
    await approve(returned.id);
    await checkSlots(2, 2);
});

test('approval and replacement preserve the reservation week; a refunded submission reserves in its new week', async t => {
    const { db, request, author, approve, reject, checkSlots } = await startForum(t);
    const [delayed] = await request('POST', '/api/cards', author.token, newCard('跨周过审'));
    const [returned] = await request('POST', '/api/cards', author.token, newCard('跨周返修'));
    db.prepare("UPDATE card_publication_slots SET reserved_at = unixepoch('now', '-8 days') WHERE user_id = ?").run(author.id);
    await checkSlots(0, 0);
    await approve(delayed.id);
    await request('PUT', '/api/cards/' + delayed.id, author.token, { ...newCard('跨周换档'), reupload_replace: true });
    await approve(delayed.id);
    await checkSlots(0, 0);
    await reject(returned.id);
    await request('PUT', '/api/cards/' + returned.id, author.token, { description: '本周返修' });
    await checkSlots(1, 0);
    await approve(returned.id);
    await checkSlots(0, 1);
});

test('two simultaneous submissions can only take the last available slot once', async t => {
    const { request, author, seedPendingCard, checkSlots } = await startForum(t);
    seedPendingCard('first');
    seedPendingCard('second');
    const results = await Promise.all(['甲', '乙'].map(name =>
        request('POST', '/api/cards', author.token, newCard(name), [200, 429])));
    assert.equal(results.filter(Array.isArray).length, 1);
    assert.equal(results.filter(result => result.code === 'CARD_WEEKLY_QUOTA_FULL').length, 1);
    await checkSlots(3, 0);
});
