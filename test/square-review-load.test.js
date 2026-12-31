const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const read = file => readFileSync(join(__dirname, "../public", file), "utf8");
const core = read("studio-core.js");
const extract = (start, end) => core.slice(core.indexOf(start), core.indexOf(end, core.indexOf(start)));
const tick = () => new Promise(resolve => setImmediate(resolve));

// 运行工作台实际请求代码，逐个完成网络响应。故意让已取消的旧请求也能迟到。
function queue(admin = false, Vue = { reactive: x => x }) {
  const calls = [], watchers = [];
  const viewer = {
    isAdmin: admin, currentUser: admin ? null : { id: 31 }, canModerate: true, isReviewQueue: true,
    userAuthHeaders: () => ({ viewer: "moderator" }),
    $watch(source, handler) { watchers.push({ source, handler }); },
  };
  const ref = value => ({ value });
  const browser = {
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    Vue, document: { addEventListener() {} },
    location: { origin: "https://test.invalid", search: "?open=reviews" },
    fetch: (path, options) => new Promise((resolve, reject) => {
      const url = new URL(path, "https://test.invalid");
      calls.push({
        url, options, reject,
        finish(count, items = [], ok = true, status = ok ? 200 : 500) {
          resolve({ ok, status, headers: { get: key => key === "X-Total-Count" && count != null ? String(count) : null }, json: async () => items });
        },
      });
    }),
    API_BASE: "", userToken: ref(admin ? "" : "demo"), isAdmin: ref(admin), userAuthHeaders: viewer.userAuthHeaders,
    adminAuthHeaders: () => ({}), currentTab: ref("mine"), isReviewQueue: ref(true), viewingOwnCards: ref(false),
    contentSection: ref("all"), searchQuery: ref(""), selectedTag: ref(""), cardSort: ref("latest"), cardApiSort: ref("latest"),
    isDiscoveryList: ref(false), cupOpen: ref(false), catalogPageSize: ref(12), currentPage: ref(1), pendingCardPage: ref(null),
    cards: ref([]), uiTemplates: ref([]), editionRanked: ref([]), cardCatalogTotal: ref(0), uiTemplatesTotal: ref(0),
    selectedTemplate: ref(null), confirm: () => true, showToast() {},
    closeTemplateDetail() { browser.selectedTemplate.value = null; },
    cardPageLoading: ref(false), ref, computed: f => ({ get value() { return f(); } }),
    prepareCard: card => card, motionKeyForPage: n => n, revealCatalogTab() {}, console: { error() {} },
    fetchCardSectionCounts: () => assert.fail("审核页不能取普通分区计数"),
    fetchCardTags: () => assert.fail("审核页不能预热标签"),
  };
  browser.window = browser;
  const ctx = vm.createContext(browser);
  const shell = vm.runInContext(read("studio-shell.js") + "\nStudioShell", ctx);
  shell.bind(viewer);
  const api = vm.runInContext([
    extract("const loading = ref(true)", "const currentTab = ref("),
    extract("let cardsRequestId =", "const viewportPageSize ="),
    extract("const getCatalogScope =", "const fetchCardDetail ="),
    extract("const readCatalogPage =", "const applyTemplateMetrics ="),
    extract("const deleteTemplate =", "const cardSubmissionRequest ="),
    "({fetchCards, fetchUiTemplates, readCatalogPage, deleteTemplate, loading, reviewListError, reviewFailedPage, reviewListRetried, retryReviewList, setReviewVisibility})",
  ].join("\n"), ctx);
  viewer.setReviewVisibility = api.setReviewVisibility;
  const call = (kind, limit = 12) => calls.findLast(item =>
    item.url.pathname === "/api/" + kind && item.url.searchParams.get("limit") === String(limit));
  return { ...api, browser, viewer, watchers, calls, call, studio: shell.studio };
}

// 按请求实际注册的定时器推进，覆盖等待响应头和等待正文两种超时。
function requestClock(q) {
  let time = 100000, seq = 0;
  const jobs = new Map();
  q.browser.Date = class extends Date { static now() { return time; } };
  q.browser.setTimeout = (fn, ms) => {
    jobs.set(++seq, { at: time + ms, fn });
    return seq;
  };
  q.browser.clearTimeout = id => jobs.delete(id);
  return async ms => {
    const end = time + ms;
    await tick();
    while (jobs.size) {
      const [id, job] = [...jobs].sort((a, b) => a[1].at - b[1].at)[0];
      if (job.at > end) break;
      time = job.at;
      jobs.delete(id);
      job.fn();
      await tick();
    }
    time = end;
  };
}

