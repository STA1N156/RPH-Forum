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

const cover = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==';
const reason = '请补充开场白并修正角色设定。';
const queue = '/api/moderation/card-holds?page=1&limit=20';

async function startForum(t, status = 'approved') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-visibility-'));
    const host = '127.0.0.1';
    const probe = net.createServer().listen(0, host);
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://' + host + ':' + port;
    const password = 'fixture-password';
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: host, PORT: String(port), ADMIN_PASSWORD: password, NODE_PATH: process.env.NODE_PATH || '' },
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

    async function request(method, endpoint, actor, data, expected = 200) {
        const headers = { Origin: base, 'Content-Type': 'application/json', ...actor?.headers };
        const res = await fetch(base + endpoint, { method, headers, body: JSON.stringify(data) });
        const body = res.headers.get('content-type')?.includes('application/json') ? await res.json() : await res.arrayBuffer();
        assert.equal(res.status, expected, method + ' ' + endpoint + ': ' + res.status + ' ' + (body.error || ''));
        return body;
    }
    const hash = bcrypt.hashSync(password, 4);
    async function account(username, email, moderator = false) {
        const { lastInsertRowid: id } = db.prepare(`INSERT INTO users
            (username, password_hash, email, email_verified, is_certified_author, is_moderator)
            VALUES (?, ?, ?, 1, 1, ?)`).run(username, hash, email, Number(moderator));
        const { token } = await request('POST', '/api/user/login', null, { username, password });
        return { id, headers: { Authorization: 'Bearer ' + token } };
    }
    const author = await account('writer', '100000001@qq.com');
    const player = await account('reader', '100000002@qq.com');
    const reviewer = await account('reviewer', '100000003@qq.com', true);
    const login = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
    });
    assert.equal(login.status, 200);
    const admin = { headers: { Cookie: login.headers.get('set-cookie').split(';')[0] } };
    const data = { name: '远岸', extensions: { rp_hub_watermark: 'rp-hub' } };
    const id = 'coast';
    db.prepare(`INSERT INTO character_cards (id, name, uploader_user_id, review_status, avatar_url, data)
        VALUES (?, ?, ?, ?, ?, ?)`).run(id, data.name, author.id, status === 'approved' ? 'pending' : status, cover, JSON.stringify(data));
    if (status === 'approved') await request('PUT', '/api/admin/cards/' + id + '/review', reviewer, { status });
    const card = '/api/cards/' + id;
    const hold = '/api/moderation/cards/' + id + '/hold';
    const hide = hidden => request('PUT', card + '/visibility', author, { hidden });
    const credits = user => db.prepare('SELECT download_credits FROM users WHERE id = ?').pluck().get(user.id);
    return { request, author, player, reviewer, admin, id, card, hold, hide, credits, data };
}

async function checkBlocked({ request, card, player, author, id, credits }, zone = 'reviewed') {
    const before = credits(player);
    const list = '/api/cards?zone=' + zone;
    assert.deepEqual(await request('GET', list), []);
    assert.deepEqual(await request('GET', list + '&ids_only=1', player), []);
    assert.deepEqual(await request('GET', list + '&author=' + author.id), []);
    for (const sort of ['random', 'newest', 'favorites', 'latest']) {
        assert.deepEqual(await request('GET', list + '&sort=' + sort + '&view=list', player), []);
    }
    assert.deepEqual(await request('GET', list + '&q=' + encodeURIComponent('远岸') + '&search_scope=work'), []);
    assert.deepEqual((await request('GET', '/api/showcase')).cards, []);
    assert.deepEqual((await request('GET', '/api/discovery/covers')).all, []);
    const profile = await request('GET', '/api/authors/' + author.id);
    assert.equal(profile.card_count + profile.unreviewed_count, 0);
    assert.equal((await request('GET', '/api/cards/counts'))[zone], 0);
    for (const actor of [null, player]) {
        for (const suffix of ['', '/comments', '/thumbnail', '/preview-image', '/avatar']) {
            await request('GET', card + suffix, actor, undefined, 404);
        }
    }
    await request('GET', card + '/download/file', player, undefined, 404);
    await request('PUT', '/api/user/favorites/' + id, player, {}, 404);
    for (const suffix of ['/view', '/download', '/like', '/comments']) {
        await request('POST', card + suffix, player, { content: '这次开场白很有意思。' }, 404);
    }
    assert.equal(credits(player), before);
}

