// 书单页里的评论：从消息进来翻到评论、返回时等评论读到、登录后原地重读、列表上的数字跟着改。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const read = (file) => readFileSync(join(__dirname, "../public", file), "utf8");

function setup(at, api) {
  const component = vm.runInNewContext(read("card-list-rules.js") + "\n" + read("square-lists.js") + "\nSquareLists", {
    module: undefined, SquareAPI: { api }, URLSearchParams, setTimeout: (fn) => { timers.push(fn); }, clearTimeout() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, window: {}, Intl, coverFan: () => [], cardTopics: () => [],
  });
  const timers = [], events = [], jumps = [];
  const app = { at, user: { id: 7 }, saved: [], seen: [], cards: new Map(), ensure: async () => {}, find: async () => [], ...component.data(),
    $emit: (...args) => events.push(args), $nextTick: async () => {},
    $refs: { talk: { scrollIntoView: () => jumps.push("评论") }, discuss: { next: 24, load: (again) => jumps.push("重读" + again) } } };
  for (const [name, get] of Object.entries(component.computed)) Object.defineProperty(app, name, { get: get.bind(app) });
  for (const [name, fn] of Object.entries(component.methods)) app[name] = fn.bind(app);
  const go = (to) => { const was = app.at; app.at = to; component.watch.at.handler.call(app, to, was); };
  const relogin = (user) => { app.user = user; component.watch["user.id"].call(app); };
  return { app, go, relogin, timers, events, jumps };
}
const rain = (more) => ({ id: "rain", status: "public", title: "雨天慢慢读的卡", user: { id: 1, username: "小白" }, items: [], count: 3, ...more });
const tick = () => new Promise(setImmediate);

test("从消息点进来翻到评论，翻完收回地址，同一页不重来", async () => {
  const asked = [];
  const { app, go, events, jumps } = setup("", async (path) => { asked.push(path); return path.includes("?") ? { items: [], next: null, me: null } : rain(); });
  app.rows = [{ id: "rain", comments: 3 }, { id: "quiet", comments: 0 }];
  go("rain/talk");
  await tick();
  assert.deepEqual([app.page.name, app.page.id, app.page.talk, app.detail.id], ["read", "rain", true, "rain"]);
  let arrived = false;
  app.settled.then(() => { arrived = true; });
  await tick();
  assert.equal(arrived, false, "评论没读到之前，外层还不能去找原来的位置");
  await app.counted(5);
  await tick();
  assert.equal(arrived, true);
  assert.deepEqual([jumps, events], [["评论"], [["landed", "rain"]]]);
  assert.deepEqual([app.talks, app.rows[0].comments, app.rows[1].comments], [5, 5, 0]);

  const { length } = asked, { round } = app;
  go("rain");
  assert.deepEqual([asked.length, app.round], [length, round], "只是地址收回，不重新读");
  await app.counted(6);
  assert.deepEqual([jumps.length, app.rows[0].comments], [1, 6], "之后再有新评论也不会又翻一次");
  assert.equal(app.opened.get("rain"), 24, "记下翻开了多少楼，返回时一次读回");
});

test("评论一直读不到也不会卡住返回，已下架的书单不等评论", async () => {
  const slow = setup("rain", async () => rain());
  slow.go("rain");
  await tick();
  let arrived = false;
  slow.app.settled.then(() => { arrived = true; });
  await tick();
  assert.equal(arrived, false);
  slow.timers.forEach((fn) => fn());
  await tick();
  assert.equal(arrived, true);
  const removed = setup("", async () => rain({ status: "removed", mine: true }));
  removed.go("rain");
  await removed.app.settled;
  assert.equal(removed.app.detail.status, "removed");
});

test("正看着书单时登录或退出：原地重读，不撤掉页面；换了身份看不到的才收起", async () => {
  let answer = async () => rain();
  const { app, go, relogin, jumps } = setup("", (path) => answer(path));
  go("rain");
  await app.counted(2);
  await tick();
  const { round } = app;
  answer = async () => rain({ mine: true });
  relogin({ id: 1 });
  assert.equal(app.detail.id, "rain", "读回来之前旧的还在");
  await tick();
  assert.deepEqual([app.detail.mine, app.round, app.talks, jumps], [true, round, 2, ["重读true"]]);
  answer = async () => { throw Object.assign(Error("断网了"), { status: 0 }); };
  relogin({ id: 2 });
  await tick();
  assert.deepEqual([app.detail.id, app.lost], ["rain", ""]);
  answer = async () => { throw Object.assign(Error("这个书单不在了"), { status: 404 }); };
  relogin(null);
  await tick();
  assert.deepEqual([app.detail, app.lost], [null, "这个书单不在了"]);
});
