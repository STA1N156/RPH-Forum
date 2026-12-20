const test = require('node:test');
const assert = require('node:assert/strict');
const { read, authorNotes, detailNotes } = require('../public/card-list-copy.js');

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

test('陈意非的版本记录有正序和倒序，更新只取标题对应行，其他段落仍在作者全文中', () => {
    const latest = '开场图迁图床瘦身约1.1MB；新增世界配方码与模板；总枢补单条启停/字数统计/导出动态书与导演快控；人物背包加筛选；修删楼回滚3处暗坑';
    const world = [
        '可以把这张卡玩成任何你想玩的卡。', '', '可以自己在 UI 里反写世界书。',
        'V1.15：' + latest, ...Array.from({ length: 15 }, (_, i) => 'V1.' + (14 - i) + '：旧版记录')
    ].join('\n');
    const cases = [
        ['你的世界V1.15', world, 'V1.15', latest],
        ['大神话 V1.4（QTE战斗）', 'V1.1:修复剧情节点不更新的BUG\nV1.2：修复手机端交锋界面BUG\nV1.3：再次修复了玩家玩的太爽的BUG\nV1.4:加入仙剑人物系列立绘，QTE新增两种模式',
            'V1.4', '加入仙剑人物系列立绘，QTE新增两种模式'],
        ['三国：无限 流畅版', '更新：将文件压缩至9MB，世界书依旧是15000+条。非远程', '', '将文件压缩至9MB，世界书依旧是15000+条。非远程'],
        ['灰冠学院V1.1', 'V1.1：优化世界书，减少误触发\n一年学院，一年战争。你是新来的导师。', 'V1.1', '优化世界书，减少误触发'],
        ['综武:大江湖V1.31', 'V1.3-V1.31： UI修复\nV1.2-v1.3:增加四部小说', 'V1.31', 'UI修复'],
    ];
    for (const [name, body, version, text] of cases) {
        const creator_notes = '#剧情#沙盒\n' + body;
        const card = { name, creator_notes };
        assert.deepEqual(authorNotes(creator_notes, name), { text: body, update: { version, text } });
        assert.deepEqual(read(card, { expanded: true }).update, { version, text });
        assert.equal(Object.hasOwn(read(card), 'update'), false);
    }
});

test('版本按段比较，标题指明版本后不借用另一版的说明', () => {
    const notes = 'V1.4：旧版\nv1.10：新版\nV1.1：初版';
    assert.deepEqual(authorNotes(notes).update, { version: 'V1.10', text: '新版' });
    assert.deepEqual(authorNotes(notes, '故事 v1.1').update, { version: 'V1.1', text: '初版' });
    assert.equal(authorNotes(notes, '故事 V1.11').update, null);
    assert.deepEqual(authorNotes('V2.1重制版：重新绘制地图').update, { version: 'V2.1', text: '重新绘制地图' });
    assert.deepEqual(authorNotes('v1.1 修复手机排版').update, { version: 'V1.1', text: '修复手机排版' });
    for (const text of ['修复卡顿', '优化地图拖动']) {
        assert.deepEqual(authorNotes(text).update, { version: '', text });
    }
    for (const raw of [null, '#更新#故事', '下一次更新：见 V2.0', '建议使用 V1.10 以上', 'V2.0', '更新中', '1.1MB 的开场图']) {
        assert.equal(authorNotes(raw).update, null);
    }
});

test('作者全文按原段保留网址锚点、颜色和代码，代码后的文字也显示，尾部平台标记不显示', () => {
    const body = [
        '打开 https://example.org/map#forest 或 [地图](#说明)，颜色 #ffeebb，按 `#start`。',
        '', '```js', 'const selector = "#id";', 'V9.9：这一行是代码', '```',
        '<style>', '#title { color: #fff; }', '</style>', 'V1.2：修复地图。', '完整段落'.repeat(200)
    ].join('\n');
    const raw = '#冒险，' + body.replace('完整段落', '#故事 完整段落') + '\n【RP-HUB 防盗标识】作者：示例\n防盗码：示例';
    assert.deepEqual(authorNotes(raw.replaceAll('\n', '\r\n')), {
        text: body, update: { version: 'V1.2', text: '修复地图。' }
    });
    assert.deepEqual(authorNotes('#标签 #标签'), { text: '', update: null });
});

