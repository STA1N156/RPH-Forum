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

const certification = '/api/user/author-certification';
const answers = { attribution: 0, story: 1, worldbook: 1, recursion: 1, status_ui: 0, ui_snapshot: 0 };
const password = 'fixture-password';

async function forum(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-author-cert-'));
    const host = '127.0.0.1';
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://' + host + ':' + port;
    let server, exited, db;

    async function stop() {
        if (!server) return;
        server.kill();
        await exited;
        server = null;
    }
    async function start() {
        server = spawn(process.execPath, [require.resolve('../server')], {
            env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: password, NODE_PATH: process.env.NODE_PATH || '' },
            stdio: ['ignore', 'ignore', 'pipe']
        });
        let errors = '';
        server.stderr.on('data', chunk => { errors += chunk; });
        exited = once(server, 'exit');
        const deadline = Date.now() + 10000;
        while (!await fetch(base + '/health').then(r => r.ok, () => false)) {
            assert.ok(server.exitCode === null && Date.now() < deadline, 'Fixture startup failed: ' + errors);
            await delay(50);
        }
    }
    t.after(async () => {
        await stop();
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    await start();
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    const hash = bcrypt.hashSync(password, 4);
    function account(username, qq) {
        return db.prepare('INSERT INTO users (username, password_hash, email, email_verified) VALUES (?, ?, ?, 1)')
            .run(username, hash, qq + '@qq.com').lastInsertRowid;
    }
    async function request(method, endpoint, token, data, status = 200) {
        const headers = { 'Content-Type': 'application/json', Origin: base };
        if (token) headers.Authorization = 'Bearer ' + token;
        const response = await fetch(base + endpoint, { method, headers, body: JSON.stringify(data) });
        const body = await response.json();
        assert.equal(response.status, status, method + ' ' + endpoint + ': ' + JSON.stringify(body));
        return body;
    }
    const login = username => request('POST', '/api/user/login', null, { username, password });
    return { base, start, stop, db, account, request, login };
}

test('upload notice supports shared moderator/admin edits without granting other settings access', async t => {
    const { db, base, start, stop, account, login, request } = await forum(t);
    const readerId = account('writer', 100000001);
    const moderatorId = account('reviewer', 100000002);
    db.prepare('UPDATE users SET is_certified_author=1 WHERE id=?').run(readerId);
    db.prepare('UPDATE users SET is_moderator=1 WHERE id=?').run(moderatorId);
    const { token: author } = await login('writer');
    const { token: moderator } = await login('reviewer');
    const view = '/api/author-upload-rules';
    const edit = '/api/moderation/author-upload-rules';
    const load = () => request('GET', view);
    const initial = { revision: 0, content: null };
    const content = { intro: '请标明来源。', title: '自定义标题', rules: '甲。说明\n乙 <b>原样文字</b>' };
    const draft = { revision: 0, content };
    assert.deepEqual(await load(), initial);
    await request('PUT', edit, null, draft, 401);
    await request('PUT', edit, author, draft, 403);
    await request('PUT', '/api/admin/settings', moderator, { announcement_title: 'test' }, 401);
    await request('PUT', edit, moderator, { content: null }, 400);
    for (const invalid of [{ title: ' ' }, { intro: 99 }, { rules: [] }, { rules: 'a'.repeat(12001) }]) {
        await request('PUT', edit, moderator, { revision: 0, content: { ...content, ...invalid } }, 400);
    }
    assert.deepEqual(await load(), initial);
    const first = await request('PUT', edit, moderator,
        { revision: 0, content: { ...content, announcement_title: 'ignored' } });
    assert.deepEqual(first, { revision: 1, content });
    assert.deepEqual(await load(), first);
    await request('PUT', edit, moderator, draft, 409);
    db.prepare('UPDATE users SET is_moderator=0 WHERE id=?').run(moderatorId);
    await request('PUT', edit, moderator, { revision: 1, content: null }, 403);
    await stop();
    await start();
    assert.deepEqual(await load(), first);
    const session = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    });
    assert.equal(session.status, 200);
    const headers = { cookie: session.headers.get('set-cookie').split(';')[0], Origin: base, 'Content-Type': 'application/json' };
    async function publish(revision, content) {
        const result = await fetch(base + edit, { method: 'PUT', headers, body: JSON.stringify({ revision, content }) });
        assert.equal(result.status, 200);
        return result.json();
    }
    const second = await publish(1, { ...content, rules: '管理员修订' });
    assert.equal(second.content.rules, '管理员修订');
    assert.deepEqual(await load(), second);
    await publish(2, null);
    assert.deepEqual(await load(), { revision: 3, content: null });
    const log = db.prepare("SELECT user_type FROM operation_logs WHERE action='update_author_upload_rules' ORDER BY id").all();
    assert.deepEqual(log.map(row => row.user_type), ['user', 'admin', 'admin']);
});

