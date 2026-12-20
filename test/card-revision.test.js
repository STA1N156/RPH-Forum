// 已公开作品的待审新版：作者改动先存成新版，旧版照常公开；审核员看到、下载、审的都是新版；
// 通过后替换（换了文件的排进最近更新），退回则旧版不动、作者看到原因；更新过审不再送下载次数。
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
const { readCardPng } = require('../public/card-file');

const cover = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==';

async function startForum(t, { authorModerator = false } = {}) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-revision-'));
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
    async function request(method, endpoint, actor, data, expected = 200, raw = false) {
        const headers = { Origin: base, 'Content-Type': 'application/json', ...actor?.headers };
        const res = await fetch(base + endpoint, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
        if (raw) {
            assert.equal(res.status, expected);
            return res;
        }
        const body = res.headers.get('content-type')?.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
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
    const author = await account('writer', '100000011@qq.com', authorModerator);
    const player = await account('reader', '100000012@qq.com');
    const reviewer = await account('reviewer', '100000013@qq.com', true);
    const data = { name: '远岸', description: '海边的灯塔', first_mes: '第一版开场', extensions: { rp_hub_watermark: 'rp-hub' } };
    const id = 'coast';
    db.prepare(`INSERT INTO character_cards (id, name, description, uploader_user_id, review_status, avatar_url, data)
        VALUES (?, ?, ?, ?, 'pending', ?, ?)`).run(id, data.name, data.description, author.id, cover, JSON.stringify(data));
    await request('PUT', '/api/admin/cards/' + id + '/review', reviewer, { status: 'approved' });
    const credits = user => db.prepare('SELECT download_credits FROM users WHERE id = ?').pluck().get(user.id);
    const stored = () => db.prepare('SELECT * FROM character_cards WHERE id = ?').get(id);
    const revisionRow = () => db.prepare('SELECT * FROM card_revisions WHERE card_id = ?').get(id);
    async function adminLogin() {
        const response = await fetch(base + '/api/auth/login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password })
        });
        assert.equal(response.status, 200);
        return { headers: { Cookie: response.headers.get('set-cookie').split(';')[0] } };
    }
    return { request, author, player, reviewer, id, card: '/api/cards/' + id, data, credits, stored, revisionRow, adminLogin, logs: () => errors };
}

test('已公开作品的改动先存成新版，旧版照常公开，审核员看到的是新版', async t => {
    const { request, author, player, reviewer, card, credits, stored, revisionRow } = await startForum(t);
    const firstCredits = credits(author);
    const rankBefore = stored().latest_rank_at;

    // 只改简介：作品仍是已过审，玩家看到的还是旧简介。
    const [saved] = await request('PUT', card, author, { description: '海边的灯塔，补了一段身世' });
    assert.equal(saved.review_status, 'approved');
    assert.equal(saved.pending_revision.status, 'pending');
    assert.equal(saved.pending_revision.file_changed, false);
    assert.equal(stored().review_status, 'approved');
    assert.equal(stored().description, '海边的灯塔');
    const seen = await request('GET', card, player);
    assert.equal(seen.description, '海边的灯塔');
    assert.equal(seen.pending_revision, undefined);
    const publicList = await request('GET', '/api/cards?limit=10');
    assert.ok(publicList.some(row => row.id === 'coast'), '审核期间仍在公开列表里');

    // 审核员：队列里有它，详情是新简介。
    const queue = await request('GET', '/api/cards?mine=1&zone=reviewed&limit=10', reviewer);
    const queued = queue.find(row => row.id === 'coast');
    assert.equal(queued?.pending_revision?.status, 'pending');
    assert.equal((await request('GET', card, reviewer)).description, '海边的灯塔，补了一段身世');

    // 退回：旧版不动，作者看到原因，队列里没了。
    await request('PUT', '/api/admin/cards/coast/review', reviewer, { status: 'rejected', reason: '新简介里的身世和开场白对不上，请统一。', card_version: queued.card_version });
    assert.equal(stored().review_status, 'approved');
    assert.equal(stored().description, '海边的灯塔');
    const own = await request('GET', card, author);
    assert.equal(own.pending_revision.status, 'rejected');
    assert.match(own.pending_revision.rejection_reason, /对不上/);
    assert.equal(own.description, '海边的灯塔，补了一段身世', '作者看到的是自己被退回的那份，好照着改');
    assert.ok(!(await request('GET', '/api/cards?mine=1&zone=reviewed&limit=10', reviewer)).some(row => row.id === 'coast'));

    // 再换文件送审：接着在被退回的那份上改。审核员下载到的是新文件。
    const [again] = await request('PUT', card, author, {
        card_version: own.card_version,
        data: { name: '远岸', description: '海边的灯塔，补了一段身世', first_mes: '第二版开场', extensions: { rp_hub_watermark: 'rp-hub' } },
        reupload_replace: true
    });
    assert.equal(again.pending_revision.status, 'pending');
    assert.equal(again.pending_revision.file_changed, true);
    assert.equal(revisionRow().description, '海边的灯塔，补了一段身世');
    const file = await request('GET', card + '/download/file', reviewer);
    assert.equal(readCardPng(file).first_mes ?? readCardPng(file).data?.first_mes, '第二版开场');
    const reportSource = card + '/download/file?format=review-json';
    const beforeReview = credits(reviewer);
    assert.deepEqual(await request('GET', reportSource, reviewer), readCardPng(file));
    assert.equal(credits(reviewer), beforeReview);
    await request('GET', reportSource, player, undefined, 403);
    await request('GET', reportSource, author, undefined, 403);

    // 通过：写回作品、排进最近更新、新版那一行删掉，不送下载次数。
    await new Promise(resolve => setTimeout(resolve, 5));
    await request('PUT', '/api/admin/cards/coast/review', reviewer, { status: 'approved', card_version: again.card_version });
    const after = stored();
    assert.equal(after.review_status, 'approved');
    assert.equal(after.description, '海边的灯塔，补了一段身世');
    assert.ok(Date.parse(after.latest_rank_at) > Date.parse(rankBefore || 0), '换了文件的排进最近更新');
    assert.equal(revisionRow(), undefined);
    assert.equal(credits(author), firstCredits, '更新过审不送下载次数');
    assert.equal((await request('GET', card, player)).description, '海边的灯塔，补了一段身世');
});

