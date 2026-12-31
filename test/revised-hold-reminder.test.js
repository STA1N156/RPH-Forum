// 下架的卡作者改好以后要提醒审核员：不并进待审，「下架管理」标签上写数，每人每天在消息里提醒一次。
const test = require('node:test');
const assert = require('node:assert/strict');
const { startForum } = require('./forum-server.cjs');

test('作者改好下架的卡，审核员每天收到一次提醒，处理完就收起', async t => {
    const { db, user, call, read } = await startForum(t);
    const ids = Object.fromEntries(['写手', '审核甲', '审核乙', '读者'].map(name => [name, user(name)]));
    db.prepare('UPDATE users SET is_moderator = 1 WHERE id IN (?, ?)').run(ids.审核甲, ids.审核乙);
    db.prepare('UPDATE users SET is_certified_author = 1').run();
    const data = JSON.stringify({ name: '卡', extensions: { rp_hub_watermark: 'rp-hub' } });
    const add = db.prepare(`INSERT INTO character_cards (id, name, review_status, reviewed_at, creator_notes, uploader_user_id, data) VALUES (?, ?, ?, CURRENT_TIMESTAMP, '#日常', ?, ?)`);
    for (const [id, owner] of [['渔村', '写手'], ['灯塔', '写手'], ['北站', '写手'], ['南站', '写手'], ['甲的卡', '审核甲']]) add.run(id, id, 'approved', ids[owner], data);
    add.run('待审卡', '待审卡', 'pending', ids.写手, data);
    const ok = async (...args) => { const res = await call(...args); assert.ok(res.status < 300, args.slice(0, 3).join(' ') + ' → ' + res.status + ' ' + JSON.stringify(res.body)); return res; };
    const version = id => db.prepare('SELECT visibility_version FROM card_visibility WHERE card_id = ?').pluck().get(id);
    const hold = (id, who = '审核乙') => ok('PUT', `/api/moderation/cards/${id}/hold`, who, { action: 'hold', reason: '标签错误' });
    const restore = (id, who = '审核乙') => ok('PUT', `/api/moderation/cards/${id}/hold`, who, { action: 'restore', visibility_version: version(id) });
    const fix = (id, who = '写手') => ok('PUT', '/api/cards/' + id, who, { description: '改好了 ' + Math.random() });
    const queue = who => read('/api/cards?mine=1&view=list&sort=latest&limit=24&queue=revenue', who);
    const inbox = async who => { const { body } = await ok('GET', '/api/notifications', who); return { unread: body.unread, reminders: body.items.filter(item => item.type === 'hold_revised') }; };
    const seen = who => ok('POST', '/api/notifications/read', who, {});

    await hold('渔村');
    assert.equal((await queue('审核甲')).revised, '0', '刚下架、还没改的不用提醒');
    assert.deepEqual((await inbox('审核甲')).reminders, []);

    await fix('渔村');
    const [reviewQueue, templates] = [await queue('审核甲'), await read('/api/cards?mine=1&zone=reviewed&view=list&limit=1&count_only=1', '审核甲')];
    assert.deepEqual([reviewQueue.revised, reviewQueue.total, reviewQueue.body.map(card => card.id)], ['1', '1', ['待审卡']], '数单独带回来，不并进待审');
    assert.equal(templates.revised, '1', '只取待审数时也带上，广场不用多发请求');
    assert.equal((await read('/api/cards?mine=1&view=list&limit=24', '写手')).revised, null);
    for (const who of ['写手', '读者']) assert.deepEqual((await inbox(who)).reminders, [], who + '看不到');

    let box = await inbox('审核甲');
    assert.equal(box.unread, 1);
    assert.deepEqual([box.reminders.length, box.reminders[0].count, box.reminders[0].names, box.reminders[0].unread], [1, 1, ['渔村'], true]);
    assert.match(box.reminders[0].target_name, /1 张下架的卡改好了/, '没刷新的旧页面也能看懂');
    await seen('审核甲');
    for (const id of ['灯塔', '北站', '南站']) { await hold(id); await fix(id); }
    box = await inbox('审核甲');
    assert.deepEqual([box.unread, box.reminders.length, box.reminders[0].count, box.reminders[0].names], [0, 1, 4, ['渔村', '灯塔', '北站']], '同一天不再亮红点，数是最新的，等得最久的排前面');
    assert.equal((await inbox('审核乙')).unread, 1, '每位审核员各提醒各的');

    db.prepare("UPDATE user_notifications SET created_at = ? WHERE user_id = ? AND type = 'hold_revised'").run(new Date(Date.now() - 86400000).toISOString(), ids.审核甲);
    box = await inbox('审核甲');
    assert.deepEqual([box.unread, box.reminders.length], [1, 1], '第二天还没复核完，换一条新的再提醒');
    assert.equal((await inbox('审核甲')).reminders[0].id, box.reminders[0].id, '同一天反复刷新还是这一条');

    for (const id of ['渔村', '灯塔', '北站', '南站']) await restore(id);
    assert.equal((await queue('审核甲')).revised, '0');
    assert.deepEqual([(await inbox('审核甲')).reminders, (await inbox('审核乙')).reminders], [[], []], '全部处理完就收起');

    await hold('甲的卡'); await fix('甲的卡', '审核甲');
    assert.deepEqual((await inbox('审核甲')).reminders, [], '自己的卡不提醒自己');
    box = await inbox('审核乙');
    assert.deepEqual([box.unread, box.reminders[0].names], [1, ['甲的卡']], '当天又有新改好的，重新提醒');
    db.prepare('UPDATE users SET is_moderator = 0 WHERE id = ?').run(ids.审核乙);
    assert.deepEqual((await inbox('审核乙')).reminders, [], '不当审核员了就不再出现');
});
