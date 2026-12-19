const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// 运行广场实际的请求、阅读器、通知和账号逻辑。登录记录、宿主和请求均为内存中的替身。
function setup({ token = "first", blocked = [] } = {}) {
  const events = {}, sent = [], imported = [], messages = [];
  const response = (data) => ({ ok: true, json: async () => data });
  const here = { origin: "https://test.invalid", pathname: "/", hash: "", reloads: 0,
    reload() { this.reloads++; } };
  const parent = {
    postMessage(msg, origin) {
      if (msg.type !== "RPH_FORUM_IMPORT_CARD") return;
      imported.push(msg.requestId);
      events.message({ source: parent, origin,
        data: { type: "RPHUB_IMPORT_RESULT", requestId: msg.requestId, name: "海风" } });
    },
  };
  const local = { user_token: token, "plaza-blocked-authors-v1": JSON.stringify(blocked) };
  const ctx = vm.createContext({
    URL, URLSearchParams, crypto, AbortController, setTimeout, clearTimeout, setInterval() {},
    Vue: { reactive: v => v }, parent, location: here,
    localStorage: {
      getItem: key => local[key] ?? null,
      setItem: (key, value) => { local[key] = value; },
      removeItem: key => { delete local[key]; },
    },
    document: { addEventListener(name, cb) { events[name] = cb; } },
    addEventListener(name, cb) { events[name] = cb; },
    fetch: async (url, opts) => {
      sent.push([url.pathname, opts.method]);
      return response({});
    },
  });
  ctx.window = ctx;
  const studio = readFileSync(join(__dirname, "../public/studio-core.js"), "utf8");
  const changeLogin = vm.runInContext("const userTokenStorage = localStorage; (" +
    studio.match(/function storeLoginChange\(value\) \{[\s\S]*?\n\}/)[0] + ")", ctx);
  for (const name of ["square-catalog", "square-discovery", "square-collections", "square-hub", "square-notice", "square-reader"]) {
    vm.runInContext(readFileSync(join(__dirname, "../public", name + ".js"), "utf8"), ctx, { filename: name });
  }
  const [hub, notice, reader, api] = vm.runInContext("[hubMixin, noticeMixin, SquareReader, SquareAPI]", ctx);
  events.message({ source: parent, origin: "https://hub.invalid", data: { type: "RPHUB_IMPORT_READY" } });
  const card = { id: "a", favorite_count: 4, reviewed_at: "v1" };
  const app = {
    ...hub.data(), ...notice.data(), ...hub.methods, ...notice.methods,
    user: token ? { id: 1, download_credits: 1 } : null,
    cards: [card], byId: new Map([[card.id, card]]), p: { saved: [] },
    notify: msg => messages.push(msg),
    toggle(ids, id) { ids.includes(id) ? ids.splice(ids.indexOf(id), 1) : ids.unshift(id); },
  };
  const page = {
    ...reader.data(), ...reader.methods, card, data: { metrics: { ...card } }, user: app.user,
    $nextTick() {},
    $emit(k, v) {
      if (k === "credits") app.setCredits(v);
      if (k === "notify") app.notify(v);
    },
  };
  for (const [component, obj] of [[hub, app], [reader, page]]) {
    for (const [name, get] of Object.entries(component.computed)) Object.defineProperty(obj, name, { get });
  }
  hub.mounted.call(app);
  return { app, api, page, ctx, card, here, events, local, sent, imported, messages, response, changeLogin };
}

