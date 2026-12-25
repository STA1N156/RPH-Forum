const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = (name) => readFileSync(join(__dirname, "../public", name), "utf8");
const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
const index = read("index.html");
// 编译实际主页和空态，检查 Vue 最终渲染出的按钮和文案，无需启动浏览器或服务。
const render = Vue.compile(
  index.slice(index.indexOf('<section v-if="writer"'), index.lastIndexOf("</template>", index.indexOf('<div ref="tail"'))),
  { decodeEntities: (s) => s, isCustomElement: (tag) => tag === "ico", hoistStatic: false },
);
const text = ({ children }) =>
  Array.isArray(children) ? Array.from(children, text).join("") : children || "";
function profile(app) {
  const tree = render(app, []);
  const buttons = [];
  function visit(node) {
    if (node.type === "button") buttons.push(node);
    if (Array.isArray(node.children)) node.children.forEach(visit);
  }
  visit(tree);
  return {
    text: text(tree),
    buttons: buttons.map((b) => text(b).trim()),
    click: (label) => buttons.find((b) => text(b).trim() === label).props.onClick(),
  };
}

function setup({ viewer = 1, writer = 1, cards = 0, unreviewed = 0, info = {} } = {}) {
  const ctx = vm.createContext({
    Vue, URLSearchParams, location: { pathname: "/", hash: "", assign(url) { this.href = url; } },
    history: { replaceState(state) { this.state = state; } },
    SquareDiscovery: { rules: () => ({ params: new URLSearchParams() }) },
    addEventListener() {},
  });
  ctx.window = ctx.parent = ctx;
  for (const name of ["square-hub.js", "square-remote.js", "square-notice.js", "square-sections.js"])
    vm.runInContext(read(name), ctx, { filename: name });
  const [hub, remote, notice, api] = vm.runInContext("[hubMixin, remoteMixin, noticeMixin, SquareAPI]", ctx);
  const sections = vm.runInContext("sectionsMixin", ctx);
  const calls = [];
  api.page = async path => { calls.push(path); throw Error("不应读取整页作品"); };
  const details = { id: writer, card_count: 0, unreviewed_count: 0, template_count: 0, follower_count: 0, ...info };
  api.api = async path => {
    if (path !== "/api/user/work-summary") return { ...details };
    calls.push(path);
    return { id: viewer, card_count: cards + unreviewed, template_count: details.template_count, waiting: 0, returned: 0 };
  };
  const app = {
    ...hub.data(), ...remote.data(), ...notice.data(),
    rememberView() {}, pageState() { return { square: true }; },
    user: viewer ? { id: viewer } : null,
    writer: { id: writer, user: "小白" },
    ready: true, loadingCatalog: false, tipsEnabled: true, results: [], p: { follows: [] },
    tab: "", scrolled: false, sort: "", error: "", exploreHeader: false,
    chips: [["writer", "小白"]], mine: {}, modes: {}, sorts: [],
    mateSrc: () => "", notify() {}, reset() {},
    toggle(a, id) { a.includes(id) ? a.splice(a.indexOf(id), 1) : a.unshift(id); },
    follow(id) { return this.accountAction("follow", id); },
  };
  for (const mixin of [hub, remote, notice, sections]) {
    for (const [k, fn] of Object.entries(mixin.computed))
      Object.defineProperty(app, k, { get: fn });
    for (const [k, fn] of Object.entries(mixin.methods)) app[k] = fn.bind(app);
  }
  return { app, api, calls, details, remote, location: ctx.location };
}

const spaceKeys = app => Array.from(app.spaceGroups, group => Array.from(group.actions, ([k]) => k)).flat();

test("访客没有账号操作，未确定身份时不提前显示作者或玩家入口", async () => {
  const { app } = setup({ viewer: null });
  assert.equal(app.role, "guest");
  assert.deepEqual(spaceKeys(app), ["display", "blocks"]);
  app.user = { id: 1 };
  await app.loadWriter();
  assert.equal(app.role, "unknown");
  assert.equal(app.roleName, "");
  assert.equal(app.writerRole, "unknown");
  assert.deepEqual(profile(app).buttons, []);
  assert.doesNotMatch(profile(app).text, /作者作品|玩家|收到打赏/);
});

