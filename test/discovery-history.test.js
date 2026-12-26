const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const source = readFileSync(join(__dirname, "../public/discovery-history.js"), "utf8");

function page() {
  const sent = [], timers = new Map(), events = {};
  let next = 0, observe;
  const ctx = vm.createContext({
    btoa,
    sessionStorage: { getItem: () => null, setItem() {} },
    fetch: async (url, options) => { sent.push({ url, ...JSON.parse(options.body) }); },
    setTimeout: run => { timers.set(++next, run); return next; },
    clearTimeout: id => timers.delete(id),
    IntersectionObserver: class { constructor(cb) { observe = cb; } observe() {} unobserve() {} },
    document: { hidden: false, addEventListener(name, cb) { events[name] = cb; } },
    addEventListener(name, cb) { events[name] = cb; },
  });
  ctx.window = ctx;
  const { directive } = vm.runInContext(source + "\ndiscoveryHistory", ctx);
  return {
    sent, timers, events, document: ctx.document,
    // 一张推荐卡露出来
    show(index, { version = "一", receipt = "甲" } = {}) {
      const target = {};
      directive.mounted(target, { value: {
        recommendation_version: version, recommendation_index: index, recommendation_receipt: receipt,
      } });
      observe([{ isIntersecting: true, intersectionRatio: 1, target }]);
    },
    wait() { for (const [id, run] of [...timers]) { timers.delete(id); run(); } },
  };
}

test("连着滑过几屏，看到的卡攒在一起只发一次", () => {
  const { sent, timers, show, wait } = page();
  for (const index of [3, 4, 5]) show(index);
  assert.deepEqual(sent, []);
  assert.equal(timers.size, 1);
  wait();
  assert.deepEqual(sent, [{ url: "/api/discovery/impressions", receipt: "甲", indices: [3, 4, 5] }]);
  show(3);
  show(6);
  wait();
  assert.deepEqual(sent.slice(1).map(s => s.indices), [[6]]);
});

test("切走或离开页面前，把还没发的补上", () => {
  for (const leave of ["visibilitychange", "pagehide"]) {
    const { sent, timers, events, document, show } = page();
    show(1);
    if (leave === "visibilitychange") {
      events[leave]();
      assert.deepEqual(sent, []);
      document.hidden = true;
    }
    events[leave]();
    assert.deepEqual(sent.map(s => s.indices), [[1]]);
    assert.equal(timers.size, 0);
  }
});

test("推荐换了一批时，旧的那批先发出去", () => {
  const { sent, show, wait } = page();
  show(1);
  show(1, { version: "二", receipt: "乙" });
  assert.deepEqual(sent.map(s => [s.receipt, s.indices]), [["甲", [1]]]);
  wait();
  assert.deepEqual(sent.map(s => [s.receipt, s.indices]), [["甲", [1]], ["乙", [1]]]);
});