test('最近更新预览最多 140 个字符，不把联系方式、署名或源码带到列表', () => {
    const text = '星🌠'.repeat(100);
    const card = { creator_notes: 'V1.0：' + text };
    assert.equal(read(card, { expanded: true }).update.text, '星🌠'.repeat(69) + '星…');
    assert.equal(authorNotes(card.creator_notes).update.text, text);
    for (const tail of ['交流群：12345678', '作者：某人', 'https://example.org/map', '联系 mail@example.org', '`#code`']) {
        const creator_notes = 'V1.1：优化地图。' + tail + '\nCreated by someone\n```js\nlet secret';
        const expanded = read({ creator_notes }, { expanded: true });
        assert.deepEqual(expanded.update, { version: 'V1.1', text: '优化地图。' });
        assert.equal(expanded.excerpt, 'V1.1：优化地图。');
        assert.ok(authorNotes(creator_notes).text.includes(tail));
    }
    assert.equal(Object.hasOwn(read({ creator_notes: '更新：交流群：12345678' }, { expanded: true }), 'update'), false);
});

test('只有摘要取自作者备注时才按需标记，作品简介、署名和纯标签不算备注', () => {
    const description = '这是简介。';
    const card = { description, creator_notes: '#剧情\n第一句。第二句！第三句。' };
    assert.equal(Object.hasOwn(read(card), 'has_note'), false);
    assert.deepEqual(read(card, { author: true }), { tags: ['剧情'], excerpt: '第一句。第二句！', intro: description, has_note: true });
    assert.deepEqual(read(card, { author: true, expanded: true }), {
        tags: ['剧情'], excerpt: '第一句。第二句！第三句。', intro: description, has_note: true
    });
    for (const creator_notes of ['', '#剧情', '作者：某人', '交流群：12345678', '```js\nlet x']) {
        const result = read({ creator_notes, description }, { author: true });
        assert.equal(result.excerpt, description);
        assert.equal(Object.hasOwn(result, 'has_note'), false);
    }
    assert.deepEqual(read({ creator_notes: 'V1.4：修复地图' }, { author: true, expanded: true }), {
        tags: [], excerpt: 'V1.4：修复地图', has_note: true, update: { version: 'V1.4', text: '修复地图' }
    });
});

test('标签、备注、互动简介分开。只读 HTML 正文，忽略控件、源码和联系方式', () => {
    const card = {
        creator_notes: '#冒险\nV1.2：修复存档。',
        description: '<!doctype html><head><title>标题</title><style>.css{}</style></head><body>' +
            '<script>var n=1</script><p hidden>隐藏字</p><div style="display: none">不可见</div>' +
            '<button>下一页</button><p>森林与<b>雪山</b> &amp; 海洋。</p><div>今天去旅行。交流群：12345678</div></body>'
    };
    for (const expanded of [false,true]) {
        const result = read(card, {author:true, expanded});
        assert.equal(result.intro, '森林与雪山 & 海洋。 今天去旅行。');
        assert.equal(result.excerpt, 'V1.2：修复存档。');
        assert.deepEqual(result.tags, ['冒险']);
        assert.equal(result.update?.text, expanded ? '修复存档。' : undefined);
    }
    assert.equal(read({description:card.description}, {author:true}).excerpt, '森林与雪山 & 海洋。 今天去旅行。');
});
test('纯备注、同文和代码不多发一份简介，单独的简介最多 140 字', () => {
    const preview = description => read({creator_notes:'作者的话。', description}, {author:true});
    for (const text of ['', ' 作者的 话。 ', '<style>hello</style>', '<script>hello</script>']) {
        assert.equal(preview(text).intro, undefined);
    }
    const text = '第一句。第二句。第三句。';
    assert.deepEqual(read({creator_notes:'#同文\n' + text, description:text}, {author:true}), {tags:['同文'],excerpt:text});
    assert.equal(preview('星🌠'.repeat(150)).intro, '星🌠'.repeat(69) + '星…');
});

test('纯表情附言与简介并存，标签、代码和链接分别处理', () => {
    const card = { creator_notes: '#蓝海#🌊 #蓝海\n✨🎉', description: '看海的日子。' };
    assert.deepEqual(read(card, { author: true }), {
        tags: ['蓝海','🌊'], excerpt: '✨🎉', has_note: true, intro: card.description
    });
    assert.deepEqual(detailNotes({ creator_notes: '#地图#🧭\nhttps://example.org/#link 颜色 #fff `#id`\n#旅行' }), {
        tags: ['地图', '🧭', '旅行'], text: 'https://example.org/#link 颜色 #fff `#id`'
    });
    assert.equal(read({creator_notes:'#地图\n📮 交流群：12345678'}, {author:true}).excerpt, '');
});
