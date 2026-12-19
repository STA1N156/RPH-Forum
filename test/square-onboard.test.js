const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "..", "public", "square-onboard.js"), "utf8");
const KEY = "wanxiang-onboard-v1";
const PLAZA = "wanxiang-preview-1";
const chapters = ["home", "explore", "filters", "reader", "draw", "charts", "events", "mine"];
const route = [
  "home", "home", "explore", "filters", "reader", "reader", "reader",
  "draw", "charts", "events", "mine", "mine",
];

// Keep the actual chapter navigation, steps and target lookups. Only the overlay
// rendering is replaced in this isolated VM, without adding a public test API.
const instrumented = source.replace(/\}\)\(\);\s*$/, `
  window.inspectTour = {
    jump, arrive,
    get steps() { return steps; },
    get index() { return index; },
    skipDrawing() {
      mount = () => { root = { dataset: {}, setAttribute() {}, classList: { toggle() {} } }; };
      show = () => {};
    },
  };
})();`);

function load({ stored = {}, blocked = false, hash = "", pathname = "/", width = 1460 } = {}) {
  const store = new Map(Object.entries(stored));
  const queued = [];
  const controls = new Map();
  const host = { origin: null };
  const control = (selector, textContent = "") => {
    const el = { textContent, getBoundingClientRect: () => ({ width: 40, height: 40 }) };
    controls.set(selector, el);
    return el;
  };
  const deny = () => {
    throw new Error("storage blocked");
  };
  const ctx = {
    localStorage: blocked
      ? { getItem: deny, setItem: deny, removeItem: deny }
      : {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
          removeItem: (k) => store.delete(k),
        },
    matchMedia: () => ({ matches: false }),
    document: {
      body: { appendChild() {} },
      querySelector: (s) => controls.get(s) || null,
      querySelectorAll: (s) => (controls.has(s) ? [controls.get(s)] : []),
    },
    location: { pathname, hash },
    innerWidth: width,
    innerHeight: 775,
    getComputedStyle: () => ({ visibility: "visible" }),
    setTimeout: (fn) => queued.push(fn),
    clearTimeout: () => {},
    cancelAnimationFrame: () => {},
    Image: class {},
    testHost: host,
  };
  ctx.window = ctx;
  // square-hub.js declares a global const, not a property on window.
  vm.runInNewContext("const SquareAPI = { host: testHost };\n" + instrumented, ctx);
  return { guide: ctx.SquareOnboard, tour: ctx.inspectTour, store, queued, control, host };
}

test("the plaza tour has 12 stops and both chapter entry points land on each first stop", () => {
  for (const id of chapters) {
    const { guide, tour } = load();
    assert.deepEqual(Array.from(guide.chapters(), (c) => c.id), chapters);
    assert.equal(guide.auto(id), false, "pages do not start guides by themselves");
    tour.skipDrawing();
    guide.tour({}, id);
    assert.deepEqual(Array.from(tour.steps, (s) => s.ch), route);
    assert.equal(tour.index, route.indexOf(id), id);
    tour.jump(id === "home" ? "mine" : "home");
    assert.notEqual(tour.index, route.indexOf(id));
    tour.jump(id);
    assert.equal(tour.index, route.indexOf(id), id);
  }
});

test("the 12 steps point to the intended controls on desktop and mobile", () => {
  for (const width of [390, 1460]) {
    const { guide, tour, control } = load({ width });
    tour.skipDrawing();
    guide.tour({});
    const targets = [
      control("#newest .rail-title"),
      control("#releases .rail-title"),
      control(".search"),
      control(".wx-refine .wx-tag-options"),
      control(".rd-open-sec .wx-frame-block"),
      control(".rd-bottom .rd-save"),
      control(".rd-bottom .rd-get"),
      control(".wx-draw-actions"),
      control(".board-tabs"),
      control(".ev-hero"),
      control(width === 390 ? ".mine-tabs" : 'aside nav button[title="浏览足迹"]'),
      control(width === 390 ? ".wx-person" : ".wx-account"),
    ];
    const tabs = ["广场", "广场", "探索", "探索", "探索", "探索", "探索", "抽卡", "排行榜", "赛事", "收藏", "收藏"];
    assert.deepEqual(Array.from(tour.steps, (s) => s.tab), tabs);
    tour.steps.forEach((step, i) => {
      assert.equal(step.target(), targets[i], width + "px step " + (i + 1));
      assert.equal(step.dialog, ["filters", "reader"].includes(step.ch) ? step.ch : undefined);
    });
  }
});

test("automatic reader navigation skips restricted and unapproved works", async () => {
  const restricted = [{ is_r18: true }, { review_status: "pending" }, { review_status: "rejected" }];
  const approved = { review_status: "approved" };
  const fallback = { review_status: "approved" };
  for (const [results, cards, expected] of [
    [[...restricted, approved], [fallback], approved],
    [restricted, [...restricted, fallback], fallback],
    [restricted, restricted, null],
  ]) {
    const { guide, tour, queued } = load();
    let opened = null;
    tour.skipDrawing();
    guide.tour({ tab: "探索", results, cards, detail: (c) => { opened = c; } }, "reader");
    const arrived = tour.arrive(tour.steps[tour.index]);
    queued.shift()?.();
    await arrived;
    assert.equal(opened, expected);
  }
});