test('historical card submissions certify their authors, including reliable records of deleted works', async t => {
    const { db, start, stop, account, login, request } = await forum(t);
    await stop();
    // Recreate the previous release's schema and insert isolated forms of evidence for each account.
    db.exec('ALTER TABLE users DROP COLUMN is_certified_author');
    const pending = account('pending', 100000001);
    const deletedEntry = account('old-entry', 100000002);
    const deletedLog = account('old-log', 100000003);
    const slot = account('settled-slot', 100000004);
    const publication = account('publication', 100000005);
    const player = account('observer', 100000006);
    const notifiedAuthor = account('notified-author', 100000007);
    const notify = db.prepare('INSERT INTO user_notifications(user_id,type,actor_user_id,card_id) VALUES (?,?,?,?)');
    notify.run(player, 'card_update', notifiedAuthor, 'removed-card');
    notify.run(notifiedAuthor, 'reply', player, 'removed-card');

    db.prepare("INSERT INTO character_cards(id, name, uploader_user_id, review_status) VALUES ('waiting', '待审旧卡', ?, 'pending')").run(pending);
    db.prepare("INSERT INTO card_submissions(card_id,user_id,submitted_at) VALUES ('deleted-entry',?,unixepoch())").run(deletedEntry);
    const log = db.prepare("INSERT INTO operation_logs(user_type,user_id,action,target_type,target_id) VALUES ('user',?,?,?,?)");
    log.run(deletedLog, 'upload_pending', 'card', 'deleted-log');
    db.prepare("INSERT INTO card_publication_slots(card_id,user_id,approved) VALUES ('deleted-slot',?,1)").run(slot);
    db.prepare("INSERT INTO recommendation_publications(card_id,author_id,first_at) VALUES ('deleted-publication',?,unixepoch())").run(publication);
    log.run(player, 'download', 'card', 'waiting');
    log.run(player, 'moderator_approve_card', 'card', 'deleted-log');
    log.run(player, 'upload_pending', 'ui_template', 'template-only');
    await start();
    for (const name of ['pending', 'old-entry', 'old-log', 'settled-slot', 'publication', 'notified-author', 'observer']) {
        const expected = name !== 'observer';
        const { token, user } = await login(name);
        assert.equal(user.is_certified_author, expected, name);
        const status = await request('GET', certification, token);
        assert.equal(status.certified, expected, name);
        if (expected) assert.deepEqual(status.questions, []);
    }
});