test('only the author can hide a card, invalidating public lists, cached covers and earlier download tickets', async t => {
    const forum = await startForum(t);
    const { request, card, id, author, reviewer, admin, player, hide, credits } = forum;
    const visibility = card + '/visibility';
    await request('PUT', visibility, null, { hidden: true }, 401);
    await request('PUT', visibility, admin, { hidden: true }, 401);
    for (const other of [player, reviewer]) await request('PUT', visibility, other, { hidden: true }, 403);
    await request('PUT', visibility, author, { hidden: 'false' }, 400);

    const listing = '/api/cards?zone=reviewed';
    assert.deepEqual((await request('GET', listing)).map(row => row.id), [id]);
    await request('PUT', '/api/user/favorites/' + id, player, {});
    for (const suffix of ['/thumbnail', '/preview-image']) await request('GET', card + suffix);
    const ticket = await request('POST', card + '/download', player, { delivery: 'browser' });
    await request('GET', ticket.download_url);
    const before = credits(author);
    await hide(true);
    await checkBlocked(forum);
    await request('GET', ticket.download_url, null, undefined, 404);
    const favorites = await request('GET', '/api/user/favorites', player);
    assert.ok(!favorites.items.some(item => item.name || item.uploader_username));
    const [mine] = await request('GET', listing + '&mine=1&view=list', author);
    assert.equal(mine.id, id);
    assert.equal(Number(mine.author_hidden), 1);
    assert.equal(mine.review_status, 'approved');
    assert.equal(mine.moderation_state, null);
    await request('GET', card + '/thumbnail', author);
    await request('GET', card + '/download/file', reviewer);
    await hide(false);
    assert.deepEqual((await request('GET', listing)).map(row => row.id), [id]);
    assert.equal((await request('GET', card, player)).review_status, 'approved');
    assert.equal((await request('GET', '/api/user/favorites', player)).items[0].name, '远岸');
    assert.equal(credits(author), before);
});

test('a hold survives author edits and unhiding, and only the latest revision can be restored', async t => {
    const forum = await startForum(t);
    const { request, card, id, hold, hide, author, player, reviewer, admin, credits, data } = forum;
    const before = credits(author);
    const notices = async actor => (await request('GET', '/api/notifications', actor)).items.filter(row => row.type === 'card_hold');
    const slots = async () => {
        const { pending, approved, used } = await request('GET', '/api/user/card-submission-quota', author);
        return { pending, approved, used };
    };
    const initialSlots = await slots();
    const action = { action: 'hold', reason };
    await request('GET', queue, null, undefined, 401);
    await request('GET', queue, player, undefined, 403);
    await request('PUT', hold, null, action, 401);
    await request('PUT', hold, author, action, 403);
    for (const invalid of ['   ', '字'.repeat(2001)]) {
        await request('PUT', hold, reviewer, { action: 'hold', reason: invalid }, 400);
    }
    await request('PUT', hold, reviewer, action);
    await checkBlocked(forum);
    assert.deepEqual((await notices(author)).map(n => [n.card_id, n.moderation_reason]), [[id, reason]]);
    assert.deepEqual(await notices(player), []);
    const pending = await request('GET', queue + '&state=needs_changes', reviewer);
    assert.deepEqual([pending.total, pending.page, pending.limit], [1, 1, 20]);
    assert.equal(pending.rows[0].uploader_name, 'writer');
    await request('PUT', hold, reviewer, { ...action, visibility_version: pending.rows[0].visibility_version }, 409);
    await request('PUT', '/api/admin/cards/' + id + '/review', reviewer, { status: 'approved' }, 409);
    await request('PUT', card, author, { name: data.name }, 400);
    const [mine] = await request('GET', '/api/cards?mine=1', author);
    for (const row of [pending.rows[0], await request('GET', card, author), mine]) {
        assert.equal(row.id, id);
        assert.equal(row.moderation_state, 'needs_changes');
        assert.equal(row.moderation_reason, reason);
        assert.ok(row.moderated_at);
        assert.equal(row.revised_at, null);
    }
    await hide(true);
    await hide(false);
    await request('GET', card, player, undefined, 404);
    const edit = text => request('PUT', card, author, { data: { ...data, first_mes: text }, reupload_replace: true });
    await edit('傍晚起风了。');
    const revised = await request('GET', queue + '&state=revised', admin);
    assert.equal(revised.total, 1);
    assert.equal(revised.rows[0].moderation_state, 'revised');
    assert.ok(revised.rows[0].revised_at);
    assert.equal((await request('GET', queue + '&state=needs_changes', reviewer)).total, 0);
    const oldVersion = revised.rows[0].visibility_version;
    assert.equal(typeof oldVersion, 'string');
    await edit('远方的船靠岸了。');
    await request('PUT', hold, reviewer, { action: 'restore', visibility_version: oldVersion }, 409);
    await request('PUT', hold, reviewer, { ...action, visibility_version: oldVersion }, 409);
    await checkBlocked(forum);

    const revisedAgain = await request('GET', card, reviewer);
    assert.notEqual(revisedAgain.visibility_version, oldVersion);
    const followUp = '还需要调整时间设定。';
    await request('PUT', hold, reviewer, { action: 'hold', reason: followUp, visibility_version: revisedAgain.visibility_version });
    const returned = await request('GET', card, author);
    assert.equal(returned.moderation_state, 'needs_changes');
    assert.equal(returned.moderation_reason, followUp);
    assert.deepEqual((await notices(author)).map(n => n.moderation_reason), [followUp]);
    await edit('傍晚六点，远方的船靠岸了。');
    await hide(true);
    const current = await request('GET', card, reviewer);
    assert.equal(current.review_status, 'approved');
    assert.equal(current.moderation_state, 'revised');
    assert.equal(current._display.first_mes, '傍晚六点，远方的船靠岸了。');
    assert.equal(credits(author), before);
    await request('PUT', hold, admin, { action: 'restore', visibility_version: current.visibility_version });
    assert.equal((await request('GET', queue, reviewer)).total, 0);
    assert.deepEqual(await notices(author), []);
    const restored = await request('GET', card, author);
    assert.equal(Number(restored.author_hidden), 1);
    assert.equal(restored.moderation_state, null);
    await request('GET', card, player, undefined, 404);
    await hide(false);
    const published = await request('GET', card, player);
    assert.equal(published.review_status, 'approved');
    assert.ok(!JSON.stringify(published).includes(followUp));
    assert.equal(credits(author), before);
    assert.deepEqual(await slots(), initialSlots);
});

