// 转场不能挡住下一次操作：可以随时打断，按下去的那一下要落到真正的按钮上。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page({ width = 1280 } = {}) {
  const listeners = {};
  const root = { dataset: {}, classList: { add() {} }, animate() {}, name: 'html' };
  const transitions = [];
  const hit = { target: null };
  const timers = [];
  const state = { modal: false };
  const CSS = { escape: String, supports: () => true };
  const document = {
    documentElement: root, body: {},
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    querySelector: (s) => (s === 'dialog:modal' && state.modal ? {} : null), querySelectorAll: () => [],
    elementFromPoint: () => hit.target,
    startViewTransition(update) {
      let finish;
      const finished = new Promise((resolve) => { finish = resolve; });
      const done = Promise.resolve().then(update);
      const t = { finished, ready: done, updateCallbackDone: done, skipped: 0, skipTransition() { this.skipped++; finish(); }, finish };
      transitions.push(t);
      return t;
    },
  };
  const window = { CSS };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/square-motion.js'), 'utf8'), {
    window, document, innerWidth: width, innerHeight: 800, matchMedia: () => ({ matches: false }), CSS, setTimeout: (fn) => timers.push(fn),
  });
  const fire = (type, event) => (listeners[type] || []).forEach((fn) => fn(event));
  const tick = async () => { timers.splice(0).forEach((fn) => fn()); await flush(); };
  return { motion: window.SquareMotion, root, document, transitions, hit, fire, state, tick, main: () => ({ style: {}, animate() {} }) };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('换页动画没放完又换页：旧动画立刻收尾，新动画照常开始，两次更新都生效', async () => {
  const p = page();
  const main = p.main();
  const seen = [];
  p.motion.swap(() => seen.push('探索'), { main });
  await flush();
  assert.equal(p.root.dataset.swap, 'ltr');
  p.motion.swap(() => seen.push('榜单'), { main, dir: 'rtl' });
  assert.equal(p.transitions[0].skipped, 1);
  await flush();
  assert.deepEqual(seen, ['探索', '榜单']);
  assert.equal(p.transitions.length, 2);
  assert.equal(p.root.dataset.swap, 'rtl');
  assert.equal(main.style.viewTransitionName, 'wx-main', '旧动画收尾不能清掉新动画的名字');
  p.transitions[1].finish();
  await flush();
  assert.equal(main.style.viewTransitionName, '');
  assert.equal(p.root.dataset.swap, undefined);
});

test('动画期间按下去：立刻结束动画，鼠标的点击转交给底下的按钮', async () => {
  const p = page();
  const clicks = [];
  p.hit.target = { closest: () => ({ click: () => clicks.push('榜单') }) };
  p.motion.swap(() => {}, { main: p.main() });
  await flush();
  p.fire('pointerdown', { target: p.root });
  assert.equal(p.transitions[0].skipped, 1);
  let stopped = false;
  p.fire('click', { target: p.root, clientX: 1, clientY: 1, stopImmediatePropagation() { stopped = true; } });
  assert.deepEqual(clicks, ['榜单']);
  assert.ok(stopped);
  // 没有动画时一切照旧，不会多点一次。
  p.fire('pointerdown', { target: p.root });
  p.fire('click', { target: p.root, clientX: 1, clientY: 1, stopImmediatePropagation() {} });
  assert.deepEqual(clicks, ['榜单']);
});

test('触屏的点击已经落到真按钮上时不重复触发', async () => {
  const p = page({ width: 390 });
  const clicks = [];
  p.hit.target = { closest: () => ({ click: () => clicks.push('多余的一次') }) };
  p.motion.swap(() => {}, { main: p.main() });
  await flush();
  p.fire('pointerdown', { target: p.root });
  p.fire('click', { target: { real: true }, clientX: 1, clientY: 1, stopImmediatePropagation() { throw new Error('不能拦真按钮'); } });
  assert.deepEqual(clicks, []);
});

const shelf = (...tops) => {
  const cards = tops.map((top) => ({ top, style: {}, getBoundingClientRect: () => ({ top, bottom: top + 300, height: 300 }) }));
  return { cards, main: { querySelectorAll: () => cards }, frozen: () => cards.filter((c) => c.style.contentVisibility === 'hidden').map((c) => c.top) };
};

test('弹窗打开时只冻住屏幕外的卡片，高度写死；看得见的和贴着边的不动', () => {
  const p = page({ width: 390 }); // 屏高 800
  const s = shelf(-900, -320, 100, 500, 830, 1200);
  p.motion.hold(s.main);
  assert.deepEqual(s.frozen(), [-900, 1200]);
  assert.equal(s.cards[0].style.height, '300px');
  assert.deepEqual(s.cards[2].style, {});
  p.motion.letGo();
  assert.deepEqual(s.frozen(), []);
  assert.equal(s.cards[0].style.height, '');
});

test('弹窗关上后由近到远分批放开；上面还有弹窗时先不放', async () => {
  const p = page({ width: 390 });
  const s = shelf(...Array.from({ length: 20 }, (_, i) => 900 + (19 - i) * 300));
  p.motion.hold(s.main);
  assert.equal(s.frozen().length, 20);
  p.state.modal = true;
  p.motion.thaw();
  await p.tick();
  assert.equal(s.frozen().length, 20, '还有弹窗开着');
  p.state.modal = false;
  p.motion.thaw();
  await p.tick();
  assert.equal(s.frozen().length, 12);
  assert.ok(Math.min(...s.frozen()) > 900 + 7 * 300, '先放开离屏幕最近的');
  await p.tick();
  await p.tick();
  assert.deepEqual(s.frozen(), []);
});

test('放开到一半又要重新排列：立刻全部放开，剩下的计时不再动别的弹窗冻住的内容', async () => {
  const p = page({ width: 390 });
  const s = shelf(...Array.from({ length: 20 }, (_, i) => 900 + i * 300));
  p.motion.hold(s.main);
  p.motion.thaw();
  await p.tick();
  assert.equal(s.frozen().length, 12);
  p.motion.letGo();
  assert.deepEqual(s.frozen(), []);
  p.motion.hold(s.main);
  await p.tick();
  assert.equal(s.frozen().length, 20);
});

test('页面样式不再有会逐帧重算整个详情页的继承色渐变', () => {
  for (const file of ['square-polish.css', 'square-reader.css', 'square-remote.css', 'square-hub.css']) {
    const css = fs.readFileSync(path.join(__dirname, '../public', file), 'utf8');
    assert.ok(!/transition:[^;]*--tone/.test(css), file);
  }
});