test('改回和公开版一样时撤掉新版；管理员仍然直接改', async t => {
    const { request, author, card, stored, revisionRow } = await startForum(t);
    const [draft] = await request('PUT', card, author, { name: '远岸·改' });
    assert.equal(revisionRow().name, '远岸·改');
    const [back] = await request('PUT', card, author, { name: '远岸', card_version: draft.card_version });
    assert.equal(back.pending_revision ?? null, null);
    assert.equal(revisionRow(), undefined);
    assert.equal(stored().name, '远岸');
});

test('审核与编辑只处理打开时的送审稿，重复退回或撤稿不会误伤原卡', async t => {
    const { request, author, reviewer, player, card, credits, stored, revisionRow } = await startForum(t);
    const review = '/api/admin/cards/coast/review';
    const decline = { status: 'rejected', reason: '开场白和人物设定不符，请统一。' };
    const initial = credits(author);
    const original = await request('GET', card, author);
    const [first] = await request('PUT', card, author, { name: '修订一', card_version: original.card_version });
    const [queued] = await request('GET', '/api/cards?mine=1', reviewer);
    assert.ok(queued.card_version && queued.card_version === first.card_version);
    assert.equal((await request('GET', card, player)).card_version, undefined);
    const [second] = await request('PUT', card, author, { name: '修订二', card_version: first.card_version });
    assert.notEqual(second.card_version, first.card_version);
    for (const version of [undefined, original.card_version, queued.card_version]) {
        await request('PUT', review, reviewer, { status: 'approved', card_version: version }, 409);
        await request('PUT', review, reviewer, { ...decline, card_version: version }, 409);
        await request('PUT', card, author, { name: original.name, card_version: version }, 409);
    }
    assert.equal(revisionRow().name, '修订二');
    await request('PUT', review, reviewer, { ...decline, card_version: second.card_version });
    await request('PUT', review, reviewer, { ...decline, card_version: second.card_version }, 409);
    await request('PUT', review, reviewer, decline, 409);
    await request('PUT', card, author, { name: '早先打开的页面', card_version: second.card_version }, 409);
    const [own] = await request('GET', '/api/cards?mine=1&owned=1', author);
    assert.equal(own.pending_revision.status, 'rejected');
    const [third] = await request('PUT', card, author, { name: '修订三', card_version: own.card_version });
    await request('PUT', card, author, { name: original.name, card_version: third.card_version });
    assert.equal(revisionRow(), undefined);
    await request('PUT', review, reviewer, { ...decline, card_version: third.card_version }, 409);
    await request('PUT', review, reviewer, { status: 'approved', card_version: third.card_version }, 409);
    assert.equal(stored().review_status, 'approved');
    assert.equal(stored().name, original.name);
    assert.equal(credits(author), initial);
});