test('a mistaken hold on a sharing card can be undone without approval or download charges', async t => {
    const forum = await startForum(t, 'unreviewed');
    const { request, hold, author, player, reviewer, card, credits } = forum;
    const before = [credits(author), credits(player)];
    const list = '/api/cards?zone=unreviewed';
    assert.equal((await request('GET', list)).length, 1);
    await request('PUT', hold, reviewer, { action: 'hold', reason });
    await checkBlocked(forum, 'unreviewed');
    const [mine] = await request('GET', list + '&mine=1', author);
    assert.equal(mine.review_status, 'unreviewed');
    assert.equal(mine.moderation_state, 'needs_changes');
    const { visibility_version } = await request('GET', card, reviewer);
    await request('PUT', hold, reviewer, { action: 'restore', visibility_version });
    assert.equal((await request('GET', list))[0].review_status, 'unreviewed');

    await request('PUT', hold, reviewer, { action: 'hold', reason });
    await request('PUT', card, author, { description: '补充了角色的设定。' });
    const updated = await request('GET', card, reviewer);
    assert.equal(updated.moderation_state, 'revised');
    assert.equal(updated.review_status, 'unreviewed');
    await request('PUT', hold, reviewer, { action: 'restore', visibility_version: updated.visibility_version });
    assert.equal((await request('POST', card + '/download', player, {})).free_download, true);
    assert.deepEqual([credits(author), credits(player)], before);
});

test('an author-only hide cannot skip ordinary review, and a cover change counts as a revision', async t => {
    const { request, card, id, hold, hide, author, player, reviewer } = await startForum(t);
    await hide(true);
    await request('PUT', card, author, { description: '傍晚的海边' });
    await hide(false);
    // 改动存成待审新版：玩家看到的仍是旧版，作者看到自己的新版在等审；有待审新版时先审新版再谈下架。
    assert.notEqual((await request('GET', card, player)).description, '傍晚的海边');
    const own = await request('GET', card, author);
    assert.equal(own.review_status, 'approved');
    assert.equal(own.pending_revision.status, 'pending');
    await request('PUT', hold, reviewer, { action: 'hold', reason }, 409);
    await hide(true);
    await request('PUT', '/api/admin/cards/' + id + '/review', reviewer, { status: 'approved', card_version: own.card_version });
    await request('GET', card, player, undefined, 404);
    await hide(false);
    await request('PUT', hold, reviewer, { action: 'hold', reason: '请调整封面' });
    const png = await require('sharp')({ create: { width: 2, height: 3, channels: 3, background: '#336699' } }).png().toBuffer();
    const [updated] = await request('PUT', card, author, { avatar_url: 'data:image/png;base64,' + png.toString('base64') });
    assert.equal(updated.moderation_state, 'revised');
    await request('GET', card + '/thumbnail', player, undefined, 404);
    await request('PUT', hold, reviewer, { action: 'restore', visibility_version: updated.visibility_version });
    assert.equal((await request('GET', card, player)).description, '傍晚的海边');
});
