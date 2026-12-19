const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

function corner() {
  const events = {}, timers = new Map();
  let config, now = 1000000, seq = 0;
  const document = { hidden: false, querySelector: () => null };
  function schedule(fn, delay, repeat = false) {
    timers.set(++seq, { fn, next: now + delay, interval: repeat ? delay : 0 });
    return seq;
  }
  const ctx = {
    document, window: {}, Image: class {},
    Date: { now: () => now }, innerWidth: 1440, URLSearchParams,
    addEventListener(name, fn) { events[name] = fn; },
    setTimeout: schedule, clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, n) => schedule(fn, n, true),
    Vue: { createApp(c) { config = c; return { mount() {}, component() {}, directive() {} }; } },
    sectionsMixin: {}, hubMixin: {}, readingMixin: {}, remoteMixin: {}, noticeMixin: {},
    SquareDraw: {}, SquareDiscussion: {}, SquareReader: {},
  };
  const read = f => readFileSync(join(__dirname, "../public", f), "utf8");
  vm.runInNewContext(read("square-mate.js") + "\n;" + read("square.js"), ctx);
  const app = {
    ...config.methods, width: 1440, mate: { mood: "hi", line: "" },
    p: { mate: true }, panel: { open: false },
  };
  app.mateTalk();
  function tick(ms) {
    const end = now + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].next - b[1].next)[0];
      if (!next || next[1].next > end) break;
      const [id, t] = next;
      now = t.next;
      if (t.interval) t.next += t.interval;
      else timers.delete(id);
      t.fn();
    }
    now = end;
  }
  function search(q) {
    app.query = q;
    config.watch.query.call(app, q);
    tick(1000);
  }
  return { app, tick, events, search, document };
}

test("小R不会定时冒泡，待机与唤醒只换表情", () => {
  const { app, tick, events } = corner();
  for (let i = 0; i < 180; i++) {
    tick(1000);
    assert.equal(app.mate.line, "");
  }
  assert.equal(app.mate.mood, "sleep");
  events.wheel({});
  assert.notEqual(app.mate.mood, "sleep");
  assert.equal(app.mate.line, "");
});

test("主动点小R有回应，连点换一句，稍后收起", () => {
  const { app, tick } = corner();
  app.matePoke();
  assert.ok(app.mate.line);
  const before = app.mate.line;
  app.matePoke();
  assert.notEqual(app.mate.line, before);
  tick(4500);
  assert.equal(app.mate.line, "");
});

test("普通搜索不报数，彩蛋有冷却，在导览、弹窗和窄屏上不抢话", () => {
  const { app, search, document, tick } = corner();
  search("雾港夜航");
  assert.equal(app.mate.line, "");
  search("小R");
  assert.ok(app.mate.line);
  tick(6500);
  search("万相");
  assert.equal(app.mate.line, "");
  tick(61000);
  document.querySelector = () => ({});
  search("小R");
  assert.equal(app.mate.line, "");
  document.querySelector = () => null;
  app.panel.open = true;
  search("小R");
  assert.equal(app.mate.line, "");
  app.panel.open = false;
  app.width = 390;
  search("小R");
  assert.equal(app.mate.line, "");
  app.width = 1440;
  search("小R");
  assert.ok(app.mate.line);
});