function hangUntilAbort(call, body = false) {
  const onAbort = reject => call.options.signal.addEventListener("abort", () => {
    reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
  }, { once: true });
  if (body) call.finish(35, new Promise((_, reject) => onAbort(reject)));
  else onAbort(call.reject);
}

test("冷启动审核队列只读一页卡面和一条模板计数，未拿齐两个总数前不能报空", async () => {
  const q = queue();
  const load = q.fetchCards({ page: 1 });
  await q.fetchCards({ page: 1 });
  assert.equal(q.calls.length, 2);
  assert.equal(q.calls[0], q.call("cards"));
  assert.equal(q.calls[0].options.priority, "high");
  assert.equal(q.calls[0].url.searchParams.has("count_only"), false);
  assert.equal(q.calls[1].options.priority, "low");
  assert.equal(q.calls[1].url.searchParams.get("count_only"), "1");
  for (const { url, options } of q.calls) {
    assert.equal(url.searchParams.get("mine"), "1");
    assert.equal(url.searchParams.has("owned"), false);
    assert.equal(options.headers.viewer, "moderator");
  }
  assert.equal(q.call("cards").url.searchParams.get("view"), "list");
  assert.equal(q.studio.reviewTotal, null);
  q.call("ui-templates", 1).finish(0);
  await tick();
  assert.equal(q.loading.value, true);
  assert.equal(q.studio.reviewTotal, null);
  const revision = { id: "one", pending_revision: { status: "pending" }, card_version: "2" };
  q.call("cards").finish(8, [revision]);
  await load;
  assert.equal(q.loading.value, false);
  assert.equal(q.studio.reviewTotal, 8);
  assert.equal(q.browser.cards.value[0].card_version, "2");
  const refreshed = q.fetchCards({ page: 1, force: true });
  assert.equal(q.calls.length, 3);
  q.call("cards").finish(0);
  await refreshed;
  assert.equal(q.studio.reviewTotal, 0);
});

test("第 3 页等待响应头和正文各超时一次，总计不超过 20 秒，手动重试仍在第 3 页", async () => {
  const q = queue();
  const advance = requestClock(q);
  const page = q.fetchCards({ page: 3 });
  const first = q.call("cards");
  hangUntilAbort(first);
  q.call("ui-templates", 1).finish(1);
  await advance(11999);
  assert.equal(q.reviewListRetried.value, false);
  await advance(1);
  assert.ok(first.options.signal.aborted);
  assert.equal(q.reviewListRetried.value, true);
  assert.equal(q.loading.value, true);
  assert.equal(q.reviewListError.value, "");
  await q.fetchCards({ page: 3 });
  await advance(400);
  const second = q.call("cards");
  assert.notEqual(first, second);
  assert.equal(first.url.href, second.url.href);
  assert.equal(second.url.searchParams.get("offset"), "24");
  hangUntilAbort(second, true);
  await advance(7000);
  await page;
  assert.ok(second.options.signal.aborted);
  assert.equal(q.reviewListError.value, "角色卡队列加载超时");
  assert.equal(q.reviewFailedPage.value, 3);
  assert.equal(q.loading.value, false);
  await advance(30000);
  assert.equal(q.calls.length, 3);
  const reload = q.retryReviewList();
  await q.retryReviewList();
  assert.equal(q.reviewListRetried.value, false);
  assert.equal(q.call("cards").url.href, first.url.href);
  assert.equal(q.calls.length, 5); // 超过 30 秒，顺带刷新了另一队列的数量。
  q.call("ui-templates", 1).finish(1);
  q.call("cards").finish(35, [{ id: "third" }]);
  await reload;
  assert.equal(q.browser.currentPage.value, 3);
  assert.equal(q.reviewListError.value, "");
  assert.equal(q.studio.reviewTotal, 36);
  const html = read("studio.html");
  assert.match(html, /loading && reviewListRetried[^<]*正在自动重试/);
  assert.match(html, /重新加载第 {{ reviewFailedPage }} 页/);
});

