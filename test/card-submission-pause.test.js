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
const { readCardPng } = require('../public/card-file');
const { CARD_DETAIL_PREVIEW_VERSION } = require('../card-detail-preview');

const newCard = name => ({ name, data: { name, extensions: { rp_hub_watermark: 'rp-hub' } } });

async function startForum(t, { captureEmail = false, slowPreview = false } = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-submissions-'));
    const host = '127.0.0.1';
    const listener = net.createServer().listen(0, host);
    await once(listener, 'listening');
    const { port } = listener.address();
    await new Promise(resolve => listener.close(resolve));

    const env = { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-only', NODE_PATH: process.env.NODE_PATH || '' };
    const args = [];
    const previewStarted = path.join(dir, 'preview-started');
    if (slowPreview) {
        // Block only the fixture's renderer. Use a marker so the health probe cannot race startup.
        const preload = path.join(dir, 'slow-preview.cjs');
        await fs.writeFile(preload, `
            const opening = require(${JSON.stringify(require.resolve('../public/card-opening-preview'))});
            const render = opening.render;
            opening.render = function (raw, options) {
                if ((raw.data || raw).first_mes === 'slow preview fixture') {
                    require('node:fs').appendFileSync(${JSON.stringify(previewStarted)}, 'started');
                    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6000);
                }
                return render(raw, options);
            };
        `);
        env.NODE_OPTIONS = '--require=' + JSON.stringify(preload);
    }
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
    const base = 'http://' + host + ':' + port;
    let child, exited, db;
    async function launch() {
        child = spawn(process.execPath, [...args, require.resolve('../server')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
        let errors = '';
        child.stderr.on('data', chunk => { errors += chunk; });
        exited = once(child, 'exit');
        const startupDeadline = Date.now() + 10_000;
        while (true) {
            if (child.exitCode !== null) throw new Error('Forum startup failed: ' + errors);
            if (await fetch(base + '/health').then(r => r.ok, () => false)) break;
            if (Date.now() >= startupDeadline) throw new Error('Forum startup timed out: ' + errors);
            await delay(100);
        }
    }
    async function restart() {
        child.kill();
        await exited;
        await launch();
    }
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    await launch();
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
    const review = async (id, decision) => {
        const { card_version } = await request('GET', '/api/cards/' + id, moderator.token);
        return request('PUT', '/api/admin/cards/' + id + '/review', moderator.token, { card_version, ...decision });
    };
    const approve = id => review(id, { status: 'approved' });
    const reject = (id, pauseHours = 0) => review(id,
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
    return { base, db, request, account, author, moderator, quota, approve, reject, seedPendingCard, checkSlots, emails, previewStarted, restart };
}

async function adminCookie(base) {
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-only' })
    });
    assert.equal(login.status, 200);
    return login.headers.get('set-cookie').split(';')[0];
}

async function waitForSlowPreview(marker) {
    const deadline = Date.now() + 12_000;
    while (!await fs.access(marker).then(() => true, () => false)) {
        assert.ok(Date.now() < deadline, 'The fixture renderer did not start');
        await delay(10);
    }
}

async function beginSlowEdit(t, expected) {
    const forum = await startForum(t, { slowPreview: true });
    const { author, request, previewStarted } = forum;
    const [card] = await request('POST', '/api/cards', author.token, newCard('海岸'));
    const endpoint = '/api/cards/' + card.id;
    const draft = newCard('海岸修订版');
    draft.data.first_mes = 'slow preview fixture';
    draft.data.extensions.regex_scripts = [{ findRegex: 'fixture', replaceString: 'rendered' }];
    const edit = request('PUT', endpoint, author.token, draft, expected);
    await waitForSlowPreview(previewStarted);
    return { ...forum, card, endpoint, draft, edit };
}

test('a stalled opening cannot block health checks or prevent saving the original card', async t => {
    const { base, request, author, card, db, endpoint, draft, edit } = await beginSlowEdit(t, 200);
    const health = await Promise.race([request('GET', '/health'), edit.then(() => null)]);
    assert.equal(health?.status, 'ok', 'health should respond while the edit is outstanding');
    const [saved] = await edit;
    assert.equal(saved._display.first_mes, '');
    const stored = JSON.parse(db.prepare('SELECT data FROM character_cards WHERE id = ?').get(card.id).data);
    assert.equal(stored.first_mes, draft.data.first_mes);
    assert.deepEqual(stored.extensions.regex_scripts, draft.data.extensions.regex_scripts);
    const detail = await request('GET', endpoint, author.token);
    assert.equal(detail._display.first_mes, '');

    const diagnostics = '/api/admin/diagnostics';
    await request('GET', diagnostics, null, undefined, 401);
    await request('GET', diagnostics, author.token, undefined, 401);
    const response = await fetch(base + diagnostics, { headers: { cookie: await adminCookie(base) } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const report = await response.json();
    assert.ok(report.previews.timeouts >= 1);
    assert.ok(Number.isFinite(report.runtime.eventLoopMaxLagMs));
    const logged = db.prepare("SELECT user_id, target_id, details FROM operation_logs WHERE action='card_preview_skipped'").get();
    assert.equal(logged.user_id, author.id);
    assert.equal(logged.target_id, card.id);
    assert.deepEqual(JSON.parse(logged.details), { operation: 'edit', reason: 'timeout' });
    assert.ok(report.previews.recent.some(item => item.cardId === card.id && item.reason === 'timeout'));
    assert.doesNotMatch(JSON.stringify(report), /海岸|fixture|regex_scripts|findRegex|replaceString|:"rendered"/);

    draft.data.first_mes = 'new fixture';
    const [next] = await request('PUT', endpoint, author.token, draft);
    assert.equal(next._display.first_mes, 'new rendered');
});

test('moderators and admins can page through persisted preview timeouts without private log data', async t => {
    const { base, db, request, author, moderator, card, edit, restart } = await beginSlowEdit(t, 200);
    const [saved] = await edit;
    const endpoint = '/api/moderation/preview-timeouts?offset=';
    await request('GET', endpoint + 0, null, undefined, 401);
    await request('GET', endpoint + 0, author.token, undefined, 403);
    for (const offset of ['-1', '1.5', 'bad']) {
        await request('GET', endpoint + offset, moderator.token, undefined, 400);
    }
    const original = db.prepare("SELECT id, created_at FROM operation_logs WHERE action = 'card_preview_skipped'").get();
    const insert = db.prepare(`INSERT INTO operation_logs
        (user_type, user_id, username, action, target_type, target_id, ip_address, details, created_at)
        VALUES ('user', ?, 'private-user', ?, 'card', ?, '192.0.2.1', ?, ?)`);
    const log = (operation, reason = 'timeout', action = 'card_preview_skipped') =>
        insert.run(author.id, action, card.id, JSON.stringify({ operation, reason, note: 'private details' }), original.created_at).lastInsertRowid;
    const rows = [];
    for (let i = 0; i < 20; i++) {
        const operation = ['create', 'detail', 'backfill', 'private operation'][i % 4];
        rows.unshift({ id: log(operation), card_id: card.id, name: saved.name, created_at: original.created_at,
            operation: operation === 'private operation' ? 'unknown' : operation });
    }
    log('edit', 'output limit');
    log('edit', 'timeout', 'unrelated');
    const page = await fetch(base + endpoint + 0, { headers: { Authorization: 'Bearer ' + moderator.token } });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await page.json(), { total: 21, rows });

    await restart();
    const last = await fetch(base + endpoint + 20, { headers: { cookie: await adminCookie(base) } });
    assert.equal(last.status, 200);
    assert.equal(last.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await last.json(), {
        total: 21, rows: [{ ...original, card_id: card.id, name: saved.name, operation: 'edit' }]
    });
});

test('an edit awaiting preview cannot overwrite an intervening review', async t => {
    const { request, author, approve, card, endpoint, edit } = await beginSlowEdit(t, 409);
    await approve(card.id);
    await edit;
    const detail = await request('GET', endpoint, author.token);
    assert.equal(detail.name, card.name);
    assert.equal(detail.review_status, 'approved');
});

test('a slow draft preview cannot overwrite a newer draft saved during rendering', async t => {
    const { request, author, approve, previewStarted } = await startForum(t, { slowPreview: true });
    const [card] = await request('POST', '/api/cards', author.token, newCard('海岸'));
    await approve(card.id);
    const endpoint = '/api/cards/' + card.id;
    const [first] = await request('PUT', endpoint, author.token, { description: '初稿' });
    const draft = newCard('先点击保存');
    draft.data.first_mes = 'slow preview fixture';
    draft.data.extensions.regex_scripts = [{ findRegex: 'fixture', replaceString: 'rendered' }];
    const edit = request('PUT', endpoint, author.token, { ...draft, card_version: first.card_version }, 409);
    await waitForSlowPreview(previewStarted);
    const [second] = await request('PUT', endpoint, author.token, { name: '后点击保存', card_version: first.card_version });
    await edit;
    const current = await request('GET', endpoint, author.token);
    assert.equal(current.name, '后点击保存');
    assert.equal(current.card_version, second.card_version);
    assert.equal((await request('GET', endpoint)).name, '海岸');
});

test('a held edit that finishes after a reviewer restores the previous version cannot go live', async t => {
    const { request, author, moderator, approve, previewStarted } = await startForum(t, { slowPreview: true });
    const [card] = await request('POST', '/api/cards', author.token, newCard('海岸'));
    await approve(card.id);
    const hold = '/api/moderation/cards/' + card.id + '/hold';
    const { card: held } = await request('PUT', hold, moderator.token, { action: 'hold', reason: '请调整开场白' });
    const draft = newCard('未经复核的修改');
    draft.data.first_mes = 'slow preview fixture';
    draft.data.extensions.regex_scripts = [{ findRegex: 'fixture', replaceString: 'rendered' }];
    const edit = request('PUT', '/api/cards/' + card.id, author.token, draft, 409);
    await waitForSlowPreview(previewStarted);
    await request('PUT', hold, moderator.token, { action: 'restore', visibility_version: held.visibility_version });
    await edit;
    const detail = await request('GET', '/api/cards/' + card.id);
    assert.equal(detail.name, card.name);
    assert.equal(detail.moderation_state, null);
});

test('visibility survives restart and a moderator can find but not review their own old cards', async t => {
    const { db, request, author, moderator, approve, restart } = await startForum(t);
    const [card] = await request('POST', '/api/cards', author.token, newCard('群岛'));
    await approve(card.id);
    const hold = '/api/moderation/cards/' + card.id + '/hold';
    await request('PUT', hold, moderator.token, { action: 'hold', reason: '封面需要调整' });
    await request('PUT', '/api/cards/' + card.id + '/visibility', author.token, { hidden: true });
    db.prepare('UPDATE users SET is_moderator = 1, is_certified_author = 0 WHERE id = ?').run(author.id);
    await restart();
    const login = await request('POST', '/api/user/login', null, { username: 'author', password: 'fixture-password' });
    assert.deepEqual(await request('GET', '/api/cards?mine=1', login.token), []);
    const [own] = await request('GET', '/api/cards?mine=1&owned=1', login.token);
    assert.equal(own.id, card.id);
    assert.equal(own.moderation_state, 'needs_changes');
    assert.equal(own.author_hidden, 1);
    const [changed] = await request('PUT', '/api/cards/' + card.id, login.token,
        { description: '按下架原因补充说明', card_version: own.card_version });
    assert.equal(changed.moderation_state, 'revised');
    assert.equal(changed.author_hidden, 1);
    await request('PUT', hold, login.token, { action: 'restore', visibility_version: changed.visibility_version }, 403);
    await request('GET', '/api/cards/' + card.id, null, undefined, 404);
});

test('a pending detail read cannot publish a hidden card or overwrite a newer opening', async t => {
    const { db, request, previewStarted } = await startForum(t, { slowPreview: true });
    db.prepare(`INSERT INTO character_cards (id, name, data, review_status, reviewed_at)
        VALUES ('changing', 'changing', ?, 'approved', CURRENT_TIMESTAMP)`).run(JSON.stringify({ first_mes: 'slow preview fixture' }));
    const detail = request('GET', '/api/cards/changing', null, undefined, 404);
    await waitForSlowPreview(previewStarted);
    const fresh = JSON.stringify({ version: CARD_DETAIL_PREVIEW_VERSION, first_mes: 'updated' });
    db.prepare(`UPDATE character_cards SET review_status = 'pending', reviewed_at = NULL, data = ?, detail_preview = ?
        WHERE id = 'changing'`).run(JSON.stringify({ first_mes: 'updated' }), fresh);
    await detail;
    assert.equal(db.prepare("SELECT detail_preview FROM character_cards WHERE id = 'changing'").get().detail_preview, fresh);
});

test('startup backfill isolates slow openings and keeps their fallback through avatar cleanup and restart', async t => {
    const { db, base, request, restart, previewStarted } = await startForum(t, { slowPreview: true });
    const insert = db.prepare("INSERT INTO character_cards (id, name, data, review_status, reviewed_at) VALUES (?, ?, ?, 'approved', CURRENT_TIMESTAMP)");
    const slow = newCard('旧卡').data;
    slow.first_mes = 'slow preview fixture';
    slow.extensions.regex_scripts = [{ findRegex: 'fixture', replaceString: 'rendered' }];
    const avatar = 'data:image/png;base64,AA==';
    insert.run('slow', slow.name, JSON.stringify({ ...slow, avatar }));
    const read = db.prepare('SELECT data, detail_preview FROM character_cards WHERE id = ?');
    const seedControl = id => insert.run(id, id, JSON.stringify({ first_mes: id, avatar }));
    // On each boot a later row witnesses both background jobs reaching it.
    async function verifyPass(id) {
        const deadline = Date.now() + 14_000;
        while (true) {
            const control = read.get(id);
            if (JSON.parse(control.detail_preview)?.first_mes === id && !('avatar' in JSON.parse(control.data))) break;
            assert.ok(Date.now() < deadline, 'Backfill and avatar cleanup did not finish for ' + id);
            await delay(50);
        }
        const saved = read.get('slow');
        const preview = JSON.parse(saved.detail_preview);
        assert.equal(preview.version, CARD_DETAIL_PREVIEW_VERSION);
        assert.equal(preview.first_mes, '');
        assert.deepEqual(JSON.parse(saved.data), slow);
        assert.equal(await fs.readFile(previewStarted, 'utf8'), 'started', 'the slow renderer should run only once');
    }
    seedControl('witness-1');
    await waitForSlowPreview(previewStarted);
    const response = await fetch(base + '/health', { signal: AbortSignal.timeout(1200) });
    assert.equal((await response.json()).status, 'ok');
    assert.equal(read.get('slow').detail_preview, null);
    const detail = await request('GET', '/api/cards/slow');
    assert.equal(detail._display.detail_ready, true);
    assert.equal(detail._display.first_mes, '');
    await verifyPass('witness-1');
    seedControl('witness-2');
    await restart();
    await verifyPass('witness-2');
    const events = db.prepare("SELECT user_id, details FROM operation_logs WHERE action='card_preview_skipped'").all();
    assert.equal(events.length, 1);
    assert.equal(events[0].user_id, null);
    assert.deepEqual(JSON.parse(events[0].details), { operation: 'backfill', reason: 'timeout' });
});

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

    const { card_version } = await request('GET', card, moderator.token);
    const approved = await fetch(base + review, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', origin: base, cookie: await adminCookie(base) },
        body: JSON.stringify({ status: 'approved', approval_note: second, card_version })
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

    // 已公开的作品：新版先存着等审，玩家看到的仍是旧版；新版不占新卡名额。
    await request('PUT', endpoint, author.token, upload(replacement, edits));
    assert.equal(stored().review_status, 'approved');
    assert.equal(stored().avatar_url, first.avatar_url);
    const staged = db.prepare('SELECT status, avatar_url FROM card_revisions WHERE card_id = ?').get(created.id);
    assert.equal(staged.status, 'pending');
    assert.equal(staged.avatar_url, 'data:image/png;base64,' + replacement.toString('base64'));
    await checkSlots(0, 1);
});

test('editing a protected listing replaces its PNG payload across repeated browser downloads', async t => {
    const { base, db, request, author, approve } = await startForum(t);
    const cover = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==', 'base64');
    const card = newCard('夜歌');
    card.data.extensions.rp_hub_protection = { locked: true, code: 'RP-TEST' };
    card.data.creator_notes = '7000+世界书';
    const form = new FormData();
    form.set('metadata', JSON.stringify({ name: card.name, creator_notes: card.data.creator_notes }));
    form.set('card_png', new Blob([buildCardPng(cover, card)], { type: 'image/png' }), 'original.png');
    const [created] = await request('POST', '/api/cards', author.token, form);
    await approve(created.id);
    const endpoint = '/api/cards/' + created.id;
    async function download() {
        const ticket = await request('POST', endpoint + '/download', author.token, { delivery: 'browser' });
        const response = await fetch(base + ticket.download_url);
        assert.equal(response.status, 200);
        return Buffer.from(await response.arrayBuffer());
    }
    const first = await download();
    assert.equal(readCardPng(first).data.creator_notes, '7000+世界书');
    await request('PUT', endpoint, author.token, { creator_notes: '8000+世界书' });
    await approve(created.id);
    const current = JSON.parse(db.prepare('SELECT data FROM character_cards WHERE id = ?').pluck().get(created.id));
    const revised = await download();
    assert.equal(readCardPng(revised).data.creator_notes, '8000+世界书');
    assert.deepEqual(revised, buildCardPng(cover, current));
    assert.equal(revised.includes(Buffer.from('tEXtchara\0')), false);
    assert.deepEqual(await download(), revised);

    // The server starts accepting downloads before its first cache cleanup.
    const cache = path.join(path.dirname(db.name), 'card-download-cache');
    const marker = path.join(cache, '.cache-version');
    let version;
    for (let i = 0; i < 100 && !version; i++) {
        version = await fs.readFile(marker, 'utf8').catch(() => '');
        if (!version) await delay(50);
    }
    assert.ok(version);
    const files = (await fs.readdir(cache)).filter(name => name.startsWith(created.id + '-') && name.endsWith('.' + version + '.png'));
    assert.equal(files.length, 1);
    assert.deepEqual(await fs.readFile(path.join(cache, files[0])), revised);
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
    assert.equal(updated.review_status, 'approved');
    assert.equal(updated.pending_revision.status, 'pending');
    assert.equal((await quota()).used, restored.limit);
});

test('审核员能看到正在生效的冷静期，也能提前解除，解除后马上能投稿', async t => {
    const { base, db, request, account, author, moderator, reject, quota, seedPendingCard } = await startForum(t);
    const other = await account('other', '100000002@qq.com');
    const second = await account('reviewer2', '100000004@qq.com', true);
    const list = async token => (await request('GET', '/api/moderation/submission-pauses', token)).rows;
    const path = (id, scope = 'upload') => '/api/moderation/submission-pauses/' + id + '/' + scope;
    assert.deepEqual(await list(moderator.token), []);

    seedPendingCard('revision');
    await reject('revision', 48);
    const [row, ...rest] = await list(moderator.token);
    assert.deepEqual(rest, []);
    assert.deepEqual([row.user_id, row.username, row.scope, row.reviewer, row.hours, row.card_id, row.card_name, row.reason],
        [author.id, 'author', 'upload', 'reviewer', 48, 'revision', 'revision', '请补充角色设定后再重新提交。']);
    assert.equal(row.until_ms, (await quota()).upload_paused_until);
    assert.equal((await request('GET', '/api/moderation/card-rejections?day=today', moderator.token)).rows[0].paused, 1);

    // 只有审核员和管理员能看、能解除。
    await request('GET', '/api/moderation/submission-pauses', author.token, undefined, 403);
    await request('DELETE', path(author.id), author.token, undefined, 403);
    await request('DELETE', path(author.id), other.token, undefined, 403);
    await request('DELETE', path(author.id), null, undefined, 401);
    await request('DELETE', path(author.id, 'comment'), moderator.token, undefined, 400);
    await request('POST', '/api/cards', author.token, newCard('新作'), 429);

    await request('DELETE', path(author.id), moderator.token);
    assert.deepEqual(await list(moderator.token), []);
    assert.equal((await quota()).upload_paused_until, null);
    assert.equal((await request('GET', '/api/moderation/card-rejections?day=today', moderator.token)).rows[0].paused, 0);
    assert.equal((await request('POST', '/api/cards', author.token, newCard('新作')))[0].review_status, 'pending');
    // 再点一次不会报成功，也不会再发一条消息。
    await request('DELETE', path(author.id), second.token, undefined, 404);
    const notices = (await request('GET', '/api/notifications', author.token)).items.filter(item => item.type === 'upload_resumed');
    assert.equal(notices.length, 1);
    assert.match(notices[0].target_name, /冷静期提前解除/);
    assert.equal(notices[0].unread, true);
    const log = db.prepare("SELECT user_id, username, target_type, target_id, details FROM operation_logs WHERE action = 'lift_submission_pause'").all();
    assert.equal(log.length, 1);
    assert.deepEqual([log[0].user_id, log[0].username, log[0].target_type, log[0].target_id], [moderator.id, 'reviewer', 'user', String(author.id)]);
    assert.deepEqual([JSON.parse(log[0].details).username, JSON.parse(log[0].details).scope], ['author', '投稿']);

    // 先设长的、解除，再设短的：名单上写的是现在这次，不是上一次。
    await request('PUT', '/api/cards/revision', author.token, { description: '改好了' });
    await reject('revision', 5);
    assert.equal((await list(moderator.token))[0].hours, 5);

    // 管理员也能解除。
    const cookie = await adminCookie(base);
    const byAdmin = await fetch(base + path(author.id), { method: 'DELETE', headers: { Cookie: cookie, Origin: base } });
    assert.equal(byAdmin.status, 200);
    assert.deepEqual(await list(moderator.token), []);
});

test('补档暂停也在名单里能解除；审核员不能解自己的，作者删了卡也查得到原因', async t => {
    const { db, request, account, author, moderator, reject, quota } = await startForum(t);
    const second = await account('reviewer2', '100000004@qq.com', true);
    const list = async () => (await request('GET', '/api/moderation/submission-pauses', moderator.token)).rows;
    const path = (id, scope) => '/api/moderation/submission-pauses/' + id + '/' + scope;

    const weekStart = (Date.parse((await quota()).resets_at) - 7 * 86400000) / 1000;
    const { lastInsertRowid: requestId } = db.prepare("INSERT INTO card_submission_requests (user_id, week_start, requested, reason) VALUES (?, ?, 3, '想多传几张')").run(author.id, weekStart);
    await request('PUT', '/api/moderation/submission-requests/' + requestId, moderator.token, { status: 'rejected', reply: '先把退回的改好', pause_hours: 24 });
    const [card] = await request('POST', '/api/cards', author.token, newCard('要删的卡'));
    await reject(card.id, 72);
    await request('DELETE', '/api/cards/' + card.id, author.token);

    const rows = await list();
    assert.deepEqual(rows.map(row => [row.scope, row.hours, row.reason, row.card_id, row.card_name]), [
        ['upload', 72, '请补充角色设定后再重新提交。', null, '要删的卡'],
        ['request', 24, '先把退回的改好', null, null]
    ]);
    // 解除一种，另一种照旧。
    await request('DELETE', path(author.id, 'request'), moderator.token);
    assert.deepEqual((await list()).map(row => row.scope), ['upload']);
    assert.ok((await quota()).upload_paused_until > Date.now());
    assert.equal((await quota()).request_paused_until, null);

    // 兼投稿的审核员被退回时也会进冷静期，要由别人来解。
    db.prepare("INSERT INTO submission_pauses (user_id, scope, until_ms) VALUES (?, 'upload', ?)").run(second.id, Date.now() + 3600000);
    await request('DELETE', path(second.id, 'upload'), second.token, undefined, 403);
    const own = (await list()).find(row => row.user_id === second.id);
    assert.equal(own.reviewer, undefined);
    await request('DELETE', path(second.id, 'upload'), moderator.token);

    // 到期的不列出来，也没有东西可解。
    db.prepare("UPDATE submission_pauses SET until_ms = ? WHERE user_id = ?").run(Date.now() - 1, author.id);
    assert.deepEqual(await list(), []);
    await request('DELETE', path(author.id, 'upload'), moderator.token, undefined, 404);
});

test('each approved replacement can return the same work to the top of recent updates within a day', async t => {
    const { request, author, approve, reject, checkSlots } = await startForum(t);
    const [card] = await request('POST', '/api/cards', author.token, newCard('长椅'));
    const endpoint = '/api/cards/' + card.id;
    const replace = async first_mes => request('PUT', endpoint, author.token, {
        card_version: (await request('GET', endpoint, author.token)).card_version,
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

    // 新版审核期间旧版照常公开，仍按早上的更新时间排着；退回也不影响旧版。
    await replace('晚上更新');
    assert.deepEqual((await releases()).map(row => row.id), [other.id, card.id]);
    await reject(card.id);
    assert.deepEqual((await releases()).map(row => row.id), [other.id, card.id]);
    const [resubmission] = await replace('晚上修订后重新送审');
    await approve(card.id);
    const evening = await releases();
    assert.deepEqual(evening.map(row => row.id), [card.id, other.id]);
    assert.ok(Date.parse(evening[0].latest_rank_at) > Date.parse(morning.latest_rank_at));
    assert.equal(evening[0].latest_rank_at, resubmission.pending_revision.submitted_at);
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
    assert.equal(revision.review_status, 'approved');
    assert.equal(revision.pending_revision.status, 'pending');
    await checkSlots(0, 1);
    await reject(card.id);
    await checkSlots(0, 1);
    await request('PUT', endpoint, author.token, { description: '已修订第二版', card_version: (await request('GET', endpoint, author.token)).card_version });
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
