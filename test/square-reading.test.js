const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// 用一个可延迟渲染的列表跑真实的阅读位置逻辑，视口外的卡必须先取到才能定位。
function list({ storage = new Map(), tab = "探索", motion } = {}) {
  const ctx = {
    SquareMotion: motion,
    Vue: { markRaw: x => x }, CSS: { escape: String }, cancelAnimationFrame() {},
    sessionStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
  };
  const source = readFileSync(join(__dirname, "../public/square-reading.js"), "utf8");
  const reader = vm.runInNewContext(source + "\nreadingMixin", ctx);
  const app = {
    ...reader.data(), ...reader.methods, tab, $nextTick: async () => {},
    page: 1, pages: 10, end: 1, batch: 24, sort: "最近更新", p: { flow: true },
    mine: { 收藏: true }, keys: { 评论最多: "comment_count" },
    remoteSpec: tab === "探索", results: [], visible: true, requested: [],
    view() { return { tab: this.tab, sort: this.sort, filters: { tags: ["海"] } }; },
    route(name, view) { this.tab = name; this.filters = view.filters; this.reset(); },
    async remoteEnsure(n) {
      this.requested.push(n);
      while (this.results.length < n) this.results.push({ id: "c" + (this.results.length + 1) });
    },
    get readingIndices() { return reader.computed.readingIndices.call(this); },
    main: {
      scrollTop: 0, getBoundingClientRect: () => ({ top: 0 }),
      querySelector(selector) {
        const id = selector.match(/data-id="([^"]+)"/)?.[1];
        if (!app.visible || !id || !app.readingIndices.has(id)) return null;
        const index = app.readingIndices.get(id);
        return { dataset: { id }, getBoundingClientRect: () => ({
          top: 8 + index * 100 - this.scrollTop, height: 100,
        }) };
      },
    },
  };
  return app;
}

test("跳到未加载页，先补齐作品再按该页第一张定位", async () => {
  const app = list();
  await app.jump(5);
  assert.equal(app.page, 5);
  assert.equal(app.end, 5);
  assert.equal(app.main.scrollTop, 9600);
  assert.equal(app.reading.placedId, "c97");
});

test("量位置之前先放开弹窗冻住的卡片，不然量出来的不对", async () => {
  const steps = [];
  const app = list({ motion: { letGo: () => steps.push("放开") } });
  const find = app.main.querySelector;
  app.main.querySelector = function (selector) { if (selector.includes("data-id")) steps.push("量位置"); return find.call(this, selector); };
  await app.jump(2);
  assert.equal(steps[0], "放开");
  assert.ok(steps.includes("量位置"));
  steps.length = 0;
  app.reset();
  assert.deepEqual(steps, ["放开"]);
});

test("排行榜从详情返回时按榜单行和吸顶标签定位，连续滚动与分页沿用相同名次", async () => {
  const app = list({ tab: "排行榜" });
  app.remoteSpec = app.pagedRanking = app.pagedList = true;
  app.main.clientHeight = 620;
  const rowAt = i => ({
    dataset: { id: "c" + (i + 1) },
    getBoundingClientRect() {
      const top = 180 + (i - (app.p.flow ? 0 : (app.page - 1) * app.batch)) * 100 - app.main.scrollTop;
      return { top, bottom: top + 100, height: 100 };
    },
  });
  app.main.querySelector = selector => {
    if (selector.includes(".board-tabs")) return { offsetHeight: 52 };
    if (selector === ".board-list") return {
      getBoundingClientRect: () => ({ top: 180 - app.main.scrollTop }),
      children: Array.from({ length: app.end * app.batch }, (_, i) => rowAt(i)),
    };
    const id = selector.match(/\.board-entry\[data-id="c(\d+)"\]/)?.[1];
    return id ? rowAt(Number(id) - 1) : null;
  };
  await app.jump(3);
  assert.equal(app.reading.placedId, "c49");
  app.main.scrollTop += 217;
  app.rememberView();
  const mark = app.reading.views.get("排行榜");
  assert.equal(mark.id, "c51");
  assert.equal(mark.offset, -17);
  app.main.scrollTop = 0;
  await app.restoreView();
  assert.equal(app.main.scrollTop, 5137);
  await app.changeSetting("flow", false);
  assert.equal(app.page, 3);
  assert.equal(app.main.scrollTop, 337);
});

test("继续浏览保留深页、标签和卡片偏移，重复保存不嵌套书签", async () => {
  const storage = new Map();
  const a = list({ storage });
  a.reading.views.set("探索", { page: 5, end: 6, id: "c99", offset: -12 });
  await a.restoreView();
  a.rememberView();
  const b = list({ storage });
  b.tab = "广场";
  await b.resumeHome();
  assert.equal(b.requested[0], 144);
  assert.equal(b.page, 5);
  assert.equal(b.main.scrollTop, 9812);
  assert.equal(b.filters.tags[0], "海");
  assert.equal(b.reading.home.view.anchor, undefined);
});

test("作者资料和访客收藏加载完成后才定位，切走时旧请求不能滚动新列表", async () => {
  for (const tab of ["探索", "收藏"]) {
    for (const leave of [false, true]) {
      const app = list({ tab });
      const request = Promise.withResolvers();
      app[tab === "探索" ? "writerBusy" : "collectionBusy"] = request.promise;
      app.visible = false;
      app.reading.views.set(tab, { id: "c21", offset: 18, page: 1, end: 1 });
      const pending = app.restoreView();
      await new Promise(setImmediate);
      assert.ok(app.reading.pending);
      if (leave) app.reset();
      app.visible = true;
      if (tab === "收藏") await app.remoteEnsure(24);
      request.resolve();
      await pending;
      assert.equal(app.main.scrollTop, leave ? 0 : 1982);
      assert.equal(app.reading.pending, null);
    }
  }
});

test("收藏按评论数排序只固定已展示的卡，改变筛选时清除", async () => {
  const app = list({ tab: "收藏" });
  app.sort = "评论最多";
  await app.remoteEnsure(48);
  app.rememberView();
  assert.equal(app.localOrder.length, 24);
  assert.equal(app.localOrder[1], "c2");
  app.reset();
  assert.equal(app.localOrder, null);
  assert.equal(app.reading.views.has("收藏"), false);
});