test("角色卡和模板只在临时网关错误重试一次，成功后使用原筛选，其他错误和删除请求绝不重发", async () => {
  for (const status of [502, 503, 504]) {
    const q = queue();
    const advance = requestClock(q);
    const template = status === 503;
    if (template) q.browser.contentSection.value = "uitemplates";
    q.browser.searchQuery.value = "远山";
    const kind = template ? "ui-templates" : "cards";
    const load = (template ? q.fetchUiTemplates : q.fetchCards)({ page: 2 });
    q.call("cards", 1).finish(21);
    q.call("ui-templates", 1).finish(15);
    const first = q.call(kind);
    first.finish(null, [], false, status);
    await advance(400);
    const retry = q.call(kind);
    assert.notEqual(first, retry);
    assert.equal(first.url.href, retry.url.href);
    assert.equal(retry.url.searchParams.get("q"), "远山");
    assert.equal(retry.url.searchParams.get("offset"), "12");
    if (status === 504) retry.finish(null, [], false, 503);
    else retry.finish(14, [{ id: "next" }]);
    await load;
    await advance(20000);
    assert.equal(q.calls.length, 4);
    if (status === 504) assert.equal(q.reviewListError.value, "角色卡队列加载失败");
    else {
      assert.equal(q.reviewListError.value, "");
      assert.equal(q.browser.currentPage.value, 2);
      assert.equal(q.studio.reviewTotal, 36);
    }
  }
  for (const status of [401, 403, 404, 429, 500, 200]) {
    const q = queue(), advance = requestClock(q);
    const load = q.fetchCards({ page: 1 });
    q.call("ui-templates", 1).finish(0);
    q.call("cards").finish(null, [], status === 200, status);
    await advance(20000);
    await load;
    assert.equal(q.reviewListRetried.value, false);
    assert.equal(q.calls.length, 2);
    assert.equal(q.reviewListError.value, "角色卡队列加载失败");
  }
  const q = queue(), advance = requestClock(q);
  const deletion = q.deleteTemplate({ id: "stay" });
  q.calls[0].finish(null, {}, false, 503);
  await advance(20000);
  await deletion;
  assert.equal(q.calls.length, 1);
  assert.equal(q.calls[0].options.method, "DELETE");
});

test("退避时切换作品类型、切走审核栏目或退出身份，旧列表不再重试", async () => {
  for (const mode of ["template", "archives", "logout"]) {
    const q = queue(), advance = requestClock(q);
    const load = q.fetchCards({ page: 2 });
    q.call("cards").finish(null, [], false, 503);
    await advance(100);
    assert.ok(q.reviewListRetried.value);
    const visibility = q.watchers.find(w => String(w.source).includes("[vm.isReviewQueue, studio.modTab]"));
    if (mode === "template") {
      q.browser.contentSection.value = "uitemplates";
      const templates = q.fetchUiTemplates({ page: 1 });
      q.call("cards", 1).finish(15);
      q.call("ui-templates").finish(1, [{ id: "shown" }]);
      await templates;
    } else if (mode === "archives") {
      q.studio.modTab = "archives";
      visibility.handler([true, "archives"], [true, "queue"]);
    } else {
      q.viewer.canModerate = q.viewer.isReviewQueue = q.browser.isReviewQueue.value = false;
      const auth = q.watchers.find(w => String(w.source).includes("[vm.canModerate, vm.isAdmin, vm.currentUser?.id]"));
      auth.handler();
    }
    await advance(21000);
    await load;
    assert.equal(q.calls.filter(c => c.url.pathname === "/api/cards" && c.url.searchParams.get("limit") === "12").length, 1);
    assert.equal(q.reviewListError.value, "");
    assert.equal(q.loading.value, false);
    assert.equal(q.call("ui-templates", 1).options.signal.aborted, true);
    if (mode === "archives") {
      q.studio.modTab = "queue";
      visibility.handler([true, "queue"], [true, "archives"]);
      assert.equal(q.call("cards").url.searchParams.get("offset"), "12");
      q.call("cards").finish(15, [{ id: "returned" }]);
      q.call("ui-templates", 1).finish(0);
      await tick();
      assert.equal(q.browser.currentPage.value, 2);
      assert.equal(q.studio.reviewTotal, 15);
    }
  }
});