test("自己两个分区的卡和已公开模板都算，自己的非公开卡不因公开计数为零而被忽略", async () => {
  for (const input of [{ cards: 2 }, { unreviewed: 1 }, { info: { template_count: 1 } }]) {
    const { app, calls } = setup(input);
    await Promise.all([app.loadMyWorks(), app.loadWriter()]);
    assert.deepEqual(calls, ["/api/user/work-summary"]);
    assert.equal(app.role, "author");
    assert.equal(app.writerRole, "author");
    assert.deepEqual(spaceKeys(app),
      ["mine", "upload", "template-upload", "earnings", "settings", "display", "blocks"]);
    assert.ok(profile(app).buttons.includes("创作收益"));
    assert.doesNotMatch(profile(app).text, /投稿第一张卡|还没有发布作品/);
  }
});

test("玩家自己的主页只保留投稿和编辑，他人主页只说明一次且不显示作品工具和统计", async () => {
  for (const own of [true, false]) {
    const { app } = setup({ writer: own ? 1 : 2 });
    if (own) await app.loadMyWorks();
    await app.loadWriter();
    const view = profile(app);
    assert.equal(app.writerRole, "player");
    assert.equal(app.canTip, false);
    assert.equal(app.ownTipsKey, 0);
    assert.match(view.text, /玩家/);
    assert.doesNotMatch(view.text, /作者作品|关注|打赏|收益|角色卡|去看看别的作品/);
    assert.deepEqual(view.buttons, own ? ["投稿第一张卡", "编辑资料"] : []);
    if (own) {
      assert.equal(app.roleName, "玩家");
      assert.ok(!spaceKeys(app).some(k => ["mine", "earnings", "my-page"].includes(k)));
    } else assert.equal(view.text.match(/Ta 还没有公开的作品/g)?.length, 1);
  }
});

test("个人统计请求失败或模板计数缺失时保留未知身份，重试恢复，晚到的旧结果不会覆盖新身份", async () => {
  const { app, api, details } = setup();
  const summary = api.api;
  await app.loadWriter();
  api.api = async () => { throw Error("offline"); };
  await app.loadMyWorks();
  assert.equal(app.role, "unknown");
  assert.deepEqual(profile(app).buttons, ["重新加载"]);
  api.api = summary;
  delete details.template_count;
  await app.loadMyWorks();
  assert.equal(app.role, "unknown");
  details.template_count = 0;
  let finish;
  const pending = new Promise((resolve) => { finish = resolve; });
  api.api = () => pending;
  const stale = app.loadMyWorks();
  api.api = summary;
  await app.loadMyWorks();
  assert.equal(app.role, "player");
  finish({ id: 1, card_count: 1, template_count: 0, waiting: 1, returned: 0 });
  await stale;
  assert.equal(app.role, "player");
  assert.equal(app.myReview.waiting, 0);
});

test("他人资料加载失败时不出现作者操作或玩家标签，重试后按公开信息识别", async () => {
  const { app, api } = setup({ writer: 2, info: { card_count: 1 } });
  const get = api.api;
  api.api = async () => { throw Error("offline"); };
  await app.loadWriter();
  assert.equal(app.writerRole, "unknown");
  assert.equal(app.canTip, false);
  assert.deepEqual(profile(app).buttons, ["重新加载"]);
  assert.doesNotMatch(profile(app).text, /关注|玩家|打赏/);
  api.api = get;
  await app.loadWriter();
  assert.equal(app.writerRole, "author");
  assert.equal(app.canTip, true);
  assert.ok(profile(app).buttons.includes("关注"));
});

