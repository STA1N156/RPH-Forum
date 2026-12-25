// 无收益区：没查出东西的直接上架，查出来的进快审；公开但不计收益，只在无收益区里出现；审核台写明查到了什么。
const test = require('node:test');
const assert = require('node:assert/strict');
const { startForum } = require('./forum-server.cjs');
const { lists } = require('../card-words');

const card = (name, first = '你好，我是' + name, extra = {}) => ({
    name, description: name + '的简介', creator_notes: '#日常',
    data: { name, first_mes: first, extensions: { rp_hub_watermark: 'rp-hub' }, ...extra }
});
// 仓库是公开的，名单不写原文，测试也从名单里取词。
const plain = text => text.split(' ').find(word => /^[\u4e00-\u9fff]{2,}$/.test(word));
const [GORE, PARTY] = lists.groups.map(group => plain(group.once)), ADULT = plain(lists.adult);
const SCRIPT = '```html\n<div id="a"></div><script>fetch("https://api.maker.example/save",{method:"POST",body:x})</script>\n```';

async function forum(t) {
    const site = await startForum(t);
    const { db, user } = site;
    const ids = { 写手: user('写手'), 另一位: user('另一位'), 审核员: user('审核员'), 读者: user('读者') };
    db.prepare('UPDATE users SET is_certified_author = 1 WHERE id IN (?, ?)').run(ids.写手, ids.另一位);
    db.prepare('UPDATE users SET is_moderator = 1 WHERE id = ?').run(ids.审核员);
    const ok = async (method, path, who, data) => {
        const res = await site.call(method, path, who, data);
        assert.ok(res.status < 300, method + ' ' + path + ' → ' + res.status + ' ' + JSON.stringify(res.body));
        return res.body;
    };
    const queue = async name => (await ok('GET', '/api/cards?mine=1&view=list&limit=24&sort=latest' + (name ? '&queue=' + name : ''), '审核员'));
    const count = async name => Number((await site.call('GET', '/api/cards?mine=1&count_only=1' + (name ? '&queue=' + name : ''), '审核员')).total);
    const review = async (item, status, reason) => ok('PUT', '/api/admin/cards/' + item.id + '/review', '审核员', { status, reason, card_version: item.card_version });
    const credits = who => db.prepare('SELECT download_credits FROM users WHERE id = ?').pluck().get(ids[who]);
    const row = id => db.prepare('SELECT * FROM character_cards WHERE id = ?').get(id);
    return { ...site, ids, ok, queue, count, review, credits, row };
}

// 测试里不等每分钟两张的限制：直接换一位作者投。
const LAYOUT = '```html\n<style>.p{color:#fff}</style><div class="p">好感 {{hp}}</div>\n```';