test("第二次请求已发出时改筛选，旧响应不覆盖新队列，普通列表仍按原有时限只读一次", async () => {
  const q = queue(), advance = requestClock(q);
  const old = q.fetchCards({ page: 3 });
  q.call("ui-templates", 1).finish(0);
  q.call("cards").finish(null, [], false, 502);
  await advance(400);
  const retry = q.call("cards");
  assert.equal(q.calls.length, 3);
  q.browser.searchQuery.value = "新筛选";
  const filtered = q.fetchCards({ page: 1 });
  assert.equal(retry.options.signal.aborted, true);
  q.call("cards", 1).finish(30);
  q.call("cards").finish(1, [{ id: "current" }]);
  await filtered;
  retry.finish(30, [{ id: "stale" }]);
  await old;
  assert.equal(q.browser.cards.value[0].id, "current");
  assert.equal(q.browser.currentPage.value, 1);
  assert.equal(q.reviewListRetried.value, false);
  assert.equal(q.reviewListError.value, "");
  const calls = q.calls.length;
  q.browser.isReviewQueue.value = false;
  const ordinary = q.readCatalogPage("/api/cards", {}, new AbortController(), false);
  const publicCall = q.calls.at(-1);
  hangUntilAbort(publicCall);
  const expired = assert.rejects(ordinary, { name: "TimeoutError" });
  await advance(14999);
  assert.equal(publicCall.options.signal.aborted, false);
  await advance(1);
  await expired;
  assert.equal(q.calls.length, calls + 1);
  assert.equal(publicCall.options.priority, undefined);
});

test("管理员切到模板队列，迟到的旧卡片和模板计数不能覆盖当前页", async () => {
  const q = queue(true);
  const first = q.fetchCards({ page: 1 });
  q.browser.contentSection.value = "uitemplates";
  const second = q.fetchUiTemplates({ page: 1 });
  assert.equal(q.calls[2], q.call("ui-templates"));
  assert.equal(q.call("cards", 1).url.searchParams.get("count_only"), "1");
  assert.ok(q.call("cards").options.signal.aborted);
  assert.ok(q.call("ui-templates", 1).options.signal.aborted);
  for (const call of q.calls) assert.equal(Object.keys(call.options.headers).length, 0);
  q.call("cards", 1).finish(6);
  q.call("ui-templates").finish(4, [{ id: "live" }]);
  await second;
  q.call("cards").finish(0);
  q.call("ui-templates", 1).finish(91);
  await first;
  assert.equal(q.studio.reviewTotal, 10);
  assert.equal(q.browser.uiTemplates.value[0].id, "live");
  assert.equal(q.browser.cards.value.length, 0);
});

test("模板删除在切回角色卡后完成，只更新待审计数，不中断角色卡加载或误关其他详情", async () => {
  const q = queue();
  const target = { id: "old", review_status: "pending" };
  q.browser.contentSection.value = "uitemplates";
  q.browser.selectedTemplate.value = target;
  q.browser.confirm = () => false;
  await q.deleteTemplate(target);
  assert.equal(q.calls.length, 0);
  assert.equal(q.browser.selectedTemplate.value, target);
  assert.match(read("studio.html"), /@click="deleteTemplate\(selectedTemplate\)"/);

  q.browser.confirm = () => true;
  const deleting = q.deleteTemplate(target);
  const removal = q.calls[0];
  assert.equal(removal.options.method, "DELETE");
  q.browser.selectedTemplate.value = { id: "other" };
  q.browser.contentSection.value = "all";
  const loading = q.fetchCards({ page: 1 });
  const oldCount = q.call("ui-templates", 1);
  removal.finish(null, {});
  await deleting;
  await q.fetchUiTemplates(); // 其他迟到的模板操作也不能取消当前加载。
  assert.equal(q.browser.selectedTemplate.value.id, "other");
  assert.equal(q.call("cards").options.signal.aborted, false);
  assert.equal(q.call("ui-templates"), undefined);
  assert.equal(q.call("cards", 1), undefined);
  assert.equal(oldCount.options.signal.aborted, true);
  q.call("ui-templates", 1).finish(2);
  oldCount.finish(3);
  q.call("cards").finish(6, [{ id: "card" }]);
  await loading;
  assert.equal(q.browser.cards.value[0].id, "card");
  assert.equal(q.studio.reviewTotal, 8);
});