test("只有模板的作者可直达其模板，刷新后保留关注，取消关注采用服务端人数", async () => {
  const { app, api, remote, location } = setup({ writer: 2, info: { template_count: 2, following: true, follower_count: 9 } });
  await app.loadWriter();
  app.remoteFollows = [];
  remote.watch.remoteFollows.call(app);
  const view = profile(app);
  assert.deepEqual(view.buttons, ["已关注", "打赏", "查看 UI 模板"]);
  assert.doesNotMatch(view.text, /没有公开的作品|暂无可显示|公开角色卡|作者作品/);
  view.click("查看 UI 模板");
  const q = new URL(location.href, "https://local.invalid").searchParams;
  assert.equal(q.get("open"), "author");
  assert.equal(q.get("id"), "2");
  assert.equal(q.get("section"), "templates");
  const calls = [];
  api.api = async (path, _, method) => {
    calls.push([path, method]);
    return { following: false, follower_count: 12 };
  };
  await view.click("已关注");
  assert.deepEqual(calls, [["/api/authors/2/follow", "DELETE"]]);
  assert.equal(app.writerInfo.following, false);
  assert.equal(app.writerInfo.follower_count, 12);
  assert.ok(profile(app).buttons.includes("关注"));
});

test("卡片计数头缺失、空白或不正确时，有作品的用户仍是作者", async () => {
  let count;
  const ctx = vm.createContext({
    Vue, URL, URLSearchParams, location: { origin: "https://local.invalid" },
    SquareDiscovery: { rules: () => ({ params: new URLSearchParams() }) },
    addEventListener() {},
    fetch: async () => ({
      ok: true, headers: { get: () => count }, json: async () => [{ id: 1 }],
    }),
  });
  ctx.window = ctx.parent = ctx;
  const api = vm.runInContext(read("square-hub.js") + "\nSquareAPI", ctx);
  for (count of [null, "", " ", "0", "-1", "NaN", "0.5", "15"]) {
    assert.equal((await api.page("/api/cards?mine=1&limit=1")).total, count === "15" ? 15 : 1);
  }
});

test("无收益区的卡对谁都公开：只发过这类卡也是作者，主页直接看那个区；两个区都有才出现切换", async () => {
  for (const viewer of [1, null]) {
    const { app, details } = setup({ viewer, writer: 2, info: { unreviewed_count: 3 } });
    await app.loadWriter();
    assert.equal(app.writerRole, "author");
    assert.equal(app.zone, "unreviewed");
    assert.match(profile(app).text, /公开角色卡3/);
    assert.ok(!profile(app).buttons.some(b => /收益区/.test(b)), "只有一个区，不用切换");
    assert.ok(profile(app).buttons.includes("关注") && !profile(app).buttons.includes("打赏"), "只发无收益区的，不能打赏");
    details.card_count = 2;
    app.zone = "";
    await app.loadWriter();
    assert.equal(app.zone, "", "两个区都有时先看收益区");
    assert.match(profile(app).text, /公开角色卡5/);
    assert.deepEqual(profile(app).buttons.filter(b => /收益区/.test(b)), ["收益区2", "无收益区3"]);
    assert.ok(profile(app).buttons.includes("打赏"), "收益区有作品的照旧");
    profile(app).click("无收益区3");
    assert.equal(app.zone, "unreviewed");
  }
  const { app } = setup({ writer: 2, info: { template_count: 1 } });
  await app.loadWriter();
  assert.equal(app.writerTemplatesOnly, true);
  assert.deepEqual(profile(app).buttons, ["关注", "打赏", "查看 UI 模板"]);
});

