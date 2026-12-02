const test = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('../public/card-list-copy.js');

test('inline, adjacent and repeated hashtags leave the author’s opening sentences intact', () => {
    const card = {
        creator_notes: '7000+世界书，附带完整地图，自带战斗系统。 #RPG#大世界 #西幻 #RPG\n\n一张日系后宫恋爱奇幻冒险的沙盒卡。\n- 五十五座城市。',
        description: '<!doctype html><style>body { color: #fff }</style>'
    };
    assert.deepEqual(read(card), {
        tags: ['RPG', '大世界', '西幻'],
        excerpt: '7000+世界书，附带完整地图，自带战斗系统。 一张日系后宫恋爱奇幻冒险的沙盒卡。'
    });
});

test('only explicit author hashtags become display tags, with a readable description as fallback', () => {
    assert.deepEqual(read({ creator_notes: '作者写的故事。', discovery_genre: '西幻' }), { tags: [], excerpt: '作者写的故事。' });
    assert.deepEqual(read({ creator_notes: '#公路旅行 #慢节奏\nCreated by X\n【RP-HUB 防盗标识】作者：X', description: '【开局】和同伴从车站出发。' }),
        { tags: ['公路旅行', '慢节奏'], excerpt: '【开局】和同伴从车站出发。' });
    assert.deepEqual(read({ creator_notes: '#奇幻', description: '<html>\nbody { color: red; }' }), { tags: ['奇幻'], excerpt: '' });
});

test('links and color literals in prose are preserved and never treated as tags', () => {
    const creator_notes = '打开 https://example.org/map#forest 查看地图，营地颜色 #ffeebb。 #地图，欢迎探索！';
    assert.deepEqual(read({ creator_notes }), {
        tags: ['地图'], excerpt: '打开 https://example.org/map#forest 查看地图，营地颜色 #ffeebb。欢迎探索！'
    });
    assert.deepEqual(read({ creator_notes: '#剧情\n这张卡有[地图](#说明)。' }), { tags: ['剧情'], excerpt: '这张卡有地图。' });
});

test('code is never rendered as a listing synopsis and long notes stop after two sentences', () => {
    assert.equal(read({ creator_notes: '第一句。第二句！第三句？' }).excerpt, '第一句。第二句！');
    assert.equal(read({ creator_notes: '只有一行介绍。\n```js\nconst color = "#abff99";' }).excerpt, '只有一行介绍。');
    assert.deepEqual(read({ creator_notes: '.cover { color: #ffc; }', description: '```js\nconsole.log("demo");' }), { tags: [], excerpt: '' });
    assert.equal(read({ description: '从这里开始，{{user}}会遇见许多伙伴。' }).excerpt, '从这里开始，{{user}}会遇见许多伙伴。');
    assert.deepEqual(read({ creator_notes: 'color: #fff;' }), { tags: [], excerpt: '' });
    assert.equal(read({ creator_notes: '长'.repeat(220) }).excerpt, '长'.repeat(139) + '…');
});

test('expanded shelf excerpts continue through paragraphs and still omit tags, credits and source', () => {
    const card = { creator_notes: '#西幻\n第一句。第二句！\n\n第三句。\n- 第四句。\nCreated by someone\n```js\nlet hidden' };
    assert.deepEqual(read(card, { expanded: true }), { tags: ['西幻'], excerpt: '第一句。第二句！ 第三句。 第四句。' });
    assert.equal(read({ description: '星🌠'.repeat(160) }, { expanded: true }).excerpt, '星🌠'.repeat(119) + '星…');
});
