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

test("a first visit gets the welcome once, and it is remembered as it appears", () => {
  const first = load();
  first.guide.maybeStart({});
  first.guide.maybeStart({});
  assert.ok(JSON.parse(first.store.get(KEY)).done, "recorded before anything is drawn");
  assert.equal(first.queued.length, 1, "the welcome is scheduled once");

  const again = load({ stored: Object.fromEntries(first.store) });
  again.guide.maybeStart({});
  assert.equal(again.queued.length, 0, "a reload or a new version of the site does not bring it back");
});

test("visitors who already used the plaza, shared links and blocked storage get no welcome", () => {
  const returning = load({ stored: { [PLAZA]: JSON.stringify({ history: ["a"] }) } });
  returning.guide.maybeStart({});
  assert.equal(returning.queued.length, 0);

  const link = load({ hash: "#card/abc" });
  link.guide.maybeStart({});
  assert.equal(link.queued.length, 0);

  const blocked = load({ blocked: true });
  blocked.guide.maybeStart({});
  assert.equal(blocked.queued.length, 0, "without storage it could not be remembered, so it stays away");
  assert.equal(blocked.guide.seen(), true);
});

test("the welcome stays off direct links even after the author route rewrites the URL", () => {
  for (const pathname of ["/author/123", "/card/abc", "/template/xyz"]) {
    const { guide, queued } = load({ pathname });
    guide.maybeStart({});
    assert.equal(queued.length, 0);
  }
  for (const state of [{ writer: { id: 123 } }, { detailOpen: true }, { externalCard: "abc" }]) {
    const { guide, queued } = load();
    guide.maybeStart(state);
    assert.equal(queued.length, 0);
  }
});
