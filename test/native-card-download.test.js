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
const { PNG_SIGNATURE } = require('../card-png');

test('native file handoff preserves permissions and counts downloads at preparation only', async t => {
    const host = '127.0.0.1';
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-native-download-'));
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://' + host + ':' + port;
    const password = 'fixture-password';
    const server = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: password },
        stdio: 'ignore'
    });
    const exited = once(server, 'exit');
    let db;
    t.after(async () => {
        server.kill();
        await exited;
        db?.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(server.exitCode === null && Date.now() < deadline, 'fixture forum failed to start');
        await delay(50);
    }
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    const post = (endpoint, headers, body) => fetch(base + endpoint, {
        method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
    });
    const hash = bcrypt.hashSync(password, 4);
    async function account(name, email, moderator = false) {
        const { lastInsertRowid: id } = db.prepare(
            'INSERT INTO users (username, password_hash, email, email_verified, is_moderator) VALUES (?, ?, ?, 1, ?)'
        ).run(name, hash, email, Number(moderator));
        const res = await post('/api/user/login', {}, { username: name, password });
        assert.equal(res.status, 200);
        return { id, headers: { Authorization: 'Bearer ' + (await res.json()).token } };
    }
    const owner = await account('owner', '100000001@qq.com');
    const player = await account('player', '100000002@qq.com');
    const reviewer = await account('reviewer', '100000003@qq.com', true);
    const adminLogin = await post('/api/auth/login', {}, { password });
    assert.equal(adminLogin.status, 200);
    const admin = { Cookie: adminLogin.headers.getSetCookie()[0].split(';')[0] };

    const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==';
    for (const [id, status] of [['published', 'approved'], ['rated', 'approved'], ['private', 'pending']]) {
        db.prepare('INSERT INTO character_cards (id, name, uploader_user_id, review_status, reviewed_at, avatar_url, data) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(id, id, owner.id, status, status === 'approved' ? new Date().toISOString() : null, avatar, JSON.stringify({ name: id }));
    }
    db.prepare("INSERT INTO character_card_tags (card_id, tag, tag_key) VALUES ('rated', 'R18', 'r18')").run();
    const prepare = (id, headers, delivery = 'browser') => post('/api/cards/' + id + '/download', headers, { delivery });
    async function link(id, headers) {
        const res = await prepare(id, headers);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('cache-control'), /no-store/);
        return (await res.json()).download_url;
    }
    async function receive(url) {
        const res = await fetch(base + url); // The browser file request deliberately has no session headers or cookies.
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-disposition'), /^attachment;/);
        assert.match(res.headers.get('cache-control'), /no-store/);
        const bytes = Buffer.from(await res.arrayBuffer());
        assert.deepEqual(bytes.subarray(0, PNG_SIGNATURE.length), PNG_SIGNATURE);
        return bytes;
    }
    assert.equal((await prepare('rated', {})).status, 401);
    assert.equal((await prepare('private', player.headers)).status, 404);
    const [published, rated] = await Promise.all([link('published', player.headers), link('rated', player.headers)]);
    await Promise.all([receive(published), receive(rated)]);
    await receive(rated);
    const retry = await (await prepare('rated', player.headers)).json();
    assert.equal(retry.previously_downloaded, true);
    assert.equal(retry.new_credits, 0);
    assert.equal(db.prepare("SELECT downloads_count FROM character_cards WHERE id = 'rated'").get().downloads_count, 1);
    assert.equal((await fetch(base + rated.replace('/rated/', '/private/'))).status, 404);

    const [ownerLink, reviewLink, adminLink] = await Promise.all([
        link('private', owner.headers), link('private', reviewer.headers), link('private', admin)
    ]);
    await Promise.all([receive(ownerLink), receive(reviewLink), receive(adminLink)]);
    db.prepare('UPDATE users SET is_moderator = 0 WHERE id = ?').run(reviewer.id);
    assert.equal((await fetch(base + reviewLink)).status, 404);
    db.prepare('UPDATE users SET token_version = token_version + 1 WHERE id = ?').run(owner.id);
    assert.equal((await fetch(base + ownerLink)).status, 404);
    db.prepare("UPDATE character_cards SET review_status = 'pending' WHERE id = 'published'").run();
    assert.equal((await fetch(base + published)).status, 404);

    const legacy = await post('/api/cards/rated/download', player.headers, {});
    assert.equal(legacy.status, 200);
    const { download_url: importUrl } = await legacy.json();
    assert.equal(new URL(importUrl, base).searchParams.has('ticket'), false);
    assert.equal((await fetch(base + importUrl)).status, 404);
    const importFile = await fetch(base + importUrl, { headers: player.headers });
    assert.equal(importFile.status, 200);
    assert.deepEqual(Buffer.from(await importFile.arrayBuffer()), await receive(rated));
});
