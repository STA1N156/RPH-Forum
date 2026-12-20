const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const source = readFileSync(join(__dirname, "../public/square-draw.js"), "utf8");
const poolOf = n => Array.from({ length: n }, (_, i) => "card-" + i);
const approved = id => ({ id, review_status: "approved" });

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

// 重新加载脚本以模拟刷新标签页。只保留传入的浏览器存储，不复用组件内存。
function setup(pool, localStorage = storage(), sessionStorage = storage()) {
  const component = vm.runInNewContext(source + "\nSquareDraw", {
    localStorage, sessionStorage, AbortController, setTimeout, clearTimeout,
  }, { filename: "square-draw.js" });
  const page = {
    ...component.data(), ...component.methods,
    cards: pool.map(approved),
    loadPool: async () => [...pool],
    fetchDraw: async (_, ids) => ids.filter(id => pool.includes(id)).map(approved),
  };
  for (const [name, get] of Object.entries(component.computed))
    Object.defineProperty(page, name, { get });
  return {
    page,
    restore: () => component.mounted.call(page),
    changeRange: () => component.watch.rangeKey.handler.call(page),
    leave: () => component.beforeUnmount.call(page),
  };
}

test("换全局分区保留抽卡标签，隔离轮次并丢弃旧分区在途结果", async () => {
  const { page, changeRange, leave } = setup(poolOf(25));
  page.include = ["日常"];
  page.partitionScope = "audiences=male";
  const first = page.rangeKey;
  const late = Promise.withResolvers();
  const started = Promise.withResolvers();
  page.fetchDraw = (_, ids, signal) => { started.resolve(signal); return late.promise; };
  const request = page.draw(1);
  const signal = await started.promise;
  page.partitionScope = "audiences=female";
  changeRange();
  assert.equal(signal.aborted, true);
  assert.notEqual(page.rangeKey, first);
  assert.equal(page.eligible, null);
  assert.deepEqual(page.include, ["日常"]);
  late.resolve([approved("card-0")]);
  await request;
  assert.equal(page.result.length, 0);
  leave();
});

for (const n of [1, 7, 13, 144]) {
  test(`抽卡池 ${n} 部，单抽和十连交替，每轮遍历全池，跨轮同一手也不重复`, async () => {
    const pool = poolOf(n);
    const { page } = setup(pool);
    let remaining = new Set(pool);
    for (let i = 0, total = 0; total < n * 3; i++) {
      const previous = new Set(page.last);
      const count = i % 3 === 0 ? 1 : 10;
      await page.draw(count);
      const hand = Array.from(page.result, c => c.id);
      assert.equal(hand.length, Math.min(count, n));
      assert.equal(new Set(hand).size, hand.length);
      if (previous.size + hand.length <= n)
        assert.ok(hand.every(id => !previous.has(id)), "可以避开上手时应当避开");
      for (const id of hand) {
        if (!remaining.size) remaining = new Set(pool);
        assert.ok(remaining.delete(id), "本轮已抽过或不在候选池中 " + id);
      }
      total += hand.length;
    }
  });
}

test("刷新后一次取回上次结果，剔除已下架作品，按账号和标签组合延续轮次", async () => {
  const pool = poolOf(13);
  const local = storage(), session = storage();
  const { page } = setup(pool, local, session);
  page.viewer = 1;
  page.include = ["奇幻", "日常"];
  await page.draw(10);
  const first = [...page.last];
  const hidden = first[0];
  pool.splice(pool.indexOf(hidden), 1);
  const { page: next, restore } = setup(pool, local, session);
  const calls = [];
  const fetch = next.fetchDraw;
  next.fetchDraw = (range, ids) => {
    calls.push([...ids]);
    return fetch(range, ids);
  };
  await restore();
  assert.deepEqual(calls, [first]);
  assert.deepEqual([...next.last], first.slice(1));
  assert.equal(next.currentResult, false);
  next.viewer = 2;
  next.include = ["日常", "奇幻"];
  const otherKey = next.rangeKey;
  await next.draw(10);
  next.viewer = 1;
  assert.notEqual(next.rangeKey, otherKey);
  assert.equal(next.rangeKey, page.rangeKey);
  await next.draw(10);
  assert.deepEqual(new Set(next.last.slice(0, 3)), new Set(pool.filter(id => !first.includes(id))));
  assert.equal(next.currentResult, true);
  next.clearRecord();
  assert.equal(setup(pool, local, session).page.last.length, 0);
});