test('certification gates first publication, survives deletion and restart, and is specific to the account', async t => {
    const { base, start, stop, db, account, login, request } = await forum(t);
    const playerId = account('new-author', 100000001);
    account('second-player', 100000002);
    const { token, user } = await login('new-author');
    const second = await login('second-player');
    assert.equal(user.is_certified_author, false);
    const quota = () => request('GET', '/api/user/card-submission-quota', token);
    const work = { name: '初作', data: { name: '初作', extensions: { rp_hub_watermark: 'rp-hub' } } };
    await request('GET', certification, null, undefined, 401);
    await request('POST', certification, null, { answers }, 401);
    const quiz = await request('GET', certification, token);
    assert.equal(quiz.certified, false);
    assert.deepEqual(quiz.questions.map(q => q.id).sort(), Object.keys(answers).sort());
    for (const q of quiz.questions) {
        assert.deepEqual(Object.keys(q).sort(), ['hint', 'id', 'options', 'prompt', 'topic']);
        assert.ok(q.topic.trim() && q.hint.trim());
        assert.equal(typeof q.prompt, 'string');
        assert.ok(q.prompt.trim() && q.options.length === 2 && q.options.every(o => typeof o === 'string' && o.trim()));
    }

    const passedResults = quiz.questions.map(({ id }) => ({ id, correct: true, correctAnswer: answers[id] }));
    const wrong = { ...answers, recursion: 0 };
    delete wrong.ui_snapshot;
    const failed = await request('POST', certification, token, { answers: wrong }, 422);
    assert.equal(failed.certified, false);
    assert.deepEqual(failed.incorrect, ['recursion', 'ui_snapshot']);
    assert.deepEqual(failed.results, passedResults.map(result => ({
        ...result, correct: !failed.incorrect.includes(result.id)
    })));
    const denied = await request('POST', '/api/cards', token, work, 403);
    assert.equal(denied.code, 'AUTHOR_CERTIFICATION_REQUIRED');
    // Both supported upload formats must check eligibility before parsing a card.
    for (const [contentType, body] of [['application/json', '{'], ['multipart/form-data', 'incomplete']]) {
        const response = await fetch(base + '/api/cards', {
            method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': contentType }, body
        });
        assert.equal(response.status, 403);
        assert.equal((await response.json()).code, 'AUTHOR_CERTIFICATION_REQUIRED');
    }
    assert.equal((await quota()).used, 0);
    assert.equal(db.prepare('SELECT count(*) FROM character_cards WHERE uploader_user_id = ?').pluck().get(playerId), 0);
    assert.equal((await request('GET', '/api/user/me', token)).user.is_certified_author, false);

    for (const result of await Promise.all([1, 2].map(() => request('POST', certification, token, { answers })))) {
        assert.equal(result.certified, true);
        assert.deepEqual(result.results, passedResults);
    }
    const retry = await request('POST', certification, token, { answers: wrong }, 422);
    assert.equal(retry.certified, true);
    assert.deepEqual(retry.results, failed.results);
    assert.equal((await request('GET', '/api/user/me', token)).user.is_certified_author, true);
    assert.equal((await quota()).used, 0);
    const [created] = await request('POST', '/api/cards', token, work);
    assert.equal(created.review_status, 'pending');
    assert.equal((await quota()).used, 1);
    await request('DELETE', '/api/cards/' + created.id, token);
    assert.equal((await quota()).used, 0);
    const otherDenied = await request('POST', '/api/cards', second.token, work, 403);
    assert.equal(otherDenied.code, 'AUTHOR_CERTIFICATION_REQUIRED');
    assert.equal((await request('GET', certification, second.token)).certified, false);
    await stop();
    await start();
    const returning = await login('new-author');
    assert.equal(returning.user.is_certified_author, true);
    assert.deepEqual(await request('GET', certification, returning.token), { certified: true, questions: [] });
    assert.equal((await login('second-player')).user.is_certified_author, false);
    db.prepare("INSERT INTO submission_pauses(user_id,scope,until_ms) VALUES (?,'upload',?)").run(playerId, Date.now() + 3600000);
    const paused = await request('POST', '/api/cards', returning.token, work, 429);
    assert.equal(paused.code, 'CARD_SUBMISSION_PAUSED');
    assert.equal((await request('GET', '/api/user/card-submission-quota', returning.token)).used, 0);
});

test('upload rules stay read-only until loaded, bind plain text and retain failed edits', async () => {
    const vm = require('node:vm');
    const asset = file => fs.readFile(path.join(__dirname, '..', 'public', file), 'utf8');
    const Vue = vm.runInNewContext(await asset('vue.global.js') + '\nVue');
    let load, api, panel;
    const ctx = { Vue: { ...Vue, onMounted: cb => { load = cb; }, onBeforeUnmount() {} },
        AbortController, clearTimeout, setTimeout, fetch: (...args) => api(...args) };
    const component = vm.runInNewContext((await asset('author-upload-rules.js')).replace('export default', 'const component =') + '\ncomponent', ctx);
    const props = Vue.reactive({ canEdit: false, authHeaders: () => ({}) });
    const state = component.setup(props, { expose(p) { panel = Vue.proxyRefs(p); } });
    const render = Vue.compile(component.template, { decodeEntities: s => s, hoistStatic: false });
    function elements() {
        const out = [];
        function visit(node) {
            if (typeof node.type === 'string') out.push(node);
            if (Array.isArray(node.children)) node.children.forEach(visit);
        }
        visit(render(Vue.proxyRefs({ ...props, ...state }), []));
        return out;
    }
    const offline = async () => { throw Error('offline'); };
    api = offline;
    await load();
    assert.equal(panel.ready, false);
    assert.match(state.error.value, /失败/);
    api = async () => Response.json({ revision: 0, content: null });
    await state.request();
    assert.equal(panel.ready, true);
    assert.equal(elements().filter(n => n.type === 'li').length, 10);
    assert.equal(elements().some(n => n.type === 'button'), false);
    props.canEdit = true;
    elements().find(n => n.children === '编辑须知').props.onClick();
    assert.equal(panel.ready, false);
    assert.equal(elements().filter(n => n.type === 'textarea').length, 2);
    state.draft.value.rules = '第一条。示例\n\n第二条。\n<b>文本</b>';
    state.preview.value = true;
    assert.equal(elements().filter(n => n.type === 'li').length, 3);
    assert.equal(elements().some(n => n.type === 'b' || n.props?.innerHTML), false);
    api = offline;
    await state.request(true);
    assert.match(state.error.value, /草稿已保留/);
    assert.equal(state.items.value[2].body, '<b>文本</b>');
    panel.cancelEdit();
    assert.equal(state.discard.value, true);
    panel.cancelEdit();
    assert.equal(panel.ready, true);
    assert.equal(state.items.value.length, 10);
});