test('没查出东西的直接上架：文字、普通界面和正则都行；公开但不计收益，只在无收益区出现', async t => {
    const { db, ok, queue, credits, row, ids, read } = await forum(t);
    await ok('POST', '/api/authors/' + ids.写手 + '/follow', '读者', { following: true });
    const before = credits('写手');
    const [text, info] = await ok('POST', '/api/cards', '写手', { ...card('纯文字'), zone: 'free', audience: 'female' });
    assert.equal(info.pending_review, false);
    assert.equal(info.quota.used, 1, '名额照样占一个');
    const [page] = await ok('POST', '/api/cards', '写手', { ...card('带界面', LAYOUT, { extensions: { rp_hub_watermark: 'rp-hub', regex_scripts: [{ scriptName: '状态', findRegex: '<状态>', replaceString: '<div class="s">$1</div>' }] } }), zone: 'free' });
    const [paid] = await ok('POST', '/api/cards', '另一位', { ...card('收益卡'), zone: 'revenue', audience: 'male' });
    assert.deepEqual([text.id, page.id, paid.id].map(id => row(id).review_status), ['unreviewed', 'unreviewed', 'pending'], '收益区照旧要审');
    assert.deepEqual([row(text.id).audience, row(paid.id).audience], ['female', 'male']);
    assert.ok(row(text.id).reviewed_at);
    assert.deepEqual((await queue('free')).length, 0, '直接上架的不进快审');
    assert.equal(credits('写手'), before, '不送下载次数');
    assert.equal(db.prepare('SELECT COUNT(*) FROM recommendation_publications WHERE first_at > 0').pluck().get(), 0);
    assert.equal(db.prepare('SELECT COUNT(*) FROM user_notifications WHERE user_id = ?').pluck().get(ids.读者), 0, '不打扰关注的人');

    await ok('PUT', '/api/admin/cards/' + paid.id + '/review', '审核员', { status: 'approved', card_version: (await queue('revenue'))[0].card_version });
    const names = async (path, who) => { const { body } = await read(path, who); return (Array.isArray(body) ? body : body.items || body.cards || []).map(item => item.name).sort(); };
    for (const who of [undefined, '读者', '审核员']) {
        assert.deepEqual(await names('/api/cards?zone=unreviewed&view=list&sort=newest&limit=24', who), ['带界面', '纯文字'].sort());
        for (const sort of ['latest', 'newest', 'random&seed=7', 'hot', 'favorites', 'daily', 'weekly', 'monthly']) assert.deepEqual(await names('/api/cards?view=list&limit=24&sort=' + sort, who), ['收益卡'], String(who) + ' ' + sort);
        const pool = JSON.stringify((await read('/api/cards?view=list&limit=24&sort=draw&seed=3', who)).body);
        assert.ok(!pool.includes(text.id) && !pool.includes(page.id), '抽卡抽不到');
        for (const path of ['/api/cards?view=list&limit=24&shelf=1&sort=newest', '/api/cards?view=list&ranking=1&sort=hot&limit=24', '/api/cards?view=list&limit=24&q=的&search_scope=work', '/api/cards?view=list&limit=24&tag=日常']) assert.deepEqual(await names(path, who), ['收益卡'], path);
    }
    assert.deepEqual(await names('/api/cards?view=list&limit=24&sort=following', '读者'), [], '关注的动态里也不出现');
    assert.doesNotMatch(JSON.stringify((await read('/api/showcase')).body), /纯文字|带界面/);
    const author = (await read('/api/authors/' + ids.写手, '读者')).body;
    assert.deepEqual([author.card_count, author.unreviewed_count], [0, 2]);
    assert.equal((await ok('GET', '/api/user/creator-stats', '写手')).public_cards, 2);
    const left = credits('读者');
    await ok('POST', '/api/cards/' + text.id + '/download', '读者', {});
    assert.equal(credits('读者'), left, '下载不花次数');
});