test("搜索和筛选用独立总数，缺失计数单独重试，列表失败提供重新加载", async () => {
  const q = queue();
  q.browser.searchQuery.value = "未匹配的作品";
  const first = q.fetchCards({ page: 1 });
  q.call("cards").finish(0);
  q.call("cards", 1).finish(7);
  q.call("ui-templates", 1).finish(null);
  await first;
  assert.equal(q.studio.reviewTotal, null);
  assert.equal(q.studio.reviewCountFailed.templates, true);
  q.studio.retryReviewCounts();
  assert.equal(q.calls.length, 4);
  q.call("ui-templates", 1).finish(3);
  await tick();
  assert.equal(q.studio.reviewTotal, 10);
  assert.equal(q.browser.cardCatalogTotal.value, 0);
  q.browser.searchQuery.value = "";
  const broken = q.fetchCards({ page: 1 });
  q.call("cards").finish(null, [], false);
  await broken;
  assert.match(q.reviewListError.value, /失败/);
  assert.equal(q.studio.reviewTotal, null);
  const next = q.retryReviewList();
  q.call("cards").finish(5, [{ id: "live" }]);
  await next;
  assert.equal(q.reviewListError.value, "");
  assert.equal(q.studio.reviewTotal, 8);
  const html = read("studio.html");
  assert.ok(html.includes("studio.reviewTotal === null"));
  assert.match(html, /v-else-if="isReviewQueue && reviewListError"[\s\S]*?@click="retryReviewList"/);
});

test("同账号刷新余额不取消审核队列，换号仍立即取消", async () => {
  const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
  const q = queue(false, Vue);
  const auth = q.watchers.find(w => String(w.source).includes("[vm.canModerate, vm.isAdmin, vm.currentUser?.id]"));
  const account = Vue.ref(q.viewer.currentUser);
  Object.defineProperty(q.viewer, "currentUser", { get: () => account.value });
  const stop = Vue.watch(auth.source, auth.handler, { flush: "sync" });
  try {
    const first = q.fetchCards({ page: 1 });
    const cards = q.call("cards");
    const templates = q.call("ui-templates", 1);
    account.value = { ...account.value, download_credits: 43 };
    assert.equal(cards.options.signal.aborted, false);
    assert.equal(templates.options.signal.aborted, false);
    templates.finish(0);
    cards.finish(17, [{ id: "kept" }]);
    await first;
    assert.equal(q.browser.cards.value[0].id, "kept");
    assert.equal(q.studio.reviewCounts.cards, 17);
    const second = q.fetchCards({ page: 2 });
    const next = q.call("cards");
    account.value = { id: 102 };
    assert.equal(next.options.signal.aborted, true);
    next.finish(17, [{ id: "stale" }]);
    await second;
    assert.equal(q.studio.reviewCounts.cards, null);
  } finally {
    stop();
  }
});

test("未完成计数时退出审核身份，迟到的结果不得重新显示审核数量", async () => {
  const q = queue();
  const first = q.fetchCards({ page: 1 });
  const auth = q.watchers.find(w => String(w.source).includes("[vm.canModerate, vm.isAdmin, vm.currentUser?.id]"));
  q.viewer.canModerate = q.viewer.isReviewQueue = q.browser.isReviewQueue.value = false;
  auth.handler();
  assert.equal(q.call("ui-templates", 1).options.signal.aborted, true);
  q.call("ui-templates", 1).finish(4);
  q.call("cards").finish(2, [{ id: "previous" }]);
  await first;
  assert.equal(q.studio.reviewCounts.cards, null);
  assert.equal(q.studio.reviewCounts.templates, null);
  assert.equal(q.browser.cards.value.length, 0);
});

