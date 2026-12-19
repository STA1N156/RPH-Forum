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
    fetch: (path, options) => new Promise(resolve => {
      const url = new URL(path, "https://test.invalid");
      calls.push({
        url, options,
        finish(count, items = [], ok = true) {
          resolve({ ok, headers: { get: key => key === "X-Total-Count" && count != null ? String(count) : null }, json: async () => items });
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
    extract("const fetchCards =", "const applyTemplateMetrics ="),
    extract("const deleteTemplate =", "const cardSubmissionRequest ="),
    "({fetchCards, fetchUiTemplates, deleteTemplate, loading, reviewListError, retryReviewList})",
  ].join("\n"), ctx);
  const call = (kind, limit = 12) => calls.findLast(item =>
    item.url.pathname === "/api/" + kind && item.url.searchParams.get("limit") === String(limit));
  return { ...api, browser, viewer, watchers, calls, call, studio: shell.studio };
}

test("冷启动审核队列只读一页卡面和一条模板计数，未拿齐两个总数前不能报空", async () => {
  const q = queue();
  const load = q.fetchCards({ page: 1 });
  await q.fetchCards({ page: 1 });
  assert.equal(q.calls.length, 2);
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

test("管理员切到模板队列，迟到的旧卡片和模板计数不能覆盖当前页", async () => {
  const q = queue(true);
  const first = q.fetchCards({ page: 1 });
  q.browser.contentSection.value = "uitemplates";
  const second = q.fetchUiTemplates({ page: 1 });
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