test("切换范围中止旧请求，迟到的结果不覆盖新抽卡，离开时取消请求", async () => {
  const { page, changeRange, leave } = setup(poolOf(13));
  await page.refreshPool();
  let resolve;
  const delayed = new Promise(done => { resolve = done; });
  const fetch = page.fetchDraw;
  page.fetchDraw = () => delayed;
  const stale = page.draw(10);
  const oldSignal = page.request.signal;
  page.genre = "现代";
  changeRange();
  assert.equal(oldSignal.aborted, true);
  assert.equal(page.available, null);
  page.fetchDraw = fetch;
  await page.draw(1);
  const latest = [...page.last];
  resolve(poolOf(10).map(approved));
  await stale;
  assert.equal(page.draws, 1);
  assert.deepEqual([...page.last], latest);
  assert.equal(page.failed, "");
  page.fetchDraw = () => delayed;
  const pending = page.draw(1);
  leave();
  await pending;
  assert.equal(page.request.signal.aborted, true);
  assert.equal(page.draws, 1);
});

test("统计失败后仍能抽卡，抽中时遇上下架会重取候选并补齐这一手", async () => {
  const pool = poolOf(11);
  const { page } = setup(pool);
  const load = page.loadPool, fetch = page.fetchDraw;
  page.loadPool = async () => { throw Error("断网"); };
  await page.refreshPool();
  assert.equal(page.countFailed, true);
  assert.equal(page.empty, false);
  page.loadPool = load;
  let calls = 0;
  page.fetchDraw = (range, ids) => {
    if (++calls === 1) pool.splice(pool.indexOf(ids[0]), 1);
    return fetch(range, ids);
  };
  await page.draw(10);
  assert.equal(calls, 2);
  assert.equal(page.countFailed, false);
  assert.equal(page.available, 10);
  assert.equal(page.draws, 1);
  assert.deepEqual(new Set(page.last), new Set(pool));
});

test("单抽、十连和上次结果沿用广场卡面，点备注直接沿本组阅读，作者和标签独立跳转", () => {
  const { results, nodes } = require("./work-card-render.cjs");
  for (const count of [1, 10]) for (const draws of [0, 1]) {
    const result = poolOf(count).map(approved), card = result.at(-1), events = [];
    const state = { result, draws, currentResult: !!draws, cheer: "", empty: false, drawing: false,
      clearRecord() {}, draw: n => events.push(["draw", n]), $cover: c => c.id, $emit: (...args) => events.push(args) };
    const last = (images, summary) => {
      const cards = results({ ...state, images, summary }).filter(n => n.type === "article");
      assert.deepEqual(cards.map(c => c.props["data-id"]), result.map(c => c.id));
      return nodes(cards.at(-1));
    };
    const full = last(true, true);
    const byType = type => full.find(n => n.type === type);
    const byClass = name => full.find(n => n.props?.class === name);
    for (const type of ["square-counts", "square-tags", "square-note", "square-stats"])
      assert.equal(byType(type).props.card, card);
    assert.equal(!!byClass("wx-draw-next"), count === 1);
    byClass("wx-draw-flip").props.onClick();
    byClass("wx-work-name").props.onClick();
    byType("square-note").props.onDetail(card);
    byClass("wx-work-by").children[0].props.onClick();
    byType("square-tags").props.onChannel("都市");
    byType("square-tags").props.onTag("日常");
    assert.deepEqual(events, [
      ["read", card, result], ["read", card, result], ["read", card, result],
      ["author", card], ["channel", "都市"], ["tag", "日常"],
    ]);
    if (count === 1) {
      byClass("wx-draw-view").props.onClick();
      byClass("wx-draw-next").children[1].props.onClick();
      assert.deepEqual(events.slice(-2), [["read", card, result], ["draw", 1]]);
    }
    for (const summary of [true, false]) {
      const text = last(false, summary);
      assert.ok(text.some(n => n.type === "square-note"));
      assert.ok(text.some(n => n.type === "square-tags"));
      assert.ok(!text.some(n => n.type === "img" || n.type === "square-counts"));
    }
    assert.ok(!last(true, false).some(n => n.type === "square-note" || n.type === "square-tags"));
  }
});