test("从模板队列查看补档保留原分区，切走和换身份作废旧记录，后台完成操作不重取", async () => {
  const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
  const q = queue(false, Vue);
  const { ref, computed, watch, nextTick } = Vue;
  Object.assign(q.browser, {
    ref, computed, watch, nextTick, onUnmounted() {},
    currentUser: ref(q.viewer.currentUser), canModerate: ref(true), isReviewQueue: ref(true),
    showUserMenu: ref(false), moderationAuthHeaders: q.viewer.userAuthHeaders,
    openMine: () => assert.fail("审核内切换不能重置列表"),
  });
  const api = vm.runInContext(
    extract("const rejectionHistory = ref(null)", "const certificationEndpoint =") +
    "\n({openReviewInbox, quotaInbox, inboxLoading, inboxError, loadQuotaInbox, reviewQuotaRequest})", q.browser);
  Object.assign(q.viewer, { openReviewInbox: api.openReviewInbox, contentSection: "uitemplates" });
  await q.studio.modShow("archives");
  await q.studio.modShow("archives");
  assert.equal(q.viewer.contentSection, "uitemplates");
  assert.equal(q.calls.length, 1);
  assert.equal(api.inboxLoading.value, true);
  q.studio.modShow("queue");
  await nextTick();
  assert.equal(q.calls[0].options.signal.aborted, true);
  await q.studio.modShow("archives");
  q.calls[0].finish(null, [{ id: 1 }]);
  q.calls[1].finish(null, [{ id: 2, user_id: 31 }, { id: 3, user_id: 10, requested: 1 }]);
  await tick();
  const [mine, other] = api.quotaInbox.value;
  assert.equal(mine.id, 2);
  await api.reviewQuotaRequest(mine, "approved");
  assert.equal(q.calls.length, 2);
  const put = api.reviewQuotaRequest(other, "approved");
  assert.equal(q.calls[2].options.method, "PUT");
  await q.studio.modShow("card-holds");
  q.calls[2].finish(null, {});
  await put;
  assert.equal(q.calls.length, 3);
  assert.equal(api.quotaInbox.value.length, 0);
  await q.studio.modShow("archives");
  q.browser.currentUser.value = { id: 41 };
  await nextTick();
  assert.equal(q.calls[3].options.signal.aborted, true);
  q.calls[4].finish(null, { error: "失败" }, false);
  q.calls[3].finish(null, [{ id: 4 }]);
  await tick();
  assert.equal(api.inboxError.value, "失败");
  assert.equal(api.quotaInbox.value.length, 0);
  q.browser.canModerate.value = false;
  await nextTick();
  await api.loadQuotaInbox();
  await api.reviewQuotaRequest(other, "approved");
  assert.equal(q.calls.length, 5);
});

test("下架复核和预览超时只在当前栏目挂载，各加载一次，卸载后忽略迟到结果", async () => {
  const q = queue();
  let mount, unmount;
  Object.assign(q.browser, {
    onMounted(fn) { mount = fn; }, onUnmounted(fn) { unmount = fn; }, holdLabel() {},
  });
  const panels = vm.runInContext(extract("const CardHolds =", "const RejectionHistory =") +
    "\n[CardHolds, PreviewTimeouts]", q.browser);
  for (const [i, tab] of ["card-holds", "preview-timeouts"].entries()) {
    assert.ok(read("studio.html").includes(`<${tab} v-if="isReviewQueue && studio.modTab === '${tab}'"`));
    const panel = panels[i].setup({ authHeaders: q.viewer.userAuthHeaders });
    const load = mount();
    assert.equal(q.calls.length, i + 1);
    assert.equal(q.calls[i].url.pathname, "/api/moderation/" + tab);
    unmount();
    assert.equal(q.calls[i].options.signal.aborted, true);
    q.calls[i].finish(null, { total: 2, rows: [{}] });
    await load;
    assert.equal(panel.report.value, null);
  }
});

