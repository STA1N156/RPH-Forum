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

async function startForum(t, { captureEmail = false } = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-submissions-'));
    const host = '127.0.0.1';
    const listener = net.createServer().listen(0, host);
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));

    const env = { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-only', NODE_PATH: process.env.NODE_PATH || '' };
    const args = [];
    if (captureEmail) {
        env.RESEND_API_KEY = 'fixture-only';
        env.RESEND_FROM = 'test@example.invalid';
        env.MAILBOX = path.join(dir, 'mail.jsonl');
        await fs.writeFile(env.MAILBOX, '');
        const capture = path.join(dir, 'capture-mail.cjs');
        await fs.writeFile(capture, `
            global.fetch = async (url, options) => {
                if (url !== 'https://api.resend.com/emails') throw new Error('Unexpected outbound request');
                require('node:fs').appendFileSync(process.env.MAILBOX, options.body + '\\n');
                return Response.json({});
            };
        `);
        args.push('--require', capture);
    }
    const child = spawn(process.execPath, [...args, require.resolve('../server')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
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
    const emails = async () => (await fs.readFile(env.MAILBOX, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
    return { base, db, request, account, author, moderator, quota, approve, reject, seedPendingCard, checkSlots, emails };
}

test('approval notes go only to the author and survive retries, replacement and deletion', async t => {
    const { base, request, account, author, moderator, seedPendingCard, approve, emails } = await startForum(t, { captureEmail: true });
    const id = 'private-feedback';
    const card = '/api/cards/' + id;
    const review = '/api/admin/cards/' + id + '/review';
    const first = '<b>原稿已通过</b>\n下一版建议补充角色动机。';
    const second = '🌹'.repeat(2000);
    const follower = await account('reader', '100000009@qq.com');
    const approveWithNote = (note, expected) => request('PUT', review, moderator.token,
        { status: 'approved', approval_note: note }, expected);
    const inbox = async token => (await request('GET', '/api/notifications', token)).items;
    const authorNotes = async () => (await inbox(author.token)).filter(item => item.type === 'card_approval_note');
    seedPendingCard(id);
    await request('POST', '/api/authors/' + author.id + '/follow', follower.token);
    await approveWithNote('  ' + first + '\n');
    await approveWithNote(first);
    await approveWithNote('覆盖之前的留言', 409);

    const [notice, ...duplicates] = await authorNotes();
    assert.deepEqual(duplicates, []);
    assert.equal(notice.approval_note, first);
    assert.equal(notice.card_id, id);
    assert.equal(notice.target_name, id);
    assert.deepEqual(notice.actor, { id: null, username: '广场审核', avatar_updated_at: null });
    assert.equal(notice.unread, true);
    const cardNotes = card + '/approval-notes';
    const privateHistory = () => request('GET', cardNotes, author.token).then(r => r.notes);
    const initial = await privateHistory();
    assert.deepEqual(initial.map(n => n.approval_note), [first]);
    assert.ok(Number.isFinite(Date.parse(initial[0].created_at)));
    await request('GET', cardNotes, undefined, undefined, 401);
    for (const other of [moderator, follower]) await request('GET', cardNotes, other.token, undefined, 404);
    await request('POST', '/api/notifications/read', author.token);
    assert.equal((await authorNotes())[0].unread, false);

    const followerInbox = await inbox(follower.token);
    assert.ok(followerInbox.some(item => item.type === 'card_new' && item.card_id === id));
    for (const otherInbox of [followerInbox, await inbox(moderator.token)]) {
        assert.ok(otherInbox.every(item => item.type !== 'card_approval_note' && !item.approval_note));
    }
    for (const endpoint of [card, card + '/comments', '/api/cards?zone=reviewed&sort=newest']) {
        const response = await request('GET', endpoint);
        assert.ok(!JSON.stringify(response).includes('原稿已通过'), endpoint);
    }
    const mail = await emails();
    const authorMail = mail.filter(m => m.to.includes('100000001@qq.com') && m.subject.includes('审核已通过'));
    assert.equal(authorMail.length, 1);
    assert.ok(authorMail[0].text.includes(first));
    assert.ok(authorMail[0].html.includes('&lt;b&gt;原稿已通过&lt;/b&gt;'));
    assert.ok(!authorMail[0].html.includes('<b>原稿已通过</b>'));
    assert.ok(mail.filter(m => !m.to.includes('100000001@qq.com')).every(m => !JSON.stringify(m).includes('原稿已通过')));

    await request('PUT', card, author.token, { ...newCard('修订稿'), reupload_replace: true });
    const [previous] = await authorNotes();
    assert.equal(previous.approval_note, first);
    assert.equal(previous.card_id, id);
    assert.equal(previous.target_name, id);
    await request('GET', '/api/cards/' + previous.card_id, author.token);
    assert.equal((await privateHistory())[0].approval_note, first);

    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-only' })
    });
    assert.equal(login.status, 200);
    const approved = await fetch(base + review, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', origin: base, cookie: login.headers.get('set-cookie').split(';')[0] },
        body: JSON.stringify({ status: 'approved', approval_note: second })
    });
    assert.equal(approved.status, 200);
    assert.deepEqual((await privateHistory()).map(n => n.approval_note), [second, first]);
    await request('DELETE', card, author.token);
    await request('GET', cardNotes, author.token, undefined, 404);
    const history = await authorNotes();
    assert.deepEqual(history.map(item => [item.approval_note, item.target_name, item.card_id, item.actor.id]),
        [[second, '修订稿', null, null], [first, id, null, null]]);

    seedPendingCard('no-note');
    await approve('no-note');
    const plainMail = (await emails()).filter(m => m.to.includes('100000001@qq.com') && m.subject.includes('审核已通过')).at(-1);
    assert.equal(plainMail.text, 'author，你的角色卡「no-note」审核已通过。');
    assert.equal(plainMail.html, '<p>author，你的角色卡「no-note」审核已通过。</p>');
});

test('approval notes are optional and validate recipient and length before publishing', async t => {
    const { db, request, author, moderator, approve, seedPendingCard } = await startForum(t);
    const review = (id, note, expected) => request('PUT', '/api/admin/cards/' + id + '/review', moderator.token,
        { status: 'approved', approval_note: note }, expected);
    seedPendingCard('normal');
    await review('normal', '🌹'.repeat(2001), 400);
    await review('normal', null, 400);
    assert.equal(db.prepare("SELECT review_status FROM character_cards WHERE id = 'normal'").pluck().get(), 'pending');
    await review('normal', '  \n ');
    await review('normal', '新留言', 409);
    db.prepare("INSERT INTO character_cards (id, name, review_status) VALUES ('orphan', '无账号作者', 'pending')").run();
    await review('orphan', '给作者的留言', 400);
    assert.equal(db.prepare("SELECT review_status FROM character_cards WHERE id = 'orphan'").pluck().get(), 'pending');
    await approve('orphan');
    const { items } = await request('GET', '/api/notifications', author.token);
    assert.ok(items.every(item => item.type !== 'card_approval_note'));
});

test('approval notes and publication commit together', async t => {
    const { db, request, author, moderator, seedPendingCard, checkSlots } = await startForum(t);
    seedPendingCard('atomic');
    const credits = () => db.prepare('SELECT download_credits FROM users WHERE id = ?').pluck().get(author.id);
    const before = credits();
    db.exec(`CREATE TRIGGER fail_note BEFORE INSERT ON user_notifications WHEN NEW.type = 'card_approval_note'
        BEGIN SELECT RAISE(ABORT, 'simulate notification write failure'); END`);
    const approve = expected => request('PUT', '/api/admin/cards/atomic/review', moderator.token,
        { status: 'approved', approval_note: '建议补全设定' }, expected);
    await approve(500);
    assert.equal(db.prepare("SELECT review_status FROM character_cards WHERE id = 'atomic'").pluck().get(), 'pending');
    assert.equal(credits(), before);
    await checkSlots(1, 0);
    db.exec('DROP TRIGGER fail_note');
    await approve(200);
    await checkSlots(0, 1);
    const { items } = await request('GET', '/api/notifications', author.token);
    assert.equal(items.filter(n => n.type === 'card_approval_note').length, 1);
});

test('approval notes stay in the card history after the inbox prunes old notifications', async t => {
    const { db, request, author, moderator, seedPendingCard } = await startForum(t);
    seedPendingCard('retention');
    const note = '保留在这张卡上的审核建议';
    await request('PUT', '/api/admin/cards/retention/review', moderator.token, { status: 'approved', approval_note: note });
    const { items: [notice] } = await request('GET', '/api/notifications', author.token);
    assert.equal(notice.approval_note, note);
    const insert = db.prepare("INSERT INTO user_notifications(user_id, type, actor_user_id, card_id) VALUES (?, 'card_new', ?, 'retention')");
    db.transaction(() => {
        for (let i = 0; i < 200; i++) insert.run(author.id, moderator.id);
    })();
    await request('POST', '/api/authors/' + author.id + '/follow', moderator.token);
    assert.equal(db.prepare('SELECT id FROM user_notifications WHERE id = ?').get(notice.id), undefined);
    const { notes } = await request('GET', '/api/cards/retention/approval-notes', author.token);
    assert.deepEqual(notes.map(n => n.approval_note), [note]);
});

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

test('each approved replacement can return the same work to the top of recent updates within a day', async t => {
    const { request, author, approve, reject, checkSlots } = await startForum(t);
    const [card] = await request('POST', '/api/cards', author.token, newCard('长椅'));
    const endpoint = '/api/cards/' + card.id;
    const replace = first_mes => request('PUT', endpoint, author.token, {
        data: { ...newCard(card.name).data, first_mes }, reupload_replace: true
    });
    const releases = () => request('GET', '/api/cards?zone=reviewed&sort=releases&view=list&excerpt=expanded&limit=8');
    await reject(card.id);
    await replace('首次上架前补稿');
    await approve(card.id);
    assert.deepEqual(await releases(), []);

    await replace('早上更新');
    assert.deepEqual(await releases(), []);
    await approve(card.id);
    const [morning] = await releases();
    assert.equal(morning?.id, card.id);

    const [other] = await request('POST', '/api/cards', author.token, newCard('海岸'));
    await approve(other.id);
    await request('PUT', '/api/cards/' + other.id, author.token, {
        data: { ...newCard(other.name).data, first_mes: '另一张卡的更新' }, reupload_replace: true
    });
    await approve(other.id);
    assert.deepEqual((await releases()).map(row => row.id), [other.id, card.id]);

    await replace('晚上更新');
    assert.deepEqual((await releases()).map(row => row.id), [other.id]);
    await reject(card.id);
    assert.deepEqual((await releases()).map(row => row.id), [other.id]);
    const [resubmission] = await replace('晚上修订后重新送审');
    await approve(card.id);
    const evening = await releases();
    assert.deepEqual(evening.map(row => row.id), [card.id, other.id]);
    assert.ok(Date.parse(evening[0].latest_rank_at) > Date.parse(morning.latest_rank_at));
    assert.equal(evening[0].latest_rank_at, resubmission.updated_at);
    await request('PUT', endpoint, author.token, { description: '修改简介' });
    await approve(card.id);
    assert.equal((await releases())[0].latest_rank_at, evening[0].latest_rank_at);
    await checkSlots(0, 2);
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