test('查出脚本、外部资源、敏感词的进快审，写明在哪；作者看不到查到了什么词', async t => {
    const { db, call, ok, queue, count, review, row } = await forum(t);
    const certify = db.prepare('UPDATE users SET is_certified_author = 1 WHERE username = ?');
    const told = {};
    const post = async (who, item) => { certify.run(who); const [saved, info] = await ok('POST', '/api/cards', who, { ...item, zone: 'free' }); told[item.name] = Boolean(info.has_words); assert.doesNotMatch(JSON.stringify([saved, info]), /政党和意识形态/); return saved; };
    const script = await post('写手', card('带脚本', SCRIPT));
    const image = await post('写手', card('外链图', '<div><img src="https://pic.maker.example/a"></div>'));
    const words = await post('另一位', card('涉政', '他翻开那本讲' + [...PARTY].join(' ') + '历史的书。'));
    const gore = await post('另一位', card('血腥', '凶手把尸体' + GORE + '了。'));
    const adult = await post('读者', { ...card('没标分级', '她的' + ADULT + '……'), creator_notes: '#日常' });
    const tagged = await post('读者', { ...card('标了分级', '她的' + ADULT + '……'), creator_notes: '#R18 #日常' });
    assert.deepEqual([script, image, words, gore, adult, tagged].map(item => row(item.id).review_status), ['pending', 'pending', 'pending', 'pending', 'pending', 'unreviewed']);
    // 广场只认 #R18 这个写法。写成别的样子，没登录的人也看得到，所以不算标过。
    const odd = await post('审核员', { ...card('标签写错', '她的' + ADULT + '……'), creator_notes: '#R-18' });
    const cover = await post('审核员', { ...card('外部封面'), avatar_url: 'https://pic.maker.example/cover.png' });
    assert.deepEqual([odd, cover].map(item => row(item.id).review_status), ['pending', 'pending']);
    assert.deepEqual((await ok('GET', '/api/moderation/cards/' + cover.id + '/scan', '审核员')).why, [{ where: '封面', reason: '用了外部图片' }]);
    assert.deepEqual([told.带脚本, told.涉政, told.标了分级], [false, true, false], '只告诉作者有词要看，不说是哪个');
    const faces = Object.fromEntries((await queue('free')).map(item => [item.name, item.scan]));
    assert.deepEqual(faces.带脚本.why, [{ where: '开场白', reason: '有脚本' }]);
    assert.deepEqual(faces.带脚本.alerts, [{ key: 'send', title: '会往外面的服务器发数据', sites: ['api.maker.example'] }]);
    assert.deepEqual(faces.外链图.why, [{ where: '开场白', reason: '有外部资源：pic.maker.example' }]);
    assert.deepEqual([faces.涉政.words, faces.血腥.words, faces.没标分级.words], [['政党和意识形态'], ['R18G'], ['有 R18 内容但没标 R18']]);
    const full = await ok('GET', '/api/moderation/cards/' + words.id + '/scan', '审核员');
    assert.deepEqual([full.words[0].word, full.words[0].where], [PARTY, '开场白']);
    assert.ok(full.words[0].around.includes('那本讲' + PARTY + '历史'));
    assert.deepEqual([await count('free'), await count('revenue')], [7, 0]);
    for (const who of ['另一位', '读者', undefined]) assert.ok([401, 403].includes((await call('GET', '/api/moderation/cards/' + words.id + '/scan', who)).status));
    assert.doesNotMatch(JSON.stringify(await ok('GET', '/api/cards?mine=1&owned=1&view=list&limit=24', '另一位')), /"scan"|政党/, '检查结果只给审核员看');
    await review((await queue('free')).find(item => item.name === '带脚本'), 'approved');
    assert.equal(row(script.id).review_status, 'unreviewed', '审核员看过没问题就放行');
    // 规则改过、以前投的没有存结果：打开时补查，敏感词也一起补。
    db.prepare('DELETE FROM card_scans').run();
    assert.equal((await queue('free')).find(item => item.name === '涉政').scan, null);
    assert.equal((await ok('GET', '/api/moderation/cards/' + words.id + '/scan', '审核员')).words[0].word, PARTY);
});

