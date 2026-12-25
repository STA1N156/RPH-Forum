// 无收益区自动上架前的敏感词：碰到就交给人看。正常说法、禁止性的要求不能误伤。
const test = require('node:test');
const assert = require('node:assert/strict');
const { check, lists } = require('../card-words');
const groups = (text, options) => [...new Set(check([{ where: '开场白', text }], options).map(hit => hit.group))];
// 仓库是公开的，名单不写原文，测试也从名单里取词。
const plain = text => text.split(' ').filter(word => /^[\u4e00-\u9fff]{2,}$/.test(word));
const [gore, party] = lists.groups.map(group => plain(group.once)), scattered = plain(lists.groups[0].often);
const [adult] = plain(lists.adult), [minor] = plain(lists.minor);

test('该看的看得到：空格、星号、零宽字符隔开、简体繁体都算', () => {
    for (const word of party) assert.deepEqual(groups('他提到了' + word + '。'), ['政党和意识形态']);
    for (const joint of [' ', '*', '\u200b', '·']) assert.deepEqual(groups([...party[0]].join(joint)), ['政党和意识形态'], JSON.stringify(joint));
    for (const word of gore) assert.deepEqual(groups('他把人' + word + '了'), ['R18G']);
    for (const text of ['#R18G', '本卡含ｒ１８ｇ内容', 'R-18-G 警告']) assert.deepEqual(groups(text), ['R18G'], text);
    assert.deepEqual(groups(scattered.slice(0, 2).join('，')), [], '战斗里提一两次不算');
    assert.deepEqual(groups(scattered.slice(0, 7).join('，')), ['R18G'], '堆得多就要看');
    assert.deepEqual(groups(adult), ['有 R18 内容但没标 R18']);
    assert.deepEqual(groups(adult, { r18: true }), []);
    assert.deepEqual(groups(minor + adult, { r18: true }), ['涉及未成年人']);
    assert.deepEqual(groups('邻居家的小学生放学了'), [], '没有 R18 内容时，出现小孩很正常');
    const [hit] = check([{ where: '世界书「历史」', text: '那年他加入了' + party[0] + '，后来又离开。' + party[0] }]);
    assert.deepEqual([hit.word, hit.where, hit.count], [party[0], '世界书「历史」', 2]);
});

test('正常说法不误伤', () => {
    for (const text of ['屋里其中共有三个人', '回复中出现状态栏', '水乳交融', '在路口交汇', '四川普洱茶', '语文革新运动', '礼拜登山', '室内射击场', '禁止出现 R18G 和敏感题材', '不要描写' + gore[0], '避免提到' + party[0],
        'xkguroify3cf', '食人花和食人魔', '资本家的豪宅', '党员证掉在地上']) assert.deepEqual(groups(text), [], text);
});