test("the reader hint follows the transfer button and never sends players to another site", () => {
  const { guide, tour, control, host } = load();
  tour.skipDrawing();
  guide.tour({}, "reader");
  const button = control(".rd-bottom .rd-get", "下载角色卡");
  const transfer = tour.steps.find((s) => s.ch === "reader" && s.target() === button);
  assert.ok(transfer, "reader tour points to the transfer button");
  const download = transfer.text();
  assert.match(download, /下载/);
  assert.doesNotMatch(download, /原站/);

  // 在 RP-Hub 里打开时讲导入；这个广场部署后就是原站，任何情况下都不说「回原站下载」。
  host.origin = "https://hub.example";
  button.textContent = "导入 RP-Hub";
  const importing = transfer.text();
  assert.match(importing, /导入|角色库/);
  assert.notEqual(importing, download);
  assert.doesNotMatch(importing, /原站/);
  host.origin = null;
  assert.equal(transfer.text(), download);
});

test("studio upload and review are separate opt-in guides, outside the plaza tour", () => {
  for (const [id, selector] of [
    ["upload", ".author-upload-dialog .st-steps"],
    ["review", ".mod-tabs"],
  ]) {
    const { guide, tour, control, store, queued } = load();
    tour.skipDrawing();
    assert.equal(guide.run("home"), false);
    assert.equal(guide.run(id), true);
    const target = control(selector);
    assert.equal(tour.steps[0].target(), target);
    assert.ok(tour.steps.every((s) => !s.ch && !s.tab));
    assert.equal(guide.run(id), false, "do not stack a second guide");
    assert.equal(store.has(KEY), false, "studio help does not consume the plaza welcome");
    assert.equal(queued.length, 0);
  }
});

test("首次访问只显示首页内的邀请，跳过和刷新都不会自动打开小R", () => {
  const first = load();
  const app = { home: true, guideInvite: false };
  first.guide.maybeStart(app);
  assert.equal(app.guideInvite, true);
  assert.ok(JSON.parse(first.store.get(KEY)).done);
  assert.equal(first.queued.length, 0);
  assert.equal(first.tour.steps.length, 0);
  const html = readFileSync(join(__dirname, "../public/index.html"), "utf8");
  const invitation = html.slice(html.indexOf('v-if="home&&guideInvite"'), html.indexOf('v-if="home&&activity"'));
  assert.match(invitation, /想看新手导览吗？/);
  assert.match(invitation, /@click="guideInvite=false">自己逛逛/);
  assert.match(invitation, /@click="startGuide\('welcome'\)">开始导览/);
  assert.doesNotMatch(invitation, /<img|<dialog|小R|mascot/);
  assert.doesNotMatch(source, /welcome-fg|ob-welcome|ob-stage/);

  app.guideInvite = false;
  first.guide.maybeStart(app);
  assert.equal(app.guideInvite, false);

  const again = load({ stored: Object.fromEntries(first.store) });
  again.guide.maybeStart(app);
  assert.equal(app.guideInvite, false);
  assert.equal(again.queued.length, 0);
  again.tour.skipDrawing();
  again.guide.start(app, { force: true });
  assert.equal(again.tour.steps.length, 12, "跳过后仍可从横幅或我的空间开始");
  assert.equal(again.tour.index, 0);
});

test("首页邀请不挡新公告，关闭公告后点一次直接进入第 1/12 步", async () => {
  const { guide, tour } = load();
  const notice = readFileSync(join(__dirname, "../public/square-notice.js"), "utf8");
  const mixin = vm.runInNewContext(notice + "\n;noticeMixin", {
    SquareAPI: { api: async () => ({ release_notice: { content: "公告", version: "v1" } }) },
    document: { querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    setInterval() {}, clearInterval() {},
  });
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  const app = { ...mixin.data(), ...mixin.methods, home: true, $refs: { notice: dialog } };
  guide.maybeStart(app);
  await app.checkNotice();
  assert.equal(dialog.open, true);
  assert.equal(app.guideInvite, true);
  tour.skipDrawing();
  guide.start(app, { force: true });
  assert.equal(tour.steps.length, 0);
  app.notice.countdown = 0;
  app.closeNotice();
  assert.equal(dialog.open, false);
  guide.start(app, { force: true });
  assert.equal(app.guideInvite, false);
  assert.equal(tour.steps.length, 12);
  assert.equal(tour.index, 0);
});

test("老用户、分享链接、非首页和拒绝存储的浏览器不显示邀请", () => {
  for (const options of [
    { stored: { [PLAZA]: JSON.stringify({ history: ["a"] }) } },
    { stored: { [KEY]: JSON.stringify({ done: true }) } },
    { blocked: true },
    { hash: "#card/abc" },
    ...["/author/123", "/card/abc", "/template/xyz"].map(pathname => ({ pathname })),
  ]) {
    const { guide, queued } = load(options);
    const app = { home: true, guideInvite: false };
    guide.maybeStart(app);
    assert.equal(app.guideInvite, false);
    assert.equal(queued.length, 0);
    if (options.blocked) assert.equal(guide.seen(), true);
  }
  for (const state of [{ home: false }, { panel: { open: true } }, { writer: { id: 123 } }, { detailOpen: true }, { externalCard: "abc" }]) {
    const { guide, queued, store } = load();
    const app = { home: true, guideInvite: false, ...state };
    guide.maybeStart(app);
    assert.equal(app.guideInvite, false);
    assert.equal(store.has(KEY), false);
    assert.equal(queued.length, 0);
  }
});