test("浏览器在初始化后保护登录信息，首页与通知请求不会触发反复刷新", async () => {
  for (const mode of ["null", "denied"]) {
    const { app, api, ctx, events, here, response, changeLogin } = setup();
    const read = ctx.localStorage.getItem;
    let reads = 0;
    ctx.localStorage.getItem = key => {
      if (key !== "user_token") return read(key);
      reads++;
      if (mode === "denied") throw Error("浏览器限制读取");
      return null;
    };
    ctx.fetch = async () => ({ ...response([]), headers: { get: () => "0" } });
    app.loadInbox = app.checkNotice = () => {};
    app.startNotices();
    for (let i = 0; i < 6; i++) {
      await api.api("/api/settings");
      await api.page("/api/cards?view=list");
      events.visibilitychange();
    }
    assert.equal(reads, 0);
    assert.equal(here.reloads, 0);
    changeLogin("");
    assert.equal(api.ensureAccount(), false);
    assert.equal(here.reloads, 1);
  }
});

test("旧工作台只发账号存储变更时仍能退出，重复事件只刷新一次", () => {
  const { here, events } = setup();
  events.storage({ key: "user_token", newValue: "first" });
  assert.equal(here.reloads, 0);
  events.storage({ key: "user_token", newValue: null });
  events.storage({ key: "user_token", newValue: null });
  assert.equal(here.reloads, 1);
});

test("工作台换号、退出、登录或从浏览器缓存恢复时，广场按新身份重新加载一次", () => {
  for (const [start, next, event] of [
    ["a", "b", "storage"], ["a", "", "storage"], ["", "b", "storage"],
    ["a", "b", "pageshow"], ["a", "", "visibilitychange"],
  ]) {
    const { app, here, changeLogin, events } = setup({ token: start });
    app.checkNotice = app.loadInbox = () => {};
    app.startNotices();
    events.storage({ key: "user_token" });
    assert.equal(here.reloads, 0);
    changeLogin(next);
    events[event]({ key: "user_token", persisted: true });
    events.storage({ key: "user_token" });
    assert.equal(here.reloads, 1);
  }
});

test("换号后即使 storage 事件尚未到达，旧页面也不能继续发评论、收藏或加载用户列表", async () => {
  const { app, api, changeLogin, sent } = setup();
  changeLogin("second");
  await app.accountAction("save", "a");
  await assert.rejects(api.api("/api/cards/a/comments", { content: "一段测试评论" }), /登录状态已变更/);
  await assert.rejects(api.page("/api/cards?mine=1"), /登录状态已变更/);
  await assert.rejects(api.adminApi("/api/cards/a", undefined, "DELETE"), /登录状态已变更/);
  assert.deepEqual(sent, [["/api/auth/me", "GET"]]);
  assert.equal(app.savedIds.length, 0);
});

test("请求在途时退出，旧回执不再修改页面", async () => {
  const { app, ctx, response, changeLogin, card } = setup();
  const wait = Promise.withResolvers();
  ctx.fetch = () => wait.promise;
  const saving = app.accountAction("save", card.id);
  changeLogin("");
  wait.resolve(response({ favorite: true, favorite_count: 5 }));
  await saving;
  assert.equal(card.favorite_count, 4);
  assert.equal(app.savedIds.length, 0);
});

test("底栏连点或交替点下载和导入均不提交，只有弹窗确认会执行一次原操作", async () => {
  for (const mode of ["download", "import"]) {
    const { page, api } = setup();
    const calls = [], pending = Promise.withResolvers();
    api.transfer = (_, importing) => {
      calls.push(importing);
      return pending.promise;
    };
    page.transfer(mode);
    page.transfer(mode);
    page.transfer(mode === "download" ? "import" : "download");
    assert.equal(page.transferMode, mode);
    assert.deepEqual(calls, []);
    page.transferMode = ""; // 取消后，迟到的确认也不再生效。
    await page.confirmTransfer();
    assert.deepEqual(calls, []);
    page.transfer(mode);
    const sending = page.confirmTransfer();
    await page.confirmTransfer();
    assert.deepEqual(calls, [mode === "import"]);
    pending.resolve({});
    await sending;
    assert.equal(page.transferMode, "");
    assert.equal(page.sending, false);
  }
});