test("审核员和有历史收益的用户没有在架作品也能直接查看收益，不误开作者权限", async () => {
  for (const profile of [{ is_moderator: 1 }, { has_earnings_history: true }, { newapi_redeemed_cookies: 1 }, { newapi_user_id: '123' }]) {
    const { app, location } = setup();
    Object.assign(app.user, profile);
    await app.loadMyWorks();
    assert.equal(app.role, "player");
    assert.equal(spaceKeys(app).filter(k => k === "earnings").length, 1);
    assert.ok(!spaceKeys(app).some(k => k === "mine"));
    app.hubEntry("earnings");
    assert.equal(new URL(location.href, "https://test.invalid").searchParams.get("open"), "earnings");
  }
  const { app } = setup({ cards: 1 });
  app.user.is_moderator = 1;
  await app.loadMyWorks();
  assert.equal(spaceKeys(app).filter(k => k === "earnings").length, 1);
});

test("只有确认身份后的游客才提示登录，详情、公告、侧栏抽屉和登录态优先", () => {
  const { app, api } = setup({ viewer: 0 });
  app.tab = "探索";
  assert.equal(app.offerGuestLogin, false);
  app.adminChecked = true;
  assert.equal(app.offerGuestLogin, true);
  for (const [key, value] of Object.entries({
    ready: false, user: { id: 2 }, admin: true, modal: "作品详情",
    noticeShown: true, drawer: true, suggest: true,
  })) {
    const saved = app[key];
    app[key] = value;
    assert.equal(app.offerGuestLogin, false, key);
    app[key] = saved;
  }
  api.token = () => true;
  assert.equal(app.offerGuestLogin, false, "登录态尚在同步时不闪出提示");
  api.token = () => false;
  app.tab = "广场";
  app.home = true;
  assert.equal(app.offerGuestLogin, true);
  app.resumeOffer = true;
  assert.equal(app.offerGuestLogin, false);
  app.resumeOffer = false;
  app.dismissGuestLogin();
  assert.equal(app.offerGuestLogin, false, "即使浏览器禁用存储，本页也只提醒一次");
});

test("游客关闭提示仅对本标签页生效，登录按钮沿用原有工作台入口", () => {
  const entries = new Map();
  const ctx = vm.createContext({
    Vue, URLSearchParams, location: { pathname: "/", hash: "" },
    SquareDiscovery: { rules: () => ({ params: new URLSearchParams() }) },
    addEventListener() {},
    sessionStorage: { getItem: k => entries.get(k), setItem: (k, v) => entries.set(k, v) },
  });
  ctx.window = ctx.parent = ctx;
  const hub = vm.runInContext(read("square-hub.js") + "\nhubMixin", ctx);
  const guest = hub.data();
  assert.equal(guest.guestHintDismissed, false);
  hub.methods.dismissGuestLogin.call(guest);
  assert.equal(hub.data().guestHintDismissed, true);
  assert.match(index, /<square-login-hint[^>]*@login="dismissGuestLogin\(\);studio\('login'\)"/);
});

test("我的空间按权限分开创作、管理和偏好，账号设置不再重复", async () => {
  const { app } = setup({ cards: 1 });
  await app.loadMyWorks();
  for (const [reviewer, admin, expected] of [[0,false,[]],[1,false,["reviews"]],[0,true,["reviews","admin-console"]]]) {
    app.user.is_moderator = reviewer;
    app.admin = admin;
    const desk = app.spaceGroups.find(g => g.key === "manage");
    assert.deepEqual(Array.from(desk?.actions || [], ([key]) => key), expected);
    assert.equal(spaceKeys(app).filter(key => key === "settings").length, 1);
    assert.equal(new Set(spaceKeys(app)).size, spaceKeys(app).length);
  }
});

test("个人浏览直接走广场路由，当前列表和本人主页不重进、不清筛选", () => {
  const { app } = setup({ writer: 1 });
  const visits = [];
  app.mine = { 关注: "Users", 收藏: "Bookmark", 足迹: "History" };
  app.panel = { close() { visits.push("close"); } };
  app.route = name => visits.push(name);
  app.studio = () => assert.fail("个人浏览不进创作中心");
  app.tab = "收藏";
  for (const key of ["关注", "收藏", "足迹", "my-page"]) app.hubEntry(key);
  assert.deepEqual(visits, ["关注", "close", "足迹", "close"]);
});
