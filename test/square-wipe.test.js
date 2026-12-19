const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const source = ["square-reading.js", "square-motion.js", "square.js"]
  .map((file) => readFileSync(join(__dirname, "../public", file), "utf8"))
  .join("\n;");

// Run the actual history listener, reading mixin and motion helpers against a
// small browser stub. The catalogue request stays pending during navigation.
function page({ width = 390, native = false } = {}) {
  const events = {}, calm = { matches: false }, effects = [];
  const entries = [null];
  let position = 0, options;
  const history = {
    get state() { return entries[position]; },
    replaceState(state) { entries[position] = structuredClone(state); },
    pushState(state) { entries.splice(++position, Infinity, structuredClone(state)); },
    go(n) {
      assert.ok(position + n >= 0 && position + n < entries.length);
      position += n;
      events.popstate({ state: this.state });
    },
    back() { this.go(-1); },
  };
  const element = (name) => ({
    style: {}, dataset: {}, classList: { add() {} }, scrollTop: 0,
    querySelector: (selector) => selector === ".wrap" ? element("wrap") : null,
    // 新页面那一层的刷子从哪边开始刷，记成方向；旧页面那一层只是跟着退，不单独记。
    animate([start], timing) {
      if (start.maskPosition) {
        const dir = start.maskPosition.startsWith("100%") ? "ltr" : "rtl";
        return effects.push([name, timing.pseudoElement, dir]);
      }
      if (timing?.pseudoElement) return;
      if (name === "main" && /translateX\(-?18px\)/.test(start.transform))
        return effects.push([name, undefined, start.transform.includes("-18px") ? "ltr" : "rtl"]);
      effects.push(start.transform);
    },
  });
  const document = {
    documentElement: element("root"),
    addEventListener() {},
    querySelector: (selector) => selector === ".ob" && document.touring ? {} : null,
    querySelectorAll: () => [],
  };
  if (native) document.startViewTransition = (update) => {
    const ready = Promise.resolve().then(update);
    return { ready, finished: ready, updateCallbackDone: ready };
  };
  const nextTick = (fn) => Promise.resolve().then(fn);
  vm.runInNewContext(source, {
    history, document, innerWidth: width, matchMedia: () => calm,
    window: { addEventListener(name, cb) { events[name] = cb; } },
    location: { hash: "#home", search: "" }, URLSearchParams,
    CSS: { escape: String }, cancelAnimationFrame() {}, setTimeout() {},
    Vue: {
      markRaw: (value) => value, nextTick,
      createApp(config) { options = config; return { component() {}, directive() {}, mount() {} }; },
    },
    sectionsMixin: {}, hubMixin: {}, remoteMixin: {sortFromLink: () => undefined}, noticeMixin: {},
    SquareDraw: {}, SquareDiscussion: {}, SquareReader: {},
    SquareAPI: { api: async () => ({}), catalog: () => new Promise(() => {}) },
  });
  const reading = options.mixins[0];
  const panel = {
    open: false,
    showModal() { this.open = true; },
    close() { this.open = false; setImmediate(() => app.closePanel()); },
  };
  const app = {
    ...options.data(), ...options.methods, ...reading.data(), ...reading.methods,
    $refs: { main: element("main"), panel }, $nextTick: nextTick,
    sorts: ["综合排序"], pages: 1, needsR18: () => false,
    byId: new Map([["a", { id: "a" }], ["b", { id: "b" }]]),
  };
  Object.defineProperty(app, "detailOpen", { get: options.computed.detailOpen });
  options.mounted.call(app);
  async function act(fn) {
    effects.length = 0;
    await fn();
    await new Promise(setImmediate);
    await new Promise(setImmediate);
    return effects.slice();
  }
  return { app, document, calm, history, act };
}

test("桌面打开时只显示图标，展开后切页不收回，手机独立使用抽屉", async () => {
  const { app, act } = page({ width: 1364 });
  assert.equal(app.mini, true);
  app.collapse();
  assert.equal(app.mini, false);
  await act(() => app.go("探索"));
  assert.equal(app.mini, false);
  app.collapse();
  assert.equal(app.mini, true);
  app.width = 390;
  assert.equal(app.drawer, false);
  app.drawer = true;
  app.collapse();
  assert.equal(app.drawer, false);
  assert.equal(app.mini, true);
});

const wipe = (dir) => [["main", undefined, dir]];
const sweep = (dir) => [["root", "::view-transition-new(wx-main)", dir]];
for (const native of [false, true]) {
  test(native ? "桌面视图过渡新旧两层一起动，前进后退方向相反" : "手机底栏无视图过渡时保留前进后退方向", async () => {
    const { app, history, act } = page({ native, width: native ? 1440 : 390 });
    const swept = native ? sweep : wipe;
    app.main.scrollTop = 640;
    assert.deepEqual(await act(() => app.go("榜单")), swept("ltr"));
    assert.equal(app.tab, "排行榜");
    app.main.scrollTop = 330;
    await act(() => app.go("赛事"));
    assert.deepEqual(await act(() => history.go(-2)), swept("rtl"));
    assert.equal(app.main.scrollTop, 640);
    assert.deepEqual(await act(() => history.go(1)), swept("ltr"));
    assert.equal(app.main.scrollTop, 330);
    assert.deepEqual(await act(() => history.go(1)), swept("ltr"));
    assert.equal(app.tab, "赛事");
  });
}

test("作品详情和相关推荐的退回、关闭及重开不刷底页，保留阅读位置", async () => {
  const { app, history, act } = page({ native: true });
  await act(() => app.go("探索"));
  app.main.scrollTop = 871;
  const cards = [...app.byId.values()];
  await act(() => app.read(cards[0]));
  await act(() => app.openRelated(cards[1], cards, "相关推荐"));
  assert.deepEqual(await act(() => app.backToCard()), []);
  assert.equal(app.item.id, "a");
  assert.deepEqual(await act(() => history.go(1)), []);
  assert.equal(app.item.id, "b");
  assert.deepEqual(await act(() => app.closeReader()), []);
  assert.equal(app.panel.open, false);
  assert.equal(history.state.detail, undefined);
  assert.equal(app.main.scrollTop, 871);
  assert.deepEqual(await act(() => app.back()), sweep("rtl"));
});

test("导览切页及历史回退不刷屏，退出导览后正常前进", async () => {
  const { app, history, act, document } = page();
  document.touring = true;
  assert.deepEqual(await act(() => app.go("探索")), ["translateY(10px)"]);
  await act(() => app.read(app.byId.get("a")));
  assert.deepEqual(await act(() => app.closeReader()), []);
  assert.deepEqual(await act(() => app.back()), []);
  document.touring = false;
  assert.deepEqual(await act(() => history.go(1)), wipe("ltr"));
});

test("减少动态效果时切页和前进后退均无动画，关闭后恢复", async () => {
  const { app, act, history, calm } = page({ native: true });
  calm.matches = true;
  assert.deepEqual(await act(() => app.go("探索")), []);
  assert.deepEqual(await act(() => history.back()), []);
  assert.deepEqual(await act(() => history.go(1)), []);
  assert.equal(app.tab, "探索");
  calm.matches = false;
  assert.deepEqual(await act(() => app.pick("甜")), ["translateX(16px)"]);
  assert.deepEqual(await act(() => history.back()), []);
  assert.deepEqual(await act(() => history.back()), sweep("rtl"));
});