test("访客必须点去登录，额度不足和预览样本不会意外发起下载", async () => {
  const { page, sent } = setup({ token: "" });
  const events = [];
  page.$emit = (...args) => events.push(args);
  page.transfer("download");
  page.transfer("download");
  assert.equal(page.transferMode, "login");
  assert.deepEqual(events, []);
  await page.confirmTransfer();
  assert.deepEqual(events, [["studio", "login"]]);
  page.user = { id: 1, download_credits: 0 };
  for (const mode of ["empty", "sample"]) {
    page.transferMode = "";
    page.card.sample = mode === "sample";
    page.transfer("download");
    assert.equal(page.transferMode, mode);
    await page.confirmTransfer();
  }
  assert.deepEqual(sent, [["/api/auth/me", "GET"]]);
});

test("用掉最后一次额度后读取文件失败，原页立即免扣重试，第二次导入成功", async () => {
  const { page, ctx, response, imported, messages } = setup();
  let requests = 0;
  ctx.fetch = async url => {
    if (url.pathname.endsWith("/download"))
      return response({ new_credits: 0, previously_downloaded: !!requests++, downloads_count: 8,
        download_url: "/api/cards/a/download/file" });
    return { ok: requests > 1, headers: { get: () => "1" }, arrayBuffer: async () => new ArrayBuffer(1) };
  };
  for (const cost of ["paid", "again"]) {
    assert.equal(page.transferCost(), cost);
    page.transfer("import");
    assert.equal(page.transferMode, "import");
    await page.confirmTransfer();
    assert.equal(page.user.download_credits, 0);
    assert.equal(page.data.metrics.downloads_count, 8);
  }
  assert.match(messages[0], /读取卡片文件失败/);
  assert.match(messages[1], /已将「海风」导入/);
  assert.equal(imported.length, 1);
});

test("取卡过程中切换账号时不向宿主发送文件，记账失败时不能显示已获取", async () => {
  const { api, card, page, changeLogin, imported, ctx, response } = setup();
  ctx.fetch = async () => ({ ok: false, json: async () => ({ error: "暂不可用" }) });
  page.transfer("import");
  await page.confirmTransfer();
  assert.equal(page.transferCost(), "paid");
  ctx.fetch = async url => url.pathname.endsWith("/download")
    ? response({ download_url: "/api/cards/a/download/file" })
    : { ok: true, headers: { get: () => "1" }, async arrayBuffer() {
        changeLogin("second");
        return new ArrayBuffer(1);
      } };
  await assert.rejects(api.transfer(card, true), /登录状态已变更/);
  assert.equal(imported.length, 0);
});

test("增删收藏后列表和详情使用服务端计数，较晚返回的旧详情和已读状态不能覆盖", async () => {
  const { app, api, page, card } = setup();
  const detail = Promise.withResolvers(), seen = Promise.withResolvers();
  api.getCard = () => detail.promise;
  api.api = async (path, _, method) => path.endsWith("/seen") ? seen.promise :
    method === "DELETE" ? { favorite: false, favorite_count: 0 } : { favorite: true, favorite_count: 12 };
  const loading = page.load(), checking = app.acknowledge(card);
  await app.accountAction("save", card.id);
  detail.resolve({ ...card, favorite_count: 6, metrics: { favorite_count: 6 } });
  seen.resolve({ favorite: false });
  await Promise.all([loading, checking]);
  assert.equal(card.favorite_count, 12);
  assert.equal(page.stats[2][2], 12);
  assert.ok(app.savedIds.includes(card.id));
  await app.accountAction("save", card.id);
  assert.equal(card.favorite_count, 0);
  assert.equal(page.stats[2][2], 0);
  assert.equal(app.savedIds.length, 0);
});