test('公开后改稿：干净的马上生效，改出脚本的先审、旧版照常公开', async t => {
    const { db, ok, call, queue, review, row, ids } = await forum(t);
    const [free] = await ok('POST', '/api/cards', '写手', { ...card('纯文字'), zone: 'free' });
    await ok('PUT', '/api/user/favorites/' + free.id, '读者', { favorited: true });
    assert.deepEqual((await ok('GET', '/api/user/favorites', '读者')).items.map(item => item.name), ['纯文字']);
    const edit = async data => { const open = await ok('GET', '/api/cards/' + free.id, '写手'); return call('PUT', '/api/cards/' + free.id, '写手', { ...data, card_version: open.card_version }); };
    assert.equal((await edit({ zone: 'revenue' })).status, 400, '公开之后不能直接换区');
    const plain = await edit({ data: card('纯文字', '新的开场白').data, reupload_replace: true });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.match(row(free.id).data, /新的开场白/);
    assert.equal(row(free.id).review_status, 'unreviewed');
    assert.equal(db.prepare('SELECT type FROM user_notifications WHERE user_id = ? AND card_id = ?').pluck().get(ids.读者, free.id), 'card_update', '收藏的人收得到更新');
    assert.equal((await queue('free')).length, 0);

    assert.equal((await edit({ name: '改名', data: card('改名', SCRIPT).data, reupload_replace: true })).status, 200);
    assert.match(row(free.id).data, /新的开场白/, '没审完之前还是旧版');
    const [waiting] = await queue('free');
    assert.deepEqual([waiting.pending_revision.status, waiting.scan.why[0].reason], ['pending', '有脚本']);
    // 去掉脚本再交，直接生效，等着审的那份作废，改过的名字不丢。
    assert.equal((await edit({ data: card('改名', '第三版开场白').data, reupload_replace: true })).status, 200);
    assert.equal((await queue('free')).length, 0);
    assert.deepEqual([row(free.id).name, /第三版开场白/.test(row(free.id).data)], ['改名', true]);
    assert.equal(db.prepare('SELECT COUNT(*) FROM card_revisions WHERE card_id = ?').pluck().get(free.id), 0);
    // 审核员也能照常放行带脚本的新版。
    await edit({ data: card('改名', SCRIPT).data, reupload_replace: true });
    await review((await queue('free'))[0], 'approved');
    assert.match(row(free.id).data, /api\.maker\.example/);
    assert.equal(row(free.id).review_status, 'unreviewed');
});

test('被审核员退回或下架过的，改两笔也不会自动上架；删了重投、换区都一样，30 天后恢复', async t => {
    const { db, ok, call, queue, review, row, ids } = await forum(t);
    const post = async (who, name, body = {}) => (await ok('POST', '/api/cards', who, { ...card(name), zone: 'free', ...body }))[0];
    const edit = async (who, id, data) => { const open = await ok('GET', '/api/cards/' + id, who); return ok('PUT', '/api/cards/' + id, who, { ...data, card_version: open.card_version }); };
    const status = item => row(item.id).review_status;
    // 收益区退回的改投无收益区：先让人看一眼。改完再改也一样。
    const paid = await post('另一位', '收益区退回', { zone: 'revenue' });
    await review((await queue('revenue'))[0], 'rejected', '质量还差一些，建议多写一点人物细节');
    await edit('另一位', paid.id, { zone: 'free' });
    assert.equal(status(paid), 'pending');
    assert.deepEqual((await queue('free'))[0].scan.why, [{ where: '这张卡', reason: '之前被审核员退回或下架过' }]);
    await edit('另一位', paid.id, { description: '再改一笔' });
    assert.equal(status(paid), 'pending');
    assert.equal(status(await post('另一位', '别的卡')), 'unreviewed', '只是收益区退回，不影响 TA 别的卡');
    // 已经上架的被下架：改完要复核，之后投的也先过快审。
    const free = await post('写手', '先上架');
    await ok('PUT', '/api/moderation/cards/' + free.id + '/hold', '审核员', { action: 'hold', reason: '封面有问题' });
    await edit('写手', free.id, { description: '改过了' });
    assert.equal(db.prepare('SELECT moderation_state FROM card_visibility WHERE card_id = ?').pluck().get(free.id), 'revised');
    await ok('DELETE', '/api/cards/' + free.id, '写手');
    const again = await post('写手', '删了重投');
    assert.equal(status(again), 'pending');
    assert.match((await queue('free')).find(item => item.name === '删了重投').scan.why[0].reason, /30 天内/);
    db.prepare("UPDATE free_zone_watch SET until_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?").run(ids.写手);
    await edit('写手', again.id, { description: '过了一个月' });
    assert.equal(status(again), 'unreviewed');
});