test("点进下架管理先停在改好等复核的那几张，没有才看全部；标签上的数跟着变，不算进待审", async () => {
  const counts = revised => ({ total: 347, needs_changes: 21, revised, rejected: 219, zone: 106 });
  const open = async (known, revised) => {
    const q = queue();
    let mount;
    Object.assign(q.browser, { onMounted(fn) { mount = fn; }, onUnmounted() {}, holdLabel() {} });
    q.studio.reviewCounts = { cards: 5, templates: 0, free: 0, revised: known };
    const panel = vm.runInContext(extract("const CardHolds =", "const RejectionHistory =") + "\nCardHolds", q.browser).setup({ authHeaders: q.viewer.userAuthHeaders });
    mount();
    const asked = [];
    for (let i = 0; i < q.calls.length; i++) {
      const state = q.calls[i].url.searchParams.get("state") || "";
      asked.push(state);
      q.calls[i].finish(null, { total: 1, limit: 20, rows: [{ id: "x" }], counts: counts(revised) });
      await tick();
    }
    return { asked, shown: panel.state.value, badge: q.studio.reviewCounts.revised, total: q.studio.reviewTotal };
  };
  assert.deepEqual(await open(3, 3), { asked: ["revised"], shown: "revised", badge: 3, total: 5 });
  assert.deepEqual(await open(0, 0), { asked: [""], shown: "", badge: 0, total: 5 });
  assert.deepEqual(await open(null, 0), { asked: ["revised", ""], shown: "", badge: 0, total: 5 }, "从提醒直接点进来，还不知道有没有");
  const html = read("studio.html");
  assert.match(html, /key === 'card-holds' && studio\.reviewCounts\.revised" class="st-count"/);
});

test("切回工作台只自动刷新一轮，隐藏时不请求，通知在加载时不重发", () => {
  let time = 0, settings = 0, notices = 0;
  const ctx = { Date: { now: () => time }, document: { hidden: false }, notificationsLoading: { value: false },
    loadPublicSettings() { settings++; }, loadNotifications() { notices++; } };
  const focus = vm.runInNewContext(extract("let lastAutoRefresh =", "// Comments Logic") + "handleWindowFocus", ctx);
  focus();
  time += 6000;
  ctx.document.hidden = true;
  focus();
  assert.deepEqual([settings, notices], [0, 0]);
  ctx.document.hidden = false;
  focus();
  focus();
  assert.deepEqual([settings, notices], [1, 1]);
  time += 6000;
  ctx.notificationsLoading.value = true;
  focus();
  assert.deepEqual([settings, notices], [2, 1]);
});

test("审核启动等待两个身份检查，公共设置慢不阻塞列表，退回历史按需挂载", async () => {
  const events = [];
  const pending = [];
  const wait = () => new Promise(resolve => pending.push(resolve));
  const ctx = {
    checkAdminToken: wait, checkUserToken: wait, loadPublicSettings: wait, firstSession: {}, restoringUser: {},
    StudioShell: { studio: { intent: "reviews" }, start() { events.push("queue"); } },
    applyLocationRoute() { events.push("route"); },
  };
  vm.runInNewContext(extract("const settings = loadPublicSettings();", "window.addEventListener('popstate', applyLocationRoute)"), ctx);
  pending[1]();
  await tick();
  assert.deepEqual(events, []);
  pending[2]();
  await tick();
  assert.deepEqual(events, ["route", "queue"]);
  pending[0]();
  await tick();
  assert.deepEqual(events, ["route", "queue"]);
  assert.match(read("studio.html"), /<rejection-history v-if="[^"]*studio\.modTab === 'rejections'"/);
});

test("创作中心的数字：换账号先清空，旧账号迟到的结果不写进来，取不到时显示横杠", async () => {
  const q = queue();
  q.viewer.canModerate = q.viewer.isReviewQueue = false;
  const watcher = q.watchers.find(({ source }) => String(source).includes("showUploadModal"));
  let before;
  const change = async () => { const next = watcher.source(); watcher.handler(next, before); before = next; await tick(); };
  const shown = () => q.studio.statList.map(([label, value, note]) => label + value + note).join(" ");
  const stats = () => q.calls.filter(({ url }) => url.pathname === "/api/user/creator-stats");

  // 从审核入口进来时停在别的栏目，不取。
  q.studio.page = "reviews";
  q.studio.ready = true;
  await change();
  assert.equal(stats().length, 0);
  assert.equal(shown(), "关注者— 总热度— 角色卡—");

  q.studio.page = "overview";
  await change();
  assert.equal(stats()[0].options.headers.viewer, "moderator");
  q.viewer.currentUser = { id: 32 };
  await change();
  stats()[1].finish(null, { followers: 5, heat: 12345, cards: 12, public_cards: 10 });
  await tick();
  stats()[0].finish(null, { followers: 999, heat: 999, cards: 999, public_cards: 999 });
  await tick();
  assert.equal(shown(), "关注者5 总热度12,345 角色卡12公开 10");

  // 同一账号回到创作中心：新数字到之前保留旧的，失败也不清掉。
  await change();
  stats()[2].finish(null, {}, false);
  await tick();
  assert.equal(shown(), "关注者5 总热度12,345 角色卡12公开 10");

  // 开着投稿弹窗时不取，关掉后更新；全部公开就不再标注。
  q.viewer.showUploadModal = true;
  await change();
  assert.equal(stats().length, 3);
  q.viewer.showUploadModal = false;
  await change();
  stats()[3].finish(null, { followers: 0, heat: 1234567, cards: 13, public_cards: 13 });
  await tick();
  assert.equal(shown(), "关注者0 总热度123.5万 角色卡13");

  q.viewer.currentUser = null;
  await change();
  assert.equal(shown(), "关注者— 总热度— 角色卡—");
  assert.equal(stats().length, 4);
});
