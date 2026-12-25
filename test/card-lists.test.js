// 书单：谁都能写，一周一个，至少三张卡、三位作者，标题、介绍、理由都有字数要求。
const test = require('node:test');
const assert = require('node:assert/strict');
const { startForum } = require('./forum-server.cjs');
const rules = require('../public/card-list-rules');

const intro = '下雨天窝在家里的时候很适合慢慢玩的几张卡，节奏都不快，人物写得细，读完心里暖暖的。';
const why = ['开场就能闻到咖啡香，店长的台词写得特别生动自然。', '每天傍晚的海边散步事件很温柔，读完一整晚都会惦记。', '主线不赶进度，日常对话会记得你之前随口说过的话。'];
const draft = (cards = ['a1', 'b1', 'c1'], more = {}) => ({ title: '雨天慢慢读的卡', category: '日常', intro, items: cards.map((card_id, i) => ({ card_id, reason: why[i % 3] + (i > 2 ? '第' + i + '张也同样推荐' : '') })), ...more });

test('规则：说清楚还差什么，凑数和重复的字不算', () => {
    const authors = new Map([['a1', 1], ['a2', 1], ['a3', 1], ['b1', 2], ['c1', 3]]);
    const check = body => rules.problems(rules.tidy(body), authors).map(p => p.key + '：' + p.text);
    assert.deepEqual(check(draft()), []);
    assert.deepEqual(check({}), ['title：标题至少 4 个字', 'category：选一个类别', 'intro：介绍至少 30 个字', 'cards：至少选 3 张卡，还差 3 张', 'authors：至少来自 3 位不同的作者，现在是 0 位']);
    assert.deepEqual(check(draft(['a1', 'a2', 'b1'])), ['authors：至少来自 3 位不同的作者，现在是 2 位']);
    assert.deepEqual(check(draft(['a1', 'a2', 'a3', 'b1', 'c1'])), [], '同一作者可以有多张，只要总共够三位作者');
    assert.deepEqual(check(draft(['a1', 'b1', 'gone'])), ['cards：有一张卡已经下架，换一张', 'authors：至少来自 3 位不同的作者，现在是 2 位']);
    assert.match(check(draft(undefined, { title: '雨天' }))[0], /标题至少 4 个字，还差 2 个/);
    assert.match(check(draft(undefined, { intro: '好'.repeat(40) }))[0], /重复的字太多/);
    assert.match(check(draft(undefined, { intro: '好看，' + ' '.repeat(60) + '推荐。' }))[0], /介绍至少 30 个字，还差/);
    assert.match(check(draft(undefined, { category: '随便' }))[0], /选一个类别/);
    const same = draft(); same.items[2].reason = same.items[0].reason;
    assert.deepEqual(check(same), ['reason：每张卡的理由要分开写，不能一样']);
    assert.match(check(draft(['a1', 'a1', 'b1', 'c1'])).join(), /同一张卡不能选两次/);
});

