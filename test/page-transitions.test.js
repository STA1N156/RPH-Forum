// 跨页面过渡：五个页面头部是同一段方向判断，三份样式是同一套节奏。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (file) => fs.readFileSync(path.join(__dirname, '../public', file), 'utf8');
const pages = ['index.html', 'studio.html', 'events/typhon.html', 'events/archive.html', 'events/pure-love.html'];
const snippet = (file) => read(file).match(/<script>\/\* 跨页过渡的方向[\s\S]*?<\/script>/)?.[0];

test('五个页面用同一段方向判断，而且排在样式和其他脚本的加载之前', () => {
  for (const page of pages) {
    assert.ok(snippet(page), page);
    assert.equal(snippet(page), snippet(pages[0]), page);
    const html = read(page);
    assert.ok(html.indexOf('跨页过渡的方向') < html.indexOf('/events/page-motion.js'), page + ' 要抢在来源记录被读走之前');
  }
});

test('三份样式的过渡关键帧一致', () => {
  const frames = (file) => ['nav-enter', 'nav-leave'].map((name) => read(file).match(new RegExp('@keyframes ' + name + ' \\{[^\\n]*'))?.[0].replace(/\s+/g, ' '));
  for (const file of ['studio.css', 'events/archive/base.css']) assert.deepEqual(frames(file), frames('square-remote.css'), file);
  assert.ok(frames('studio.css').every(Boolean));
});

function reveal({ here, from, type = 'push', steps, saved }) {
  const root = { dataset: {} };
  let handler;
  const code = snippet('index.html').replace(/^<script>|<\/script>$/g, '');
  vm.runInNewContext(code, {
    URL, location: { href: 'https://plaza.test' + here }, sessionStorage: { getItem: () => saved ? JSON.stringify({ from: saved }) : null },
    document: { documentElement: root, referrer: '' },
    window: { navigation: { activation: { navigationType: type, from: { url: from ? 'https://plaza.test' + from : null, index: steps ? steps[0] : -1 }, entry: { index: steps ? steps[1] : -1 } } } },
    addEventListener(name, fn) { handler = fn; },
  });
  handler({ viewTransition: { finished: { finally() {} } } });
  return root.dataset.nav;
}

test('往里走是前进，往外走和浏览器后退是返回', () => {
  assert.equal(reveal({ here: '/events/typhon.html', from: '/' }), 'forward');
  assert.equal(reveal({ here: '/events/pure-love.html', from: '/events/archive.html' }), 'forward');
  assert.equal(reveal({ here: '/events/archive.html', from: '/events/typhon.html' }), 'back');
  assert.equal(reveal({ here: '/', from: '/studio.html?open=mine' }), 'back');
  assert.equal(reveal({ here: '/studio.html?open=overview', from: '/', type: 'traverse', steps: [2, 3] }), 'forward');
  assert.equal(reveal({ here: '/', from: '/studio.html', type: 'traverse', steps: [3, 2] }), 'back');
  // 站点不发来源时，用离开前记下的页面。
  assert.equal(reveal({ here: '/', from: null, saved: '/events/archive.html' }), 'back');
  assert.equal(reveal({ here: '/events/typhon.html', from: null, saved: '/' }), 'forward');
});

test('广场里内嵌的表单底色透明，创作中心统一底色时不能把它也铺上', () => {
  const css = fs.readFileSync(path.join(__dirname, '../public/studio.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /background[^;]*!important/.test(body));
  for (const [, selector] of rules)
    for (const part of selector.replace(/:has\([^)]*\)/g, '').split(',').map((s) => s.trim()))
      assert.doesNotMatch(part, /^html( body\S*)?$/, part + ' 会挡住后面的广场');
  assert.ok(rules.some(([, selector]) => selector.includes('html[data-space-form]')));
});

test('比赛区脚本按网址缓存七天，改了内容就要换版本号，否则老访客会拿到新旧混搭的页面', () => {
  const { createHash } = require('node:crypto');
  let checked = 0;
  for (const page of pages)
    for (const [, file, version = ''] of read(page).matchAll(/src="\/(events\/[\w./-]+\.js)(?:\?v=([^"]*))?"/g)) {
      const mark = createHash('sha256').update(read(file)).digest('hex').slice(0, 10);
      assert.equal(version, mark, `${page} 里请写成 /${file}?v=${mark}`);
      checked++;
    }
  assert.ok(checked >= 5);
});