test("屏蔽一个作者后，未入首页的其他作者作品仍在广场收藏里", async () => {
  const { app, api } = setup({ blocked: [{ id: 7 }] });
  api.api = async path => {
    if (path === "/api/user/me") return { user: app.user };
    if (!path.includes("favorites")) return [];
    return { pageSize: 12, total: 2, page: 1, items: [
      { id: "b", name: "秋", uploader_user_id: 7 }, { id: "c", name: "春", uploader_user_id: 9 },
    ] };
  };
  app.loadMyWorks = () => {};
  app.adopt = cards => app.cards.push(...cards);
  await app.syncAccount();
  assert.deepEqual(app.cards.map(c => c.id), ["a", "c"]);
  assert.deepEqual(Array.from(app.otherSaved, c => c.id), ["b"]);
});

test("模板回复通知直达工作台评论，角色卡回复继续在广场内打开", async () => {
  const { app, here } = setup();
  await app.openMessage({ type: "reply", template_id: "t" });
  const params = new URL(here.href, here.origin).searchParams;
  assert.equal(params.get("open"), "template");
  assert.equal(params.get("id"), "t");
  assert.equal(params.get("section"), "comments");
  app.openCardById = (id, comments) => [id, comments];
  assert.deepEqual(await app.openMessage({ type: "reply", card_id: "a" }), ["a", true]);
});

test("普通审核员没有管理权限，管理登录与广场账号可独立切换", async () => {
  const { app, ctx, page, card, response } = setup();
  const { computed } = vm.runInContext("noticeMixin", ctx);
  const calls = [];
  ctx.fetch = async (url, options) => {
    calls.push([url.pathname, !!options.headers.Authorization]);
    return response(url.pathname === "/api/auth/me" ? { user: { id: 12 } } : { success: true });
  };
  Object.assign(page.data, { review_status: "approved", uploader_user_id: 3 });
  assert.deepEqual(Object.keys(page.moderationActions), []);
  page.user.is_moderator = 1;
  assert.deepEqual(Object.keys(page.moderationActions), ["hold", "delete"]);
  page.data.uploader_user_id = page.user.id;
  assert.deepEqual(Object.keys(page.moderationActions), ["delete"]);
  page.data.uploader_user_id = 3;
  await app.syncAdmin();
  page.admin = app.admin;
  assert.equal(computed.roleName.call(app), "管理员");
  assert.deepEqual(Object.keys(page.moderationActions), ["feature", "heat", "hold", "delete"]);
  page.data.review_status = "unreviewed";
  assert.ok(!page.moderationActions.feature);
  page.data.review_status = "approved";
  page.$refs = { modDialog: { showModal() {}, close() {} } };
  await page.openAction("heat");
  await page.confirmAction();
  assert.deepEqual(calls, [["/api/auth/me", false], ["/api/cards/" + card.id + "/heat", false]]);
  page.user = null;
  page.transfer("download");
  assert.equal(page.transferMode, "download");
  assert.equal(page.transferCost(), "mod");
});

test("恢复上次阅读、浏览足迹只批量读取列表，不触发审核台选卡", async () => {
  const { ctx, api } = setup();
  vm.runInContext(readFileSync(join(__dirname, "../public/square-remote.js"), "utf8"), ctx);
  const { ensureCards } = vm.runInContext("remoteMixin.methods", ctx);
  const ids = Array.from({ length: 101 }, (_, i) => String(i + 1));
  const sizes = [];
  api.page = async path => {
    const url = new URL(path, "https://test.invalid");
    assert.equal(url.pathname, "/api/cards");
    assert.equal(url.searchParams.get("view"), "list");
    assert.equal(url.searchParams.get("sort"), "lookup");
    const batch = JSON.parse(url.searchParams.get("ids"));
    sizes.push(batch.length);
    return { items: batch.map(id => ({ id, name: id, tags: [] })) };
  };
  const got = [];
  const owner = { byId: new Map(), user: {}, adopt: rows => got.push(...rows.map(c => c.id)) };
  await ensureCards.call(owner, [...ids, ids[0]]);
  assert.deepEqual(sizes, [50, 50, 1]);
  assert.deepEqual(got, ids);
  const url = new URL(api.href("card", "a", "review"), "https://test.invalid");
  assert.equal(url.searchParams.get("section"), "review");
});