test('书单从写到下架：一周一个，访客能看，别人不能改，审核下架要写原因', async t => {
    const { db, user, call, read } = await startForum(t);
    const ids = Object.fromEntries(['reader', 'other', 'reviewer', 'a', 'b', 'c'].map(name => [name, user(name)]));
    db.prepare('UPDATE users SET is_moderator = 1 WHERE id = ?').run(ids.reviewer);
    const now = new Date().toISOString();
    const card = db.prepare("INSERT INTO character_cards (id, name, uploader_user_id, review_status, reviewed_at, avatar_url, data) VALUES (?, ?, ?, ?, ?, '', '{}')");
    for (const [id, owner, status] of [['a1', 'a', 'approved'], ['a2', 'a', 'approved'], ['b1', 'b', 'approved'], ['c1', 'c', 'approved'], ['adult', 'c', 'approved'], ['waiting', 'c', 'pending']])
        card.run(id, id, ids[owner], status, now);
    db.prepare("INSERT OR IGNORE INTO character_card_tags (card_id, tag, tag_key) VALUES ('adult', 'R18', 'r18')").run();
    const list = (query = '', who) => read('/api/card-lists' + query, who).then(r => r.body);

    assert.equal((await call('POST', '/api/card-lists', null, draft())).status, 401);
    assert.deepEqual((await list('', 'reader')).me.can_write, true);
    const short = await call('POST', '/api/card-lists', 'reader', draft(['a1', 'a2', 'waiting']));
    assert.equal(short.status, 400);
    assert.deepEqual(short.body.problems.map(p => p.key), ['cards', 'authors'], '待审的卡不能选');

    // 连点两下只成功一次，没通过的那次不占名额。
    const both = await Promise.all([1, 2].map(() => call('POST', '/api/card-lists', 'reader', draft(['a1', 'b1', 'adult', 'a2'], { title: '  雨天慢慢读的卡\n ' }))));
    assert.deepEqual(both.map(r => r.status).sort(), [201, 409]);
    const { id } = both.find(r => r.status === 201).body;
    const full = both.find(r => r.status === 409).body;
    assert.equal(full.can_write, false);
    assert.equal(full.written.id, id);
    assert.ok(new Date(full.next_at) > new Date() && new Date(full.next_at) - new Date() <= 7 * 86400000);

    const guest = await read('/api/card-lists/' + id);
    assert.equal(guest.body.title, '雨天慢慢读的卡');
    assert.equal(guest.body.user.username, 'reader');
    assert.deepEqual(guest.body.items.map(i => i.card_id), ['a1', 'b1', 'a2']);
    assert.deepEqual([guest.body.count, guest.body.locked, guest.body.closed], [4, 1, 0], '游客看不到限制级的卡，但知道还有一张');
    assert.equal(guest.body.mine, undefined);
    assert.deepEqual((await read('/api/card-lists/' + id, 'other')).body.items.map(i => i.card_id), ['a1', 'b1', 'adult', 'a2']);
    const [front] = (await list()).items;
    assert.deepEqual([front.id, front.count, front.covers], [id, 4, ['a1', 'b1', 'a2']]);
    assert.equal((await list('?category=日常')).items.length, 1);
    assert.equal((await list('?category=悬疑')).items.length, 0);

    // 选的卡后来下架：别人看到的少一张，本人能看到是哪张、好去换。
    db.prepare('INSERT INTO card_visibility (card_id, author_hidden) VALUES (?, 1)').run('b1');
    const less = (await read('/api/card-lists/' + id, 'other')).body;
    assert.deepEqual([less.items.map(i => i.card_id), less.closed], [['a1', 'adult', 'a2'], 1]);
    assert.equal((await read('/api/card-lists/' + id, 'reader')).body.items.find(i => i.card_id === 'b1').closed, true);
    assert.equal((await call('PUT', '/api/card-lists/' + id, 'reader', draft(['a1', 'b1', 'c1']))).status, 400, '改的时候也要满足规则');
    db.prepare("DELETE FROM card_visibility WHERE card_id = 'b1'").run();
    assert.equal((await call('PUT', '/api/card-lists/' + id, 'other', draft())).status, 404);
    assert.equal((await call('PUT', '/api/card-lists/' + id, 'reader', draft(undefined, { title: '改过的标题', category: '恋爱' }))).status, 200);
    assert.deepEqual((await read('/api/card-lists/' + id)).body.items.map(i => i.card_id), ['a1', 'b1', 'c1']);

    assert.equal((await call('DELETE', '/api/card-lists/' + id, 'other', { reason: '看着不顺眼' })).status, 403);
    assert.equal((await call('DELETE', '/api/card-lists/' + id, 'reviewer', {})).status, 400);
    assert.equal((await call('DELETE', '/api/card-lists/' + id, 'reviewer', { reason: '介绍里有引战内容' })).status, 200);
    assert.equal((await read('/api/card-lists/' + id, 'other')).status, 404);
    assert.equal((await list()).items.length, 0);
    const mine = await list('?mine=1', 'reader');
    assert.deepEqual([mine.items[0].status, mine.items[0].removed_reason], ['removed', '介绍里有引战内容']);
    assert.equal(mine.me.can_write, false, '被下架也占这一周的名额');

    // 自己删掉也占名额，下一周才能再写。
    const own = (await call('POST', '/api/card-lists', 'other', draft())).body.id;
    assert.equal((await call('DELETE', '/api/card-lists/' + own, 'other')).status, 200);
    assert.equal((await list('?mine=1', 'other')).items.length, 0);
    assert.equal((await call('POST', '/api/card-lists', 'other', draft())).status, 409);
    db.prepare('UPDATE card_lists SET week_start = week_start - 7 * 86400 WHERE id = ?').run(own);
    assert.equal((await call('POST', '/api/card-lists', 'other', draft())).status, 201);

    assert.deepEqual(db.prepare("SELECT action, COUNT(*) n FROM operation_logs WHERE target_type = 'card_list' GROUP BY action ORDER BY action").all().map(r => r.action + r.n),
        ['create_card_list3', 'delete_own_card_list1', 'moderator_remove_card_list1', 'update_card_list1']);
});

test('书单翻页：按时间从新到旧，接着往下取不重不漏', async t => {
    const { db, user, read } = await startForum(t);
    const add = db.prepare("INSERT INTO card_lists (id, user_id, week_start, category, title, intro, created_at, updated_at) VALUES (?, ?, 0, '综合', ?, ?, ?, ?)");
    for (let i = 0; i < 30; i++) { const at = new Date(Date.UTC(2026, 0, 1 + (i >> 1))).toISOString(); add.run('list-' + String(i).padStart(2, '0'), user('writer' + i), '第' + i + '个', intro, at, at); }
    const seen = [];
    for (let next = ''; next !== null;) { const page = (await read('/api/card-lists?before=' + encodeURIComponent(next))).body; seen.push(...page.items.map(l => l.id)); next = page.next; }
    assert.equal(seen.length, 30);
    assert.deepEqual(seen, [...seen].sort().reverse());
});