test('关无审核区时退回的旧卡可以直接改投；没查成的交给人看，不挡投稿', async t => {
    const { db, ok, queue, row } = await forum(t);
    const [old] = await ok('POST', '/api/cards', '写手', { ...card('旧卡'), zone: 'revenue' });
    db.prepare("UPDATE character_cards SET review_status = 'rejected', rejection_reason = '无审核区已关闭，这张卡已下架。想继续公开，请编辑后提交正常审核。' WHERE id = ?").run(old.id);
    const open = await ok('GET', '/api/cards/' + old.id, '写手');
    await ok('PUT', '/api/cards/' + old.id, '写手', { zone: 'free', card_version: open.card_version });
    assert.equal(row(old.id).review_status, 'unreviewed');
    assert.deepEqual((await ok('GET', '/api/cards?zone=unreviewed&view=list&sort=newest&limit=24')).map(item => item.name), ['旧卡']);
    const huge = '<b '.repeat(3000);
    const [odd] = await ok('POST', '/api/cards', '写手', { ...card('写得很乱', huge), zone: 'free' });
    assert.equal(row(odd.id).review_status, 'pending');
    assert.equal((await queue('free'))[0].scan.alerts[0].key, 'unfinished');
});

test('无收益区真的没有收益：热度再高也换不成收益，评论不奖励，删掉也不留热度；收益区照旧', async t => {
    const { db, ok, call, row, ids, credits, queue, review } = await forum(t);
    const [free] = await ok('POST', '/api/cards', '写手', { ...card('无收益的卡'), zone: 'free' });
    const [paid] = await ok('POST', '/api/cards', '写手', { ...card('收益区的卡'), zone: 'revenue' });
    const reward = async () => ok('GET', '/api/user/newapi/reward', '写手');
    const heat = db.prepare('UPDATE character_cards SET views_count = ?, downloads_count = ? WHERE id = ?');
    heat.run(50000, 3000, free.id);
    let got = await reward();
    assert.deepEqual([got.card_heat, got.total_heat, got.heat_cookies, got.available_cookies, got.available_quota], [0, 0, 0, 0, 0], '热度再高也是零');
    assert.equal((await ok('GET', '/api/user/creator-stats', '写手')).heat, 0, '资料卡上的总热度和收益同一口径');

    const before = credits('读者'), own = credits('写手');
    await ok('POST', '/api/cards/' + free.id + '/download', '读者', {});
    const said = await call('POST', '/api/cards/' + free.id + '/comments', '读者', { content: '这张卡写得真不错，开场很有画面感' });
    assert.ok(said.status < 300, JSON.stringify(said.body));
    assert.deepEqual([credits('读者'), credits('写手')], [before, own], '下载不扣，评论不奖励，作者也不加');
    assert.equal((await reward()).total_heat, 0);

    // 收益区照旧：过审加 3 次下载，热度算收益。
    await review((await queue('revenue'))[0], 'approved');
    assert.equal(credits('写手'), own + 3);
    heat.run(1000, 50, paid.id);
    got = await reward();
    assert.ok(got.card_heat > 0 && got.heat_cookies > 0);
    // 删掉无收益区的卡，账号里不会留下热度，也不倒扣次数。
    await ok('DELETE', '/api/cards/' + free.id, '写手');
    const after = await reward();
    assert.deepEqual([after.card_heat, after.retained_heat, credits('写手')], [got.card_heat, 0, own + 3]);
    // 公开以后不能换到收益区，把攒下的热度带过去。
    const [other] = await ok('POST', '/api/cards', '另一位', { ...card('想换区'), zone: 'free' });
    const open = await ok('GET', '/api/cards/' + other.id, '另一位');
    assert.equal((await call('PUT', '/api/cards/' + other.id, '另一位', { zone: 'revenue', card_version: open.card_version })).status, 400);
    assert.equal(row(other.id).review_status, 'unreviewed');
});
