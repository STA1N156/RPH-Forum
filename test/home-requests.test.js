// 首页第一次打开要发多少请求：脚本和样式由服务器拼成几份，下面几个栏目一次取齐。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { startForum } = require('./forum-server.cjs');

const publicFile = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');
const inHead = (html, pattern) => [...html.split('</head>')[0].matchAll(pattern)].map(match => match[1]);
const STYLES = /<link rel="stylesheet" href="([^"]+)"/g;
const SCRIPTS = /<script\b[^>]*\bsrc="([^"]+)"/g;

test('线上把首页的脚本和样式拼成几份发，内容和先后与源文件一致，单独访问照常', async t => {
    const { base } = await startForum(t, { HOME_BUNDLES: '1' });
    const page = await fetch(base + '/').then(res => res.text());
    const styles = inHead(page, STYLES), scripts = inHead(page, SCRIPTS);
    assert.ok(styles.length + scripts.length <= 5, '首页只该剩几个文件：' + [...styles, ...scripts].join(' '));

    for (const [served, pattern] of [[styles, STYLES], [scripts, SCRIPTS]]) {
        let text = '';
        for (const url of served.filter(url => url.startsWith('/plaza-'))) {
            const res = await fetch(base + url);
            assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
            text += await res.text();
        }
        let at = 0;
        const alone = served.map(url => url.split('?')[0]);
        for (const file of inHead(publicFile('index.html'), pattern).map(url => url.split('?')[0])) {
            if (alone.includes(file)) continue;
            const body = publicFile(file.slice(1));
            const found = text.indexOf(body, at);
            assert.ok(found >= at, file + ' 应当原样按先后拼在里面');
            at = found + body.length;
            assert.equal(await fetch(base + file).then(res => res.text()), body);
        }
        if (pattern === SCRIPTS) assert.doesNotThrow(() => new vm.Script(text));
    }

    // 到取第一栏作品的脚本为止单独一份，不用等后面的下载完。
    const early = page.match(/<script defer[^>]*data-preload-newest[^>]*src="(\/plaza-1\.js[^"]*)"/)[1];
    const files = [...(await fetch(base + early).then(res => res.text())).matchAll(/^\/\* ([\w.-]+\.js) \*\/$/gm)].map(match => match[1]);
    assert.equal(files.at(-1), 'square-hub.js');
    // 刚更新完，旧页面带着旧版本号来，给新内容，但不让浏览器长期存着。
    assert.equal((await fetch(base + '/plaza-1.js?v=0000000000000000')).headers.get('cache-control'), 'no-cache');
    assert.equal((await fetch(base + '/plaza-9.js')).status, 404);
});

test('本机仍然一个个文件发', async t => {
    const { base } = await startForum(t);
    const page = await fetch(base + '/').then(res => res.text());
    const files = html => [...inHead(html, STYLES), ...inHead(html, SCRIPTS)].map(url => url.split('?')[0]);
    assert.deepEqual(files(page), files(publicFile('index.html')));
    assert.equal((await fetch(base + '/plaza-1.js')).status, 404);
});

test('几个栏目一次取齐，和一栏一栏取的完全一样，不多给也不少给', async t => {
    const { db, user, read } = await startForum(t);
    const writer = user('写手'), moderator = user('审核员');
    user('读者');
    db.prepare('UPDATE users SET is_moderator = 1 WHERE id = ?').run(moderator);
    const add = db.prepare(`INSERT INTO character_cards (id, name, uploader_user_id, review_status, reviewed_at, is_featured, creator_notes, avatar_url, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, '', '{}')`);
    const now = new Date().toISOString();
    for (const [id, status, featured, notes] of [['a', 'approved', 1, '#日常'], ['b', 'approved', 0, '#冒险'], ['c', 'pending', 1, '#日常'],
        ['d', 'rejected', 0, '#日常'], ['e', 'approved', 1, '#R18']]) add.run(id, '作品' + id, writer, status, now, featured, notes);

    const sorts = ['daily', 'featured', 'weekly', 'monthly'];
    for (const who of [undefined, '读者', '写手', '审核员']) {
        for (const query of ['limit=42', 'limit=42&exclude_r18=1', 'limit=1', 'limit=42&blocked_authors=' + encodeURIComponent(JSON.stringify([writer]))]) {
            const together = await read('/api/card-shelves?sorts=' + sorts.join(',') + '&' + query, who);
            assert.equal(together.status, 200);
            assert.equal(together.cache, 'private, no-store');
            assert.deepEqual(Object.keys(together.body), sorts);
            for (const sort of sorts)
                assert.deepEqual(together.body[sort], (await read(`/api/cards?view=list&shelf=1&sort=${sort}&${query}`, who)).body, `${who || '游客'} ${sort} ${query}`);
        }
    }
    const all = await read('/api/card-shelves?sorts=weekly,featured&limit=42');
    assert.ok(all.body.weekly.length > 1);
    assert.ok(all.body.featured.every(card => card.review_status === 'approved'));

    for (const [query, message] of [['sorts=', /栏目参数无效/], ['sorts=daily,random', /栏目参数无效/], ['sorts=daily,mine', /栏目参数无效/],
        ['sorts=daily,weekly&blocked_authors=abc', /屏蔽设置格式无效/]]) {
        const bad = await read('/api/card-shelves?' + query);
        assert.equal(bad.status, 400);
        assert.match(bad.body.error, message);
    }
});

// 拼在一起以后，有一处老手机不认识的写法，整份脚本都不会执行，页面就是白的。
test('首页的脚本不用 iOS 16.4 以前不认识的写法', () => {
    const files = inHead(publicFile('index.html'), SCRIPTS).map(url => url.split('?')[0].slice(1));
    assert.ok(files.length > 20);
    for (const file of files) {
        const code = publicFile(file);
        assert.doesNotMatch(code, /\(\?<[=!]/, file + ' 里有正则后行断言');
        assert.doesNotMatch(code, /\bstatic\s*\{/, file + ' 里有类静态块');
    }
});
