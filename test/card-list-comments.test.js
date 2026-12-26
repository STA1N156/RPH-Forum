// 书单的评论：谁都能看，登录能发、能回复、能点赞；不奖励下载次数；本人、审核员、管理员能删。
const test = require('node:test');
const assert = require('node:assert/strict');
const { startForum } = require('./forum-server.cjs');

async function openLists(t) {
    const forum = await startForum(t);
    const { db, user } = forum;
    const ids = Object.fromEntries(['writer', 'reader', 'other', 'reviewer'].map(name => [name, user(name)]));
    db.prepare('UPDATE users SET is_moderator = 1 WHERE id = ?').run(ids.reviewer);
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO card_lists (id, user_id, week_start, category, title, intro, created_at, updated_at)
        VALUES ('rain', ?, 0, '日常', '雨天慢慢读的卡', '节奏都不快。', ?, ?)`).run(ids.writer, now, now);
    db.prepare(`INSERT INTO card_lists (id, user_id, week_start, category, title, intro, created_at, updated_at)
        VALUES ('quiet', ?, 1, '综合', '还没人说话的书单', '节奏都不快。', ?, ?)`).run(ids.writer, now, now);
    // 一分钟只能发三条。测别的规则时把发过的往前挪，免得撞上。
    const rest = () => db.prepare("UPDATE card_list_comments SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-10 minutes')").run();
    const say = (who, content, reply_to_id, list = 'rain') => forum.call('POST', `/api/card-lists/${list}/comments`, who, { content, reply_to_id });
    const talk = (who, list = 'rain', query = '') => forum.read(`/api/card-lists/${list}/comments${query}`, who).then(r => r.body);
    const inbox = who => forum.read('/api/notifications', who).then(r => r.body.items.map(i => [i.type, i.actor.username, i.target_name, i.list_id].join('|')));
    return { ...forum, ids, rest, say, talk, inbox };
}

test('发评论、回复、点赞：游客只能看，规则和作品评论一样，不给下载次数', async t => {
    const { db, call, read, ids, rest, say, talk } = await openLists(t);
    const credits = () => db.prepare('SELECT download_credits AS n FROM users WHERE id = ?').get(ids.reader).n;
    const before = credits();

    assert.equal((await say(null, '第一张很适合下雨天看')).status, 401);
    assert.match((await say('reader', '好看')).body.error, /至少需要 5 个字/);
    assert.match((await say('reader', { length: 9 })).body.error, /至少需要 5 个字/, '不是文字的不收');
    assert.match((await say('reader', '好好好好好好好好')).body.error, /连续重复字符/);
    assert.match((await say('reader', '长'.repeat(1) + '一二三四五'.repeat(1001))).body.error, /过长/);
    assert.equal((await say('reader', '第一张很适合下雨天看', null, 'nothing')).status, 404);

    const first = await say('reader', '  第一张很适合下雨天看  ');
    assert.equal(first.status, 201);
    const { comment, comment_hidden } = first.body;
    assert.deepEqual([comment.content, comment.author_name, comment.likes_count, comment.user_liked, comment.reply_to_id, comment.list_user_id, comment_hidden],
        ['第一张很适合下雨天看', 'reader', 0, false, null, ids.writer, false]);
    assert.deepEqual(Object.keys(first.body), ['comment', 'comment_hidden'], '回执里没有下载次数');
    assert.equal((await say('reader', '第一张很适合  下雨天看')).status, 201);
    assert.equal((await say('reader', '第一张很适合下雨天看')).status, 409, '同一句话不能在同一个书单发两次');
    assert.equal((await say('reader', '第三句也还可以发出去')).status, 201);
    const fast = await say('reader', '第四句就要等一等了');
    assert.equal(fast.status, 429);
    assert.ok(fast.body.retry_after_seconds > 0 && fast.body.retry_after_seconds <= 60);
    assert.equal((await say('reader', '换一个书单也要等', null, 'quiet')).status, 429);
    rest();

    const reply = await say('other', '我也是冲着第一张来的', comment.id);
    assert.deepEqual([reply.body.comment.reply_to_id, reply.body.comment.reply_to_name], [comment.id, 'reader']);
    assert.match((await say('other', '回复一条不存在的评论', 'gone')).body.error, /已经删掉/);

    const guest = await talk(null);
    assert.deepEqual([guest.total, guest.root_total, guest.has_more], [4, 3, false]);
    assert.ok(guest.comments.every(c => c.user_liked === false && c.list_user_id === ids.writer));
    const page = await talk(null, 'rain', '?limit=2');
    assert.deepEqual([page.has_more, page.next_offset], [true, 2]);
    assert.equal((await talk(null, 'quiet')).total, 0);
    const rows = (await read('/api/card-lists')).body.items;
    assert.deepEqual(rows.map(l => l.id + l.comments).sort(), ['quiet0', 'rain4']);

    const like = who => call('POST', `/api/card-list-comments/${comment.id}/like`, who).then(r => r.body);
    assert.deepEqual([await like('other'), await like('writer'), await like('other')],
        [{ liked: true, likes_count: 1 }, { liked: true, likes_count: 2 }, { liked: false, likes_count: 1 }]);
    assert.equal((await talk('writer')).comments.find(c => c.id === comment.id).user_liked, true);
    assert.equal((await call('POST', `/api/card-list-comments/${comment.id}/like`)).status, 401);
    assert.equal((await call('POST', '/api/card-list-comments/gone/like', 'other')).status, 404);

    // 书单里说得再多，下载次数也不变；作品评论那边今天的三次奖励一次都没少。
    assert.equal(credits(), before);
    db.prepare("INSERT INTO character_cards (id, name, uploader_user_id, review_status, reviewed_at, avatar_url, data) VALUES ('work', '作品', ?, 'approved', ?, '', '{}')")
        .run(ids.writer, new Date().toISOString());
    const onCard = await call('POST', '/api/cards/work/comments', 'reader', { content: '作品底下照旧有奖励' });
    assert.equal(onCard.body.credits_earned, true);
    assert.equal(credits(), before + 2);
});

test('消息：回复提醒被回复的人，书单作者只留最新一条，看不到的评论不提醒', async t => {
    const { db, call, ids, rest, say, inbox } = await openLists(t);
    db.prepare("INSERT INTO user_notifications (user_id, type, actor_user_id) VALUES (?, 'follow', ?)").run(ids.writer, ids.other);
    const { comment } = (await say('reader', '第一张很适合下雨天看')).body;
    await say('other', '这份书单正好是我要的', null);
    assert.deepEqual(await inbox('writer'), ['list_comment|other|雨天慢慢读的卡|rain', 'follow|other||'], '同一个书单不刷屏，别的消息还在');
    await say('other', '我也是冲着第一张来的', comment.id);
    assert.deepEqual(await inbox('reader'), ['reply|other|雨天慢慢读的卡|rain']);
    assert.deepEqual(await inbox('writer'), ['list_comment|other|雨天慢慢读的卡|rain', 'follow|other||']);

    // 作者自己回复别人：只提醒对方，不给自己发。别人回复作者：只来一条回复，不重复来一条评论。
    const own = (await say('writer', '谢谢喜欢，后面还会加', comment.id)).body.comment;
    assert.deepEqual((await inbox('reader'))[0], 'reply|writer|雨天慢慢读的卡|rain');
    rest();
    await say('reader', '好的，等你更新后面的', own.id);
    assert.deepEqual((await inbox('writer')).map(i => i.split('|')[0]), ['reply', 'list_comment', 'follow']);

    // 默认就会被藏起来的评论（纯数字）谁也不提醒。
    rest();
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM user_notifications').get().n;
    const before = count();
    assert.equal((await say('other', '7788990011')).body.comment_hidden, true);
    assert.equal(count(), before);

    // 书单下架以后，点进去看不到东西的消息也收起来。
    assert.equal((await call('DELETE', '/api/card-lists/rain', 'reviewer', { reason: '介绍里有引战内容' })).status, 200);
    assert.deepEqual(await inbox('writer'), ['follow|other||']);
    assert.deepEqual(await inbox('reader'), []);
});

test('删除：本人、审核员、管理员能删，底下别人的回复留着；书单下架后评论打不开', async t => {
    const { db, call, read, asAdmin, rest, say, talk } = await openLists(t);
    const top = (await say('reader', '第一张很适合下雨天看')).body.comment;
    const middle = (await say('other', '我也是冲着第一张来的', top.id)).body.comment;
    const last = (await say('writer', '谢谢喜欢，后面还会加', middle.id)).body.comment;
    const remove = (id, who) => call('DELETE', '/api/card-list-comments/' + id, who);
    const tree = async () => Object.fromEntries((await talk(null)).comments.map(c => [c.content.slice(0, 2), c.reply_to_id]));

    assert.equal((await remove(top.id)).status, 401);
    assert.equal((await remove(top.id, 'other')).status, 403);
    assert.equal((await remove(top.id, 'writer')).status, 403, '写书单的人不能删别人的评论，和作品评论一样');
    assert.equal((await remove('gone', 'reviewer')).status, 404);

    // 删中间一层：回复往上挂。删最上面一层：回复自己成为一楼。
    assert.equal((await remove(middle.id, 'other')).status, 200);
    assert.deepEqual(await tree(), { 第一: null, 谢谢: top.id });
    assert.equal((await remove(top.id, 'reviewer')).status, 200);
    assert.deepEqual(await tree(), { 谢谢: null });
    assert.equal((await talk(null)).total, 1);

    // 点过赞的评论也能删干净。
    rest();
    await call('POST', `/api/card-list-comments/${last.id}/like`, 'reader');
    assert.equal((await asAdmin('DELETE', '/api/card-list-comments/' + last.id)).status, 200);
    assert.deepEqual(['card_list_comments', 'card_list_comment_likes'].map(name => db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n), [0, 0]);
    assert.deepEqual(db.prepare("SELECT action, details FROM operation_logs WHERE target_type = 'card_list_comment' ORDER BY id").all().map(r => [r.action, JSON.parse(r.details).content]),
        [['delete_own_list_comment', '我也是冲着第一张来的'], ['moderator_delete_list_comment', '第一张很适合下雨天看'], ['admin_delete_list_comment', '谢谢喜欢，后面还会加']]);
    const log = (await asAdmin('GET', '/api/admin/logs?category=comment&limit=1')).body.logs[0];
    assert.deepEqual([log.action, log.target_label, log.details_json.title], ['admin_delete_list_comment', '谢谢喜欢，后面还会加', '雨天慢慢读的卡']);

    const { comment } = (await say('reader', '书单还开着的时候写的')).body;
    assert.equal((await call('DELETE', '/api/card-lists/rain', 'writer')).status, 200);
    assert.equal((await read('/api/card-lists/rain/comments')).status, 404);
    assert.equal((await say('other', '书单没了就不能再评论')).status, 404);
    assert.equal((await call('POST', `/api/card-list-comments/${comment.id}/like`, 'other')).status, 404);
});
