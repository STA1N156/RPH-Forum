// 退回和下架的原因最多 2000 字：写多长存多长，超了要提示，不悄悄截掉；发给作者的邮件按原样分行。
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

test('退回和下架原因最多 2000 字，完整保存，邮件分行', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-review-text-'));
    const mailbox = path.join(dir, 'mail.jsonl'), capture = path.join(dir, 'capture-mail.cjs');
    await fs.writeFile(mailbox, '');
    await fs.writeFile(capture, `global.fetch = async (url, options) => {
        if (url !== 'https://api.resend.com/emails') throw new Error('Unexpected outbound request');
        require('node:fs').appendFileSync(${JSON.stringify(mailbox)}, options.body + '\\n');
        return Response.json({});
    };`);
    const host = '127.0.0.1';
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://' + host + ':' + port;
    const child = spawn(process.execPath, ['--require', capture, require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: 'fixture-password', JWT_SECRET: 'fixture-jwt-secret',
            RESEND_API_KEY: 'fixture-only', RESEND_FROM: 'test@example.invalid', NODE_PATH: process.env.NODE_PATH || '' },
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
    const user = db.prepare('INSERT INTO users (username, password_hash, email, email_verified, is_moderator) VALUES (?, ?, ?, 1, ?)');
    user.run('mod', bcrypt.hashSync('mod-secret', 4), '100000091@qq.com', 1);
    const author = user.run('author', bcrypt.hashSync('a-secret', 4), '100000092@qq.com', 0).lastInsertRowid;
    const card = (id, status) => db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at, uploader_user_id)
        VALUES (?, ?, ?, ?, ?)`).run(id, id, status, status === 'pending' ? null : new Date().toISOString(), author);
    for (const id of ['long', 'over', 'exact']) card(id, 'pending');
    card('live', 'approved');
    db.prepare("INSERT INTO ui_templates (id, title, file_name, content, uploader_user_id, review_status) VALUES ('ui', '面板', 'ui.json', '{}', ?, 'pending')").run(author);

    const { token } = await (await fetch(base + '/api/user/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'mod', password: 'mod-secret' }) })).json();
    const put = async (endpoint, data) => {
        const res = await fetch(base + endpoint, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(data) });
        return { status: res.status, ...(await res.json()) };
    };
    const saved = id => db.prepare('SELECT review_status, rejection_reason FROM character_cards WHERE id = ?').get(id);
    const reject = (id, reason) => put('/api/admin/cards/' + id + '/review', { status: 'rejected', reason });

    // 以前 500 字以后会被悄悄截掉，最后那句群号也跟着没了。
    const reason = '感谢投稿。本卡暂未通过审核：\n1.【条目触发不到】' + '《条目》'.repeat(150) + '\n2.【没有标签】作者备注里没有写#标签 <b>。\n修改完善后欢迎重新提交。群号：10000';
    assert.ok(reason.length > 600);
    assert.equal((await reject('long', reason)).status, 200);
    assert.deepEqual(saved('long'), { review_status: 'rejected', rejection_reason: reason });
    await delay(100);
    const mail = (await fs.readFile(mailbox, 'utf8')).trim().split('\n').map(line => JSON.parse(line)).find(item => /未通过/.test(item.subject));
    assert.match(mail.html, /感谢投稿。本卡暂未通过审核：<br>1\.【条目触发不到】/);
    assert.match(mail.html, /&lt;b&gt;。<br>修改完善后欢迎重新提交。群号：10000<\/p>/, '分行以后仍然转义');
    assert.ok(mail.text.includes(reason));

    const over = await reject('over', '字'.repeat(2001));
    assert.equal(over.status, 400);
    assert.match(over.error, /最多 2000 字/);
    assert.equal(saved('over').review_status, 'pending');
    // 表情算一个字。
    assert.equal((await reject('exact', '🌊'.repeat(2000))).status, 200);
    assert.equal([...saved('exact').rejection_reason].length, 2000);

    assert.equal((await put('/api/admin/ui-templates/ui/review', { status: 'rejected', reason: '字'.repeat(2001) })).status, 400);
    assert.equal((await put('/api/admin/ui-templates/ui/review', { status: 'rejected', reason: '字'.repeat(900) })).status, 200);
    assert.equal(db.prepare("SELECT rejection_reason FROM ui_templates WHERE id = 'ui'").pluck().get().length, 900);

    const version = db.prepare("SELECT visibility_version FROM card_visibility WHERE card_id = 'live'").pluck().get() ?? null;
    assert.equal((await put('/api/moderation/cards/live/hold', { action: 'hold', reason: '字'.repeat(2001), visibility_version: version })).status, 400);
    assert.equal((await put('/api/moderation/cards/live/hold', { action: 'hold', reason: '字'.repeat(900), visibility_version: version })).status, 200);
    assert.equal(db.prepare("SELECT moderation_reason FROM card_visibility WHERE card_id = 'live'").pluck().get().length, 900);
});

test('退回窗口的字数和服务器一致，补档申请的回复仍是 500 字', async () => {
    const page = await fs.readFile(path.join(__dirname, '../public/rejection-dialog.js'), 'utf8');
    assert.equal((page.match(/maxlength="2000"/g) || []).length, 2);
    assert.match(page, /reason\.maxLength = isCard \? 2000 : 500;/);
    const studio = await fs.readFile(path.join(__dirname, '../public/studio.html'), 'utf8');
    assert.doesNotMatch(studio, /visibilityReasonLength > 500|\/ 500</);
});
