// 创作中心资料卡上的关注者、总热度、角色卡。总热度要和「创作收益」里的数字一致。
const test = require('node:test');
const assert = require('node:assert/strict');
const { startForum } = require('./forum-server.cjs');

test('关注者、全部角色卡和公开的角色卡分别计数，总热度和创作收益一致，别人的作品不算进来', async t => {
    const { db, user, read } = await startForum(t);
    const writer = user('writer'), other = user('other'), fan = user('fan');
    const card = db.prepare(`INSERT INTO character_cards (id, name, uploader_user_id, review_status, reviewed_at, avatar_url, data, views_count, downloads_count)
        VALUES (?, ?, ?, ?, ?, '', '{}', ?, ?)`);
    const now = new Date().toISOString();
    card.run('open-a', '海岸', writer, 'approved', now, 3, 1);      // 3 + 2.5 = 5.5，四舍五入 6
    card.run('open-b', '灯塔', writer, 'approved', now, 10, 2);     // 10 + 5 + 两条评论 4 = 19
    card.run('hidden', '雾港', writer, 'approved', now, 100, 0);    // 自己隐藏：不算公开，赚到的热度还在
    card.run('waiting', '待审', writer, 'pending', null, 50, 9);
    card.run('returned', '退回', writer, 'rejected', now, 50, 9);
    card.run('others', '别人的', other, 'approved', now, 9999, 999);
    db.prepare('INSERT INTO card_visibility (card_id, author_hidden) VALUES (?, 1)').run('hidden');
    for (const id of ['c1', 'c2']) db.prepare("INSERT INTO character_comments (id, card_id, user_id, content) VALUES (?, 'open-b', ?, '好看')").run(id, fan);
    const template = db.prepare(`INSERT INTO ui_templates (id, title, file_name, content, uploader_user_id, review_status, reviewed_at, views_count, downloads_count)
        VALUES (?, ?, 'a.html', '<p>面板</p>', ?, ?, ?, ?, ?)`);
    template.run('t-open', '面板', writer, 'approved', now, 4, 3);   // 4 + 7.5 = 11.5，四舍五入 12
    template.run('t-wait', '待审面板', writer, 'pending', null, 80, 80);
    db.prepare('UPDATE users SET newapi_retained_heat = 7 WHERE id = ?').run(writer);
    for (const id of [other, fan]) db.prepare('INSERT INTO author_follows (follower_user_id, author_user_id) VALUES (?, ?)').run(id, writer);

    const stats = await read('/api/user/creator-stats', 'writer');
    assert.equal(stats.status, 200);
    assert.deepEqual(stats.body, {
        followers: 2, cards: 5, public_cards: 2, featured: 0, heat: 6 + 19 + 100 + 12 + 7,
        covers: ['open-b', 'open-a'] // 没挑过封面：公开作品按热度从高到低，自己隐藏的不摆
    });
    assert.match(stats.cache, /private, no-store/);
    const reward = await read('/api/user/newapi/reward', 'writer');
    assert.equal(stats.body.heat, reward.body.total_heat);
    const profile = await read('/api/authors/' + writer);
    assert.equal(stats.body.public_cards, profile.body.card_count, '和作者主页显示的公开作品数一致');
    assert.equal(stats.body.followers, profile.body.follower_count);

    assert.deepEqual((await read('/api/user/creator-stats', 'fan')).body, { followers: 0, cards: 0, public_cards: 0, featured: 0, heat: 0, covers: [] });
    assert.equal((await read('/api/user/creator-stats')).status, 401);
});

test('主页封面：作者自己挑，访客看得到；只能用自己公开的全年龄作品，后来下架的自动不摆', async t => {
    const { db, user, read, call } = await startForum(t);
    const writer = user('writer'), other = user('other');
    const now = new Date().toISOString();
    const card = db.prepare(`INSERT INTO character_cards (id, name, uploader_user_id, review_status, reviewed_at, avatar_url, data, views_count)
        VALUES (?, ?, ?, ?, ?, '', ?, ?)`);
    const add = (id, owner, status, views, tags = []) => card.run(id, id, owner, status, now, JSON.stringify({ tags }), views);
    for (let i = 1; i <= 7; i++) add('w' + i, writer, 'approved', i * 10);
    add('adult', writer, 'approved', 9999);
    db.prepare("INSERT OR IGNORE INTO character_card_tags (card_id, tag, tag_key) VALUES ('adult', 'R18', 'r18')").run();
    add('waiting', writer, 'pending', 500);
    add('others', other, 'approved', 500);
    const covers = async viewer => (await read('/api/authors/' + writer, viewer)).body.covers;
    const save = ids => call('PUT', '/api/user/cover-cards', 'writer', { ids });

    assert.deepEqual(await covers(), ['w7', 'w6', 'w5', 'w4', 'w3']);
    const options = (await read('/api/user/cover-cards', 'writer')).body;
    assert.deepEqual(options.cards.map(c => c.id), ['w7', 'w6', 'w5', 'w4', 'w3', 'w2', 'w1']);
    assert.deepEqual([options.max, options.chosen], [5, []]);

    assert.equal((await save(['w2', 'w7'])).status, 200);
    assert.deepEqual(await covers(), ['w2', 'w7'], '游客看到作者挑的，顺序不变');
    assert.deepEqual(await covers('other'), ['w2', 'w7']);
    assert.deepEqual((await read('/api/user/creator-stats', 'writer')).body.covers, ['w2', 'w7']);

    for (const ids of [['others'], ['waiting'], ['adult'], ['nope'], ['w1', 'w1'], ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'], 'w1', [1]])
        assert.equal((await save(ids)).status, 400, JSON.stringify(ids));
    assert.deepEqual(await covers(), ['w2', 'w7'], '没通过的请求不改动原来的封面');
    assert.equal((await call('PUT', '/api/user/cover-cards', null, { ids: ['w1'] })).status, 401);

    db.prepare('INSERT INTO card_visibility (card_id, author_hidden) VALUES (?, 1)').run('w2');
    assert.deepEqual(await covers(), ['w7']);
    db.prepare('INSERT INTO card_visibility (card_id, author_hidden) VALUES (?, 1)').run('w7');
    assert.deepEqual(await covers(), ['w6', 'w5', 'w4', 'w3', 'w1'], '挑的都不在了就回到按热度');

    assert.equal((await save([])).status, 200);
    assert.equal(db.prepare('SELECT cover_cards FROM users WHERE id = ?').pluck().get(writer), '');
    assert.equal(db.prepare("SELECT COUNT(*) FROM operation_logs WHERE action = 'update_author_covers'").pluck().get(), 2);
});