test('后台能查到新版并据此审核，通过时保留管理员刚调整的分区', async t => {
    const { request, author, reviewer, card, stored, adminLogin } = await startForum(t);
    const admin = await adminLogin();
    const stats = () => request('GET', '/api/admin/stats', admin);
    const list = query => request('GET', '/api/admin/cards?' + new URLSearchParams(query), admin);
    const review = '/api/admin/cards/coast/review';
    assert.equal((await stats()).pendingCards, 0);
    const [draft] = await request('PUT', card, author, { name: '雾中过港' });
    assert.equal((await stats()).pendingCards, 1);
    const queue = await list({ status: 'pending', search: '雾中' });
    assert.equal(queue.total, 1);
    const [entry] = queue.cards;
    assert.equal(entry.name, '雾中过港');
    assert.equal(entry.pending_revision.status, 'pending');
    assert.equal(entry.card_version, draft.card_version);
    assert.equal((await list({ status: 'pending', search: '远岸' })).total, 1);
    assert.equal((await list({ status: 'approved' })).total, 0);
    await request('PUT', '/api/admin/cards/coast/audience', admin, { audience: 'female' });
    assert.equal((await request('GET', card, reviewer)).audience, 'female');
    await request('PUT', review, admin, { status: 'approved', card_version: entry.card_version });
    assert.equal(stored().audience, 'female');
    assert.equal(stored().name, '雾中过港');
    assert.equal((await stats()).pendingCards, 0);
    assert.equal((await list({ status: 'pending' })).total, 0);
    assert.equal((await list({ status: 'approved' })).total, 1);
    await request('PUT', review, reviewer, { status: 'rejected', reason: '请再次确认一下封面与正文。', card_version: draft.card_version }, 409);
    assert.equal(stored().review_status, 'approved');
});

test('下架复核只编辑公开版本，不把先前被退回的稿件带入复核', async t => {
    const { request, author, reviewer, player, card, stored, revisionRow } = await startForum(t);
    const [draft] = await request('PUT', card, author, { name: '被退回的稿子' });
    await request('PUT', '/api/admin/cards/coast/review', reviewer, {
        status: 'rejected', reason: '请补全故事背景再重新提交。', card_version: draft.card_version
    });
    const rejected = await request('GET', card, author);
    const hold = '/api/moderation/cards/coast/hold';
    await request('PUT', hold, reviewer, { action: 'hold', reason: '需补全公开作品说明' });
    const held = await request('GET', card, author);
    assert.equal(held.name, '远岸');
    assert.equal(held.pending_revision, undefined);
    assert.equal((await request('GET', '/api/cards?mine=1&owned=1', author))[0].name, '远岸');
    await request('PUT', card, author, { description: '旧编辑器', card_version: rejected.card_version }, 409);
    const [revised] = await request('PUT', card, author, { description: '补写说明', card_version: held.card_version });
    await request('PUT', hold, reviewer, { action: 'restore', visibility_version: revised.visibility_version });
    assert.equal(stored().name, '远岸');
    assert.equal((await request('GET', card, player)).description, '补写说明');
    assert.equal(revisionRow().name, '被退回的稿子');
});

test('待审封面仅处理内嵌图片，坏图与外链回退不影响进程、公开封面或权限', async t => {
    const { request, author, reviewer, player, card, logs } = await startForum(t);
    const health = await request('GET', '/health', null, undefined, 200, true);
    const build = require('node:crypto').createHash('sha256')
        .update(await fs.readFile(require.resolve('../server')))
        .update(await fs.readFile(require.resolve('../forum-diagnostics')))
        .digest('hex').slice(0, 16);
    assert.equal(health.headers.get('x-rph-build'), build);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal((await health.json()).status, 'ok');
    const url = card + '/thumbnail?w=240&revision=1';
    const published = await request('GET', card + '/thumbnail?w=240', player);
    assert.equal(published.toString('ascii', 8, 12), 'WEBP');
    let version;
    for (const avatar_url of ['data:image/png;base64,AAAA', 'data:image/png;base64,', 'https://example.invalid/cover.png', cover]) {
        const [draft] = await request('PUT', card, author, { name: '新版远岸', avatar_url, card_version: version });
        version = draft.card_version;
        for (const who of [reviewer, author]) {
            const res = await request('GET', url, who, undefined, 200, true);
            assert.equal(res.headers.get('cache-control'), 'private, no-store');
            const image = Buffer.from(await res.arrayBuffer());
            if (avatar_url === cover) {
                assert.match(res.headers.get('content-type'), /^image\/webp/);
                assert.equal(image.toString('ascii', 8, 12), 'WEBP');
            } else {
                assert.match(res.headers.get('content-type'), /^image\/svg\+xml/);
                assert.match(image.toString(), /<svg [^>]*width="240" height="320"/);
                assert.match(image.toString(), />新<\/text>/);
            }
        }
        assert.deepEqual(await request('GET', url, player), published);
        assert.deepEqual(await request('GET', card + '/thumbnail?w=240'), published);
        await request('GET', '/health');
        assert.ok((await request('GET', '/api/cards?mine=1&zone=reviewed&limit=10', reviewer)).some(row => row.id === 'coast'));
        assert.ok((await request('GET', '/api/cards?limit=10')).some(row => row.id === 'coast'));
    }
    const failures = logs().split('\n').filter(line => line.startsWith('[RequestFailure]'));
    assert.ok(failures.some(line => line.includes('cardId=coast reason=revision-image-invalid')));
    assert.ok(failures.some(line => line.includes('cardId=coast reason=revision-image-external')));
    assert.doesNotMatch(failures.join('\n'), /example\.invalid|base64|新版本|新版远岸|\?revision|\?w=/);
});

