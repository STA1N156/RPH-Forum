const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// 运行广场实际的请求、阅读器、通知和账号逻辑。登录记录、宿主和请求均为内存中的替身。
function setup({ token = "first", blocked = [], firstShelf } = {}) {
  const events = {}, sent = [], imported = [], messages = [];
  const response = (data) => ({ ok: true, json: async () => data });
  const here = { origin: "https://test.invalid", pathname: "/", hash: "", reloads: 0,
    assign(url) { this.href = url; }, reload() { this.reloads++; } };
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
    history: { replaceState(state) { this.state = state; } },
    localStorage: {
      getItem: key => local[key] ?? null,
      setItem: (key, value) => { local[key] = value; },
      removeItem: key => { delete local[key]; },
    },
    document: { currentScript: firstShelf && { hasAttribute: key => key === "data-preload-newest" },
      addEventListener(name, cb) { events[name] = cb; } },
    addEventListener(name, cb) { events[name] = cb; },
    fetch: async (url, opts) => {
      if (firstShelf && url.pathname === "/api/cards") return response(firstShelf(url, opts));
      sent.push([url.pathname, opts.method]);
      return response({});
    },
  });
  ctx.window = ctx;
  const studio = readFileSync(join(__dirname, "../public/studio-core.js"), "utf8");
  const changeLogin = vm.runInContext("const userTokenStorage = localStorage; (" +
    studio.match(/function storeLoginChange\(value, viewerId\) \{[\s\S]*?\n\}/)[0] + ")", ctx);
  for (const name of ["card-import", "square-catalog", "square-discovery", "square-collections", "square-hub", "square-notice", "square-reader"]) {
    vm.runInContext(readFileSync(join(__dirname, "../public", name + ".js"), "utf8"), ctx, { filename: name });
  }
  const [hub, notice, reader, api] = vm.runInContext("[hubMixin, noticeMixin, SquareReader, SquareAPI]", ctx);
  events.message({ source: parent, origin: "https://hub.invalid", data: { type: "RPHUB_IMPORT_READY" } });
  const card = { id: "a", favorite_count: 4, reviewed_at: "v1" };
  const app = {
    ...hub.data(), ...notice.data(), ...hub.methods, ...notice.methods,
    rememberView() {}, pageState() { return { square: true }; },
    user: token ? { id: 1, download_credits: 1 } : null,
    cards: [card], byId: new Map([[card.id, card]]), p: { saved: [] },
    notify: msg => messages.push(msg),
    toggle(ids, id) { ids.includes(id) ? ids.splice(ids.indexOf(id), 1) : ids.unshift(id); },
  };
  const page = {
    ...reader.data(), ...reader.methods, card, data: { metrics: { ...card } }, user: app.user,
    transferCredits: n => app.setCredits(n), transferNotice: app.notify,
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

test("本机分区按访客和用户分别读取，不把旧账号的偏好交给新账号", () => {
  const { api, local, changeLogin } = setup();
  assert.equal(api.partitionKey(), "");
  api.bindViewer(7);
  local[api.partitionKey()] = JSON.stringify({ audiences: ["male"] });
  assert.equal(api.readPartitions().audiences[0], "male");
  api.bindViewer(8);
  assert.equal(api.readPartitions(), null);
  changeLogin("another", 9);
  const current = JSON.parse(local["wanxiang-viewer-v1"]);
  assert.equal(current.id, 9);
  assert.equal(current.change, local["plaza-account-change-v1"]);
  changeLogin("");
  assert.equal(local["wanxiang-viewer-v1"], undefined);
  assert.equal(setup({token:""}).api.partitionKey(), "wanxiang-partitions-v1:guest");
});

function logoutPage(options) {
  const state = setup(options);
  state.local.r18_confirmed = "1";
  state.app.$refs = { logout: {
    open: false, showModal() { this.open = true; }, close() { this.open = false; },
  } };
  return state;
}

test("我的空间只允许已登录的用户退出，访客保留登录和注册，取消不发请求", async () => {
  const html = readFileSync(join(__dirname, "../public/index.html"), "utf8");
  assert.match(html, /v-if="!user" @click="studio\('register'\)">注册/);
  assert.match(html, /v-if="user" class="hub-logout" aria-haspopup="dialog" @click="hubEntry\('logout'\)".*退出账号/);
  assert.match(html, /v-if="role==='author'" class="hub-profile".*hubEntry\('my-page'\)/);
  assert.match(html, /v-for="group in spaceGroups"[\s\S]*?in group.actions"[^>]*@click="hubEntry\(k\)"/);
  for (const target of ["tags", "templates", "announcement", "rules"])
    assert.ok(html.split('<details class="hub-more">')[1].split("</details>")[0].includes("'" + target + "'"));
  for (const token of ["", "first"]) {
    const { app, local, sent, here, ctx } = logoutPage({ token });
    await new Promise(setImmediate);
    app.role = token ? "player" : "guest";
    const groups = vm.runInContext("noticeMixin.computed.spaceGroups", ctx).call(app);
    assert.equal(groups.some(g => g.key === "overview"), !!token);
    assert.equal(groups.some(g => g.actions.some(([k]) => k === "settings")), !!token);
    app.admin = true;
    app.hubEntry("logout");
    assert.equal(app.$refs.logout.open, !!token);
    app.cancelLogout();
    await app.confirmLogout();
    assert.equal(local.user_token, token);
    assert.equal(local.r18_confirmed, "1");
    assert.equal(here.reloads, 0);
    assert.deepEqual(sent, [["/api/auth/me", "GET"]]);
  }
});

test("确认退出只提交一次，204 后同步其他广场页面，保留独立管理员会话", async () => {
  const { app, local, ctx, here, api } = logoutPage();
  await new Promise(setImmediate);
  const other = setup();
  const pending = Promise.withResolvers(), requests = [];
  app.admin = true;
  ctx.fetch = (url, options) => {
    requests.push([url.pathname, options.method]);
    return pending.promise;
  };
  app.askLogout();
  const ending = app.confirmLogout();
  app.cancelLogout();
  await app.confirmLogout();
  assert.equal(app.$refs.logout.open, true);
  assert.equal(app.signingOut, true);
  assert.equal(local.user_token, "first");
  assert.equal(here.reloads, 0);
  pending.resolve(new Response(null, { status: 204 }));
  await ending;
  assert.deepEqual(requests, [["/api/user/logout", "POST"]]);
  assert.equal(app.user, null);
  assert.equal(app.admin, true);
  assert.equal(app.$refs.logout.open, false);
  assert.equal(local.user_token, undefined);
  assert.equal(local.r18_confirmed, undefined);
  assert.ok(local["plaza-account-change-v1"]);
  assert.equal(api.ensureAccount(), false);
  assert.equal(here.reloads, 1);
  other.local["plaza-account-change-v1"] = local["plaza-account-change-v1"];
  other.events.storage({ key: "plaza-account-change-v1" });
  other.events.storage({ key: "user_token", newValue: null });
  assert.equal(other.here.reloads, 1);
});

test("退出请求失败时可原地重试，换号后旧请求不能清除新登录", async () => {
  for (const mode of ["offline", "error", "storage", "switch", "legacy"]) {
    const { app, ctx, local, here, changeLogin } = logoutPage();
    const previous = app.user;
    ctx.fetch = async () => {
      if (mode === "offline") throw Error("offline");
      if (mode === "storage") ctx.localStorage.removeItem = () => { throw Error("blocked"); };
      if (mode === "switch") changeLogin("next");
      if (mode === "legacy") local.user_token = "next";
      return new Response(null, { status: mode === "error" ? 503 : 204 });
    };
    app.askLogout();
    await app.confirmLogout();
    assert.equal(app.signingOut, false);
    assert.equal(app.user, previous);
    assert.equal(local.r18_confirmed, "1");
    if (mode === "switch" || mode === "legacy") {
      assert.equal(local.user_token, "next");
      assert.equal(here.reloads, 1);
      continue;
    }
    assert.equal(local.user_token, "first");
    assert.equal(local["plaza-account-change-v1"], undefined);
    assert.equal(here.reloads, 0);
    assert.equal(app.$refs.logout.open, true);
    assert.match(app.logoutError, /退出失败/);
    if (mode !== "storage") {
      ctx.fetch = async () => new Response(null, { status: 204 });
      await app.confirmLogout();
      assert.equal(here.reloads, 1);
    }
  }
});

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

test("首排在挂载前预取并只消费一次，沿用屏蔽条件与访客限制，失败可重取", async () => {
  const requests = [];
  const { api, ctx } = setup({ token: "", blocked: [{ id: 12 }], firstShelf(url, opts) {
    requests.push([url.searchParams.get("sort"), opts.priority, url.searchParams.get("exclude_r18"),
      url.searchParams.get("blocked_authors")]);
    return requests.length === 1 ? null : [];
  } });
  ctx.sectionNames = { newest: "最新上架", weekly: "本周热门" };
  assert.deepEqual(requests, [["newest", "high", "1", "[12]"]]);
  const shelves = await api.catalog();
  assert.deepEqual(Array.from(shelves.failed), ["newest"]);
  assert.deepEqual(requests.map(r => r[0]), ["newest", "weekly"]);
  await api.reloadShelf("newest");
  assert.deepEqual(requests.map(r => r[0]), ["newest", "weekly", "newest"]);
});

test("导入时关闭阅读器，父页面仍然收到次数和导入结果", async () => {
  for (const failed of [false, true]) {
    const { page, api, app, messages } = setup();
    const pending = Promise.withResolvers();
    api.transfer = async (_, importing, charged) => {
      await pending.promise;
      charged({ new_credits: 0 });
      if (failed) throw Error("保存失败");
      return { imported_name: "海风" };
    };
    page.transfer("import");
    const sending = page.confirmTransfer();
    page.disposed = true;
    page.$emit = () => {};
    pending.resolve();
    await sending;
    assert.equal(app.user.download_credits, 0);
    assert.equal(page.card.already_downloaded, true);
    assert.equal(messages.at(-1), failed ? "保存失败" : "已将「海风」导入角色库");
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

function cardResponse(body, headers = {}, status = 200) {
  return new Response(body, {
    status, headers: {
      "X-RPH-Receipt": JSON.stringify({ success: true, new_credits: 0, downloads_count: 8 }),
      "Content-Type": "image/png", ...headers,
    },
  });
}

test("一趟请求按真实分块更新进度，宿主确认前不报完成，切卡也不能并行扣次", async t => {
  const { api, page, events, ctx } = setup();
  const requests = [], posted = [];
  const { percent, amount } = ctx.CardImport.meter.computed;
  const current = () => percent.call({ state: page.importProgress });
  const flush = () => new Promise(setImmediate);
  let stream;
  const body = new ReadableStream({ start(c) { stream = c; } });
  ctx.fetch = async (url, options) => {
    requests.push([url.pathname, options.method, JSON.parse(options.body)]);
    return cardResponse(body, { "Content-Length": "4" });
  };
  ctx.parent.postMessage = (msg, origin) => posted.push({ msg, origin });
  page.transfer("import");
  const sending = page.confirmTransfer();
  t.after(() => clearTimeout(page.doneTimer));
  assert.equal(page.importProgress.phase, "preparing");
  assert.equal(current(), null);
  assert.equal(page.user.download_credits, 1);
  await assert.rejects(api.transfer({ id: "b" }, true), /仍在导入/);
  stream.enqueue(Uint8Array.of(1));
  await flush();
  assert.equal(page.user.download_credits, 0);
  assert.equal(page.importProgress.phase, "downloading");
  assert.equal(current(), 25);
  assert.equal(amount.call({ state: page.importProgress }), "1 B / 4 B");
  stream.enqueue(Uint8Array.of(2, 3, 4));
  await flush();
  assert.equal(current(), 99);
  assert.equal(posted.length, 0);
  stream.close();
  await flush();
  assert.equal(posted.length, 1);
  const { msg, origin } = posted[0];
  const reply = requestId => events.message({ source: ctx.parent, origin,
    data: { type: "RPHUB_IMPORT_RESULT", requestId, name: "海风" } });
  reply("旧请求");
  await flush();
  assert.equal(page.importProgress.phase, "saving");
  assert.equal(current(), null);
  assert.deepEqual([...new Uint8Array(msg.buffer)], [1, 2, 3, 4]);
  await assert.rejects(api.transfer({ id: "b" }, true), /仍在导入/);
  reply(msg.requestId);
  await sending;
  assert.equal(page.importProgress.phase, "done");
  assert.equal(page.importProgress.name, "海风");
  assert.equal(current(), 100);
  assert.deepEqual(requests, [["/api/cards/a/download", "POST", { delivery: "import", inline: true }]]);
});

test("等回执和收卡过程均限制无数据时长，每块重置计时，超时只核对余额不自动重试", async () => {
  const { page, ctx, imported, messages, response } = setup();
  await new Promise(setImmediate); // 先结束挂载时的管理员检查，再切换到导入专用的计时器。
  const requests = [], timers = new Set();
  const delays = [];
  ctx.setTimeout = (fn, delay) => {
    delays.push(delay);
    timers.add(fn);
    return fn;
  };
  ctx.clearTimeout = fn => timers.delete(fn);
  const currentTimer = () => {
    assert.equal(timers.size, 1);
    return [...timers][0];
  };
  ctx.fetch = async (url, { signal }) => {
    requests.push(url.pathname);
    if (url.pathname === "/api/user/me") return response({ user: { id: 1, download_credits: 1 } });
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  page.transfer("import");
  const preparing = page.confirmTransfer();
  currentTimer()();
  await preparing;
  await new Promise(setImmediate);
  assert.deepEqual(requests, ["/api/cards/a/download", "/api/user/me"]);
  assert.deepEqual(delays, [45000, 15000]); // 导入超时后只发一次有时限的余额查询。
  assert.equal(page.transferCost(), "paid");
  assert.equal(page.sending, false);
  assert.equal(timers.size, 0);
  assert.match(messages.at(-1), /超时/);
  let stream;
  ctx.fetch = async (url, { signal }) => {
    requests.push(url.pathname);
    return cardResponse(new ReadableStream({ start(c) {
      stream = c;
      signal.addEventListener("abort", () => c.error(signal.reason));
    } }));
  };
  page.transfer("import");
  const receiving = page.confirmTransfer();
  await new Promise(setImmediate);
  const previous = currentTimer();
  stream.enqueue(Uint8Array.of(1, 2));
  await new Promise(setImmediate);
  assert.notEqual(previous, currentTimer());
  assert.deepEqual(delays.slice(2), [45000, 45000, 45000]);
  currentTimer()();
  await receiving;
  assert.equal(timers.size, 0);
  assert.equal(page.user.download_credits, 0);
  assert.equal(page.transferCost(), "again");
  assert.equal(page.importProgress, null);
  assert.match(messages.at(-1), /超时/);
  assert.equal(imported.length, 0);
  assert.deepEqual(requests, ["/api/cards/a/download", "/api/user/me", "/api/cards/a/download"]);
});

test("工作台换号时中断在途文件，旧卡不发往 RP-Hub，普通下载仍沿用浏览器接管", async () => {
  const { card, ctx, imported, response } = setup();
  const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
  const { watch, ref } = vm.runInNewContext(read("vue.global.js") + "\nVue");
  const native = [];
  const received = Promise.withResolvers();
  Object.assign(ctx, {
    watch, API_BASE: "", currentUser: ref({ id: 1 }), userToken: ref("first"),
    isAdmin: ref(false), isLoggedIn: ref(true), canModerate: ref(false),
    isCardOwnedByCurrentUser: () => false, downloadCredits: ref(1), cards: ref([card]), selectedCard: ref(card),
    preparingCardIds: new Set(), overlappingCardRequests: false, creditSnapshotVersion: 0,
    cardTransferProgress: {}, cardImportController: null, cardDoneTimer: null, rphubImportOrigin: ref("https://hub.invalid"),
    userAuthHeaders: () => ({}), sendCardToRPHub: () => imported.push(card.id),
    triggerDirectDownload: url => native.push(url), showToast() {},
    fetch: async (url, { signal, body }) => {
      if (JSON.parse(body).delivery === "browser") return response({ download_url: "/file" });
      return cardResponse(new ReadableStream({ start(c) {
        received.resolve({ signal, stream: c });
        signal.addEventListener("abort", () => c.error(signal.reason));
      } }));
    },
  });
  const core = read("studio-core.js");
  const download = vm.runInContext(core.slice(core.indexOf("const prepareCardDownload ="),
    core.indexOf("// ============== Edit Card")) + "downloadCard", ctx);
  const transferring = download(card, true);
  const { signal, stream } = await received.promise;
  stream.enqueue(Uint8Array.of(1));
  await new Promise(setImmediate);
  assert.equal(ctx.cardTransferProgress.phase, "downloading");
  ctx.currentUser.value = { id: 2 };
  assert.equal(signal.aborted, true);
  await transferring;
  assert.equal(imported.length, 0);
  assert.equal(ctx.cardTransferProgress.cardId, "");
  await download({ id: "b" });
  assert.deepEqual(native, ["/file"]);
});

test("缺少文件大小或内容经过压缩时只显示已接收字节，不拿压缩长度当作传输总量", async () => {
  const { ctx } = setup();
  const { read, meter } = ctx.CardImport;
  for (const headers of [{}, { "Content-Encoding": "gzip", "Content-Length": "1" }]) {
    const file = cardResponse(new ReadableStream({ start(c) {
      c.enqueue(Uint8Array.of(1, 2));
      c.enqueue(Uint8Array.of(3));
      c.close();
    } }), headers);
    const updates = [];
    const buffer = await read("a", { file }, {}, state => updates.push(state));
    assert.deepEqual([...new Uint8Array(buffer)], [1, 2, 3]);
    for (const state of updates) assert.equal(meter.computed.percent.call({ state }), null);
    assert.match(meter.computed.amount.call({ state: updates[1] }), /已接收 2 B/);
    assert.equal(file.body.locked, false);
  }
});

test("空文件、截断、异常长度、标示或实际超限均不发送给宿主，超限停止读取", async () => {
  const { api, card, ctx, imported } = setup();
  const over = 100 * 1024 * 1024 + 1;
  for (const [length, part, message, cancelled] of [
    [0, null, /为空/, false],
    [3, Uint8Array.of(1), /未下载完整/, false],
    [1, Uint8Array.of(1, 2), /大小异常/, true],
    [over, null, /超过 100 MB/, true],
    // 仅模拟块的长度，超限时应先取消，不能分配一个超大缓冲区。
    [0, { byteLength: over }, /超过 100 MB/, true],
  ]) {
    let stopped = false;
    const body = new ReadableStream({
      start(c) { if (part) c.enqueue(part); if (!cancelled) c.close(); },
      cancel() { stopped = true; },
    });
    ctx.fetch = async () => cardResponse(body, length ? { "Content-Length": String(length) } : {});
    await assert.rejects(api.transfer(card, true), message);
    assert.equal(stopped, cancelled);
    assert.equal(body.locked, false);
  }
  assert.equal(imported.length, 0);
});

test("同次请求生成文件失败也同步已扣额度，宿主失败时不报成功或自动重试", async () => {
  const { page, ctx, messages, events } = setup();
  let calls = 0, deliveries = 0;
  ctx.fetch = async () => ++calls === 1
    ? cardResponse(JSON.stringify({ error: "生成下载文件失败" }), { "Content-Type": "application/json" }, 500)
    : cardResponse(Uint8Array.of(1, 2));
  ctx.parent.postMessage = ({ requestId }, origin) => {
    deliveries++;
    events.message({ source: ctx.parent, origin,
      data: { type: "RPHUB_IMPORT_RESULT", requestId, error: "已导入，请手动切换" } });
  };
  for (const expected of ["生成下载文件失败", "已导入，请手动切换"]) {
    page.transfer("import");
    await page.confirmTransfer();
    assert.equal(messages.at(-1), expected);
    assert.equal(page.user.download_credits, 0);
    assert.equal(page.transferCost(), "again");
    assert.equal(page.importProgress, null);
    assert.equal(page.sending, false);
  }
  assert.equal(calls, 2);
  assert.equal(deliveries, 1);
});

test("单请求导入收到回执之前换号，旧回执不扣新账号次数，不提交到角色库", async () => {
  const { page, ctx, changeLogin, imported } = setup();
  const pending = Promise.withResolvers();
  ctx.fetch = () => pending.promise;
  page.transfer("import");
  const sending = page.confirmTransfer();
  changeLogin("second");
  pending.resolve(cardResponse(Uint8Array.of(1, 2)));
  await sending;
  assert.equal(page.user.download_credits, 1);
  assert.equal(page.transferCost(), "paid");
  assert.equal(page.importProgress, null);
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
  // 书单的评论和回复都打开那份书单，并翻到评论。
  app.openList = (at) => at;
  for (const type of ["list_comment", "reply"]) {
    assert.equal(app.messageGo({ type, list_id: "rain", actor: { id: 3 } }), "查看评论");
    assert.equal(await app.openMessage({ type, list_id: "rain", actor: { id: 3 } }), "rain/talk");
  }
  assert.equal(app.messageAction({ type: "list_comment" }), "评论了你的书单");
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

test("首页先取最新和更新，慢请求不阻塞下一组，首屏不要求分页总数", async () => {
  const { ctx, api, response } = setup();
  await new Promise(setImmediate);
  const timers = new Map(), requests = [], groups = [];
  const first = Promise.withResolvers(), late = Promise.withResolvers();
  ctx.sectionNames = { newest: "", releases: "", daily: "", weekly: "", monthly: "", featured: "" };
  ctx.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
  ctx.clearTimeout = fn => timers.delete(fn);
  ctx.fetch = async (url, options) => {
    const key = url.searchParams.get("sort");
    requests.push([key || url.pathname + "?" + url.searchParams.get("sorts"), options.priority]);
    if (key === "newest") await first.promise;
    if (key === "releases") await late.promise;
    return response(key ? [] : { daily: [], featured: [], weekly: [], monthly: [] });
  };
  const all = api.catalog((key, rows) => groups.push([key, rows !== null]));
  assert.deepEqual(requests, [["newest","high"], ["releases","high"]]);
  [...timers].find(([, ms]) => ms === 250)[0]();
  await new Promise(setImmediate);
  // 首屏以外的四栏合成一次取，不用等首屏。
  assert.deepEqual(requests.slice(2), [["/api/card-shelves?daily,featured,weekly,monthly", "low"]]);
  assert.deepEqual(groups, [["daily", true], ["featured", true], ["weekly", true], ["monthly", true]]);
  first.resolve(); late.resolve();
  assert.deepEqual(Array.from((await all).failed), []);
  assert.equal(timers.size, 0);
});

test("首页下面几栏合起来取不到时，改成一栏一栏地取，坏一栏不影响别的", async () => {
  const { ctx, api, response } = setup();
  await new Promise(setImmediate);
  ctx.sectionNames = { newest: "", releases: "", daily: "", weekly: "", monthly: "", featured: "" };
  for (const merged of [() => { throw Error("offline"); }, () => ({ ok: false, status: 404, headers: new Headers(), json: async () => ({}) }),
    () => response({ daily: [], monthly: null })]) {
    const requests = [];
    ctx.fetch = async url => {
      const key = url.searchParams.get("sort");
      requests.push(key || "合并");
      if (!key) return merged();
      if (key === "weekly") throw Error("offline");
      return response([]);
    };
    const shelves = await api.catalog();
    assert.deepEqual(Array.from(shelves.failed), ["weekly"]);
    assert.equal(requests.filter(key => key === "合并").length, 1);
    assert.equal(new Set(requests).size, requests.length, "每栏最多再取一次");
  }
});

test("列表读响应头和正文都有时限，筛选取消与超时分开处理，写操作不重试", async () => {
  const { ctx, api, response } = setup();
  await new Promise(setImmediate);
  const timers = new Map();
  ctx.setTimeout = (fn, ms) => { timers.set(fn, ms); return fn; };
  ctx.clearTimeout = fn => timers.delete(fn);
  for (const phase of ["headers", "body", "cancel"]) {
    ctx.fetch = async (url, { signal }) => {
      const hang = () => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
      return phase === "headers" ? hang() : { ok: true, json: hang };
    };
    const caller = new AbortController();
    const request = phase === "headers" ? api.reloadShelf("newest") : api.page("/api/cards?sort=latest", caller.signal);
    await new Promise(setImmediate);
    assert.deepEqual([...timers.values()], [15000]);
    if (phase === "cancel") {
      caller.abort();
      await assert.rejects(request, { name: "AbortError" });
    } else {
      [...timers.keys()][0]();
      await assert.rejects(request, /超时/);
      assert.equal(caller.signal.aborted, false);
    }
    assert.equal(timers.size, 0);
  }
  let calls = 0;
  ctx.fetch = async () => { calls++; assert.equal(timers.size, 0); return response({}); };
  await api.api("/api/cards", {});
  assert.equal(calls, 1);
});

test("两类待审只取数量，缺少计数时不把其中一类误当成零，旧回复不能覆盖新的结果", async () => {
  const { app, ctx, response } = setup();
  await new Promise(setImmediate);
  const total = vm.runInContext("noticeMixin.computed.reviewTotal", ctx);
  app.moderator = true;
  const previous = Promise.withResolvers();
  let pass = 0;
  const paths = [];
  ctx.fetch = async url => {
    paths.push(url);
    const n = pass;
    if (n === 1) await previous.promise;
    return { ...response([]), headers: { get: () => url.pathname === "/api/cards" ? "18" : n ? String(n) : null } };
  };
  await app.loadReviewCount();
  assert.equal(total.call(app), null);
  pass = 1;
  const old = app.loadReviewCount();
  pass = 2;
  await app.loadReviewCount();
  previous.resolve();
  await old;
  assert.equal(total.call(app), 20);
  assert.equal(paths.length, 6);
  assert.ok(paths.every(url => url.searchParams.get("mine") === "1" && url.searchParams.get("count_only") === "1"));
});

test("我的空间进审核关闭弹窗，浏览器恢复时只发一次管理员检查", async () => {
  const { app, ctx, here, response, events } = setup();
  await new Promise(setImmediate);
  app.panel = { open: true, close() { this.open = false; } };
  app.drawer = app.suggest = true;
  app.studio("reviews");
  assert.equal(app.panel.open || app.drawer || app.suggest, false);
  assert.equal(new URL(here.href, here.origin).searchParams.get("open"), "reviews");
  let checks = 0, syncs = 0;
  ctx.fetch = async url => { if (url.pathname === "/api/auth/me") checks++; return response({}); };
  app.syncAccount = () => { syncs++; };
  events.visibilitychange();
  events.pageshow({ persisted: true });
  await new Promise(setImmediate);
  assert.deepEqual([checks, syncs], [1, 1]);
});

test("相关推荐排除审核员和作者在其他列表读到的非公开作品", () => {
  const { ctx } = setup();
  const similar = vm.runInContext("similarWorks", ctx);
  const pool = ["approved", "pending", "rejected", "unreviewed", undefined].map((review_status, id) =>
    ({ id, review_status, labels: ["日常"], g: "现代" }));
  const list = similar({ id: 999, labels: ["日常"], g: "现代" }, pool);
  assert.deepEqual(Array.from(list, row => (row.card || row).id), [0, 4]);
});

test("消息面板直接展示全部返回记录，失败保留上次结果并在原地重试，不把未读误清零", async () => {
  const { app, api } = setup();
  const calls = [];
  app.open = name => { app.modal = name; app.panel = { open: true }; };
  app.inbox.items = [{ id: 1 }];
  app.inbox.unread = 1;
  api.api = async path => { calls.push(path); throw Error("offline"); };
  await app.openInbox();
  assert.equal(app.inbox.failed, true);
  assert.equal(app.inbox.items[0].id, 1);
  assert.equal(app.inbox.unread, 1);
  api.api = async path => {
    calls.push(path);
    return { items: [{ id: 2 }, { id: 1 }], unread: 1 };
  };
  await app.refreshInbox();
  assert.equal(app.inbox.failed, false);
  assert.equal(app.inbox.items.length, 2);
  assert.equal(app.inbox.unread, 0);
  assert.deepEqual(calls, ["/api/notifications", "/api/notifications", "/api/notifications/read"]);
  assert.equal(app.modal, "消息");
});

test("消息轮询和打开窗口共用请求，提前关闭或后台轮询不会标为已读", async () => {
  const { app, api } = setup();
  let resolve;
  const paths = [];
  app.open = name => { app.modal = name; app.panel = { open: true }; };
  api.api = path => { paths.push(path); return new Promise(done => { resolve = done; }); };
  const polling = app.loadInbox();
  const showing = app.openInbox();
  app.panel.open = false;
  resolve({ items: [{ id: 1 }], unread: 1 });
  await Promise.all([polling, showing]);
  assert.equal(app.inbox.unread, 1);
  assert.equal(app.inbox.busy, false);
  assert.deepEqual(paths, ["/api/notifications"]);
});

test("两个标签页打开同名表单，外部登录状态切换仍立即生效", () => {
  const { api, here } = setup();
  let reloads = 0;
  here.reload = () => reloads++;
  api.trackForm(here.origin + "/studio.html?form=1#open=upload&dialog=a");
  api.ensureAccount({ key: "user_token", newValue: "changed", url: here.origin + "/studio.html?form=1#open=upload&dialog=b" });
  assert.equal(reloads, 1);
});

test("收藏加载失败保留已有列表，重试成功后恢复，连点不重复请求", async () => {
  const { app, api } = setup();
  app.remoteSaved = ["a"];
  app.loadMyWorks = () => {};
  api.api = async () => { throw Error("offline"); };
  await app.syncAccount();
  assert.equal(app.savedError, true);
  assert.deepEqual(app.remoteSaved, ["a"]);
  let requests = 0;
  api.api = async path => {
    if (path === "/api/user/me") { requests++; return { user: app.user }; }
    if (path.includes("favorites")) return { page: 1, pageSize: 12, total: 0, items: [] };
    return [];
  };
  await Promise.all([app.retrySaved(), app.retrySaved()]);
  assert.equal(requests, 1);
  assert.equal(app.savedError, false);
  assert.equal(app.savedRetrying, false);
  assert.equal(app.remoteSaved.length, 0);
});

// 广场自己的登录框。打开、关闭、历史记录沿用表单弹窗的规则，这里只验提交之后的去向。
function signinPage(reply) {
  const s = setup({ token: "" });
  const calls = [];
  s.ctx.fetch = async (url, options) => { calls.push([url, JSON.parse(options.body)]); return { ok: reply.status === 200, status: reply.status, json: async () => reply.body }; };
  s.ctx.Vue.nextTick = fn => Promise.resolve().then(fn);
  s.ctx.innerWidth = 390;
  const frame = {};
  Object.assign(s.app, { panel: { open: false }, modal: "", detailOpen: false,
    $refs: { spaceDialog: { showModal() { s.dialog = "open"; }, close() { s.dialog = "closed"; }, style: { removeProperty() {} } }, spaceFrame: frame } });
  s.ctx.history.pushState = function (state) { this.state = state; };
  s.ctx.history.back = () => { s.app.dismissSpaceForm(); };
  s.app.openSpaceForm("login");
  return { ...s, calls, frame };
}

test("在广场直接登录：不加载工作台，写下的登录记录和工作台一致，成功后同步账号", async () => {
  const s = signinPage({ status: 200, body: { token: "fresh", user: { id: 7 } } });
  assert.equal(s.dialog, "open");
  assert.equal(s.app.spaceForm.native, true);
  Object.assign(s.app.signin, { username: "小白", password: "secret-1" });
  await s.app.submitSignin();
  assert.deepEqual(s.calls, [["/api/user/login", { username: "小白", password: "secret-1" }]]);
  assert.equal(s.local.user_token, "fresh");
  const viewer = JSON.parse(s.local["wanxiang-viewer-v1"]);
  assert.equal(viewer.id, 7);
  assert.equal(viewer.change, s.local["plaza-account-change-v1"]);
  assert.equal(s.app.signin.password, "", "密码不留在页面里");
  assert.equal(s.here.reloads, 1);
});

test("密码不对时留在原地说明原因，不写任何登录记录", async () => {
  const s = signinPage({ status: 401, body: { error: "账号或密码错误" } });
  Object.assign(s.app.signin, { username: "小白", password: "nope" });
  await s.app.submitSignin();
  assert.equal(s.app.signin.error, "账号或密码错误");
  assert.equal(s.app.signin.busy, false);
  assert.equal(s.dialog, "open");
  assert.equal(s.local.user_token, "");
  assert.equal(s.here.reloads, 0);
});

test("要换密码或绑邮箱的账号交给工作台接着走，这次登录不保存", async () => {
  for (const body of [{ token: "t", must_change_password: true, user: { id: 7 } }, { token: "t", user: { id: 7, requires_email_binding: true } }]) {
    const s = signinPage({ status: 200, body });
    Object.assign(s.app.signin, { username: "小白", password: "secret-1" });
    await s.app.submitSignin();
    await Promise.resolve();
    assert.equal(s.local.user_token, "");
    assert.equal(s.app.spaceForm.native, false);
    assert.match(s.app.spaceForm.src, /\/studio\.html\?form=1#open=login&dialog=/);
    assert.deepEqual({ ...s.frame.signinHandoff }, { username: "小白", password: "secret-1" });
    clearTimeout(s.app.spaceTimeout);
  }
});


test("手机到点自动切换深浅色，不会被记成用户选的外观", () => {
  const s = setup();
  s.app.p.light = false;
  s.events["forum-theme-change"]({ detail: "light" });
  assert.equal(s.app.p.light, false, "没选过外观时保持广场默认的深色");
  s.local["forum-appearance"] = "light";
  s.events["forum-theme-change"]({ detail: "light" });
  assert.equal(s.app.p.light, true, "用户选了浅色就跟着变");
});