test('作者同时是审核员且管理端已登录，能改自己的卡，不能自审或改他人的卡', async t => {
    const { request, author, player, reviewer, card, adminLogin, stored, revisionRow } =
        await startForum(t, { authorModerator: true });
    const admin = await adminLogin();
    const both = { headers: { ...admin.headers, ...author.headers } };
    const review = '/api/admin/cards/coast/review';
    const [own] = await request('GET', '/api/cards?mine=1&owned=1', both);
    assert.equal(own.id, 'coast');
    await request('PUT', card, reviewer, { name: '其他审核员的改动' }, 403);
    const [first] = await request('PUT', card, both, { name: '远岸新版', card_version: own.card_version });
    assert.equal(first.pending_revision.status, 'pending');
    assert.equal(stored().name, '远岸');
    await request('PUT', review, both, { status: 'approved', card_version: first.card_version }, 403);
    await request('PUT', card, admin, { name: '管理端不能覆盖送审稿', card_version: first.card_version }, 409);
    await request('PUT', review, reviewer, { status: 'rejected', reason: '请把开场改得更清楚一些。', card_version: first.card_version });
    const returned = await request('GET', card, both);
    assert.equal(returned.name, '远岸新版');
    assert.equal(returned.pending_revision.status, 'rejected');
    const [next] = await request('PUT', card, author, {
        card_version: returned.card_version, reupload_replace: true,
        data: { name: '远岸新版', first_mes: '从灯塔出发', extensions: { rp_hub_watermark: 'rp-hub' } }
    });
    assert.equal(next.pending_revision.file_changed, true);
    const [final] = await request('PUT', card, both, { creator_notes: '新版说明', card_version: next.card_version });
    await request('PUT', card, both, { name: '过期修改', card_version: next.card_version }, 409);
    assert.equal((await request('GET', card, player)).name, '远岸');
    assert.equal(revisionRow().author_id, author.id);
    assert.equal(revisionRow().creator_notes, '新版说明');
    await request('PUT', review, reviewer, { status: 'approved', card_version: final.card_version });
    assert.equal(stored().name, '远岸新版');
    assert.equal(revisionRow(), undefined);
});

test('新版封面异常时仍可下载和导入同一份送审稿，公开版不受影响', async t => {
    const { request, author, player, reviewer, card, credits, stored, logs } = await startForum(t);
    const endpoint = card + '/download/file';
    const original = await request('GET', endpoint, player);
    const quota = credits(reviewer);
    const downloads = stored().downloads_count;
    let card_version;
    for (const avatar_url of ['data:image/png;base64,AAAA', 'data:image/png;base64,iVBORw0KGgo=',
        'https://example.invalid/cover.png', cover]) {
        const [draft] = await request('PUT', card, author, { name: '&远岸', avatar_url, card_version });
        card_version = draft.card_version;
        const expected = await request('GET', endpoint + '?format=review-json', reviewer);
        assert.equal(expected.name, '&远岸');
        const receipt = await request('POST', card + '/download', reviewer, { delivery: 'browser' });
        assert.equal(receipt.download_counted, false);
        const file = await request('GET', receipt.download_url, null, undefined, 200, true);
        assert.equal(file.headers.get('cache-control'), 'private, no-store');
        assert.match(file.headers.get('content-type'), /^image\/png/);
        const png = Buffer.from(await file.arrayBuffer());
        assert.deepEqual(readCardPng(png), expected);
        assert.equal(png.readUInt32BE(16), avatar_url === cover ? 1 : 800);
        const imported = await request('POST', card + '/download', reviewer, { delivery: 'import', inline: true });
        assert.deepEqual(readCardPng(imported), expected);
        assert.deepEqual(readCardPng(await request('GET', endpoint, author)), expected);
        assert.deepEqual(await request('GET', endpoint, player), original);
    }
    assert.equal(credits(reviewer), quota);
    assert.equal(stored().downloads_count, downloads);
    assert.equal(stored().avatar_url, cover);
    assert.match(logs(), /cardId=coast reason=revision-download-external/);
    assert.match(logs(), /cardId=coast reason=revision-download-invalid/);
    assert.doesNotMatch(logs(), /example\.invalid|base64|ticket=/);
});
