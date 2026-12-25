const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
// 用正式页同一份 Vue 执行 watcher，覆盖同一帧内关投稿、开登录和切换页面的顺序。
const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
const core = read("studio-core.js");
const part = (start, end) => {
  const a = core.indexOf("const " + start + " ="), b = core.indexOf("const " + end + " =", a);
  assert.ok(a >= 0 && b > a);
  return core.slice(a, b);
};
const settle = async () => { await Vue.nextTick(); await Vue.nextTick(); };
function dialog() {
  const listeners = {};
  return Vue.markRaw({
    open: false,
    addEventListener(name, fn) { listeners[name] = fn; },
    showModal() { this.open = true; },
    close() { this.open = false; listeners.close?.(); },
  });
}
async function workspace(open, { square = true, logged = true, back = "/?v=5#home",
  frameAction, tagPosition, moderator = false, mustBind = false, save = true } = {}) {
  const target = "/studio.html?" + new URLSearchParams({ open, back });
  const visits = [], events = {}, storage = new Map(), signals = [], errors = [];
  if (square) storage.set("plaza-studio-entry", JSON.stringify({ from: back, target, at: Date.now() }));
  const location = new URL(target, "https://test.invalid");
  location.assign = url => visits.push(url);
  location.replace = url => visits.push("replace:" + url);
  const history = {
    state: null, length: 3,
    back() { visits.push("back"); },
    replaceState(next, _, url) {
      this.state = next;
      if (url) location.href = new URL(url, location).href;
    },
  };
  const ctx = {
    Vue, URL, URLSearchParams, history, location, scrollTo() {},
    document: { documentElement: { dataset: {} }, addEventListener() {}, querySelector() { return null; } },
    CustomEvent: class { constructor(type, { detail }) { Object.assign(this, { type, detail }); } },
    frameElement: frameAction && {
      dataset: { spaceAction: frameAction, tagPosition: JSON.stringify(tagPosition) },
      dispatchEvent(event) { assert.equal(event.type, "space-action"); signals.push(event.detail); },
    },
    addEventListener(key, fn) { events[key] = fn; },
    sessionStorage: {
      getItem: key => storage.get(key), removeItem: key => storage.delete(key),
      setItem: (key, text) => storage.set(key, text),
    },
  };
  ctx.window = ctx;
  const shell = vm.runInNewContext(read("studio-shell.js") + "\nStudioShell", ctx);
  const app = Vue.reactive({
    $watch: Vue.watch, isLoggedIn: logged, isAdmin: false, canModerate: moderator,
    currentUser: logged ? { id: 50, username: "初始昵称" } : null,
    currentTab: "all", contentSection: "all", uploadSection: "all",
    showUserAuthModal: false, showEmailBindModal: mustBind, showUploadModal: false,
    showUserSettingsModal: false, showNewApiModal: false, showTagLibrary: false,
    showNotifications: false, blockDialog: dialog(),
    openUserSettingsModal() { this.showUserSettingsModal = true; },
    openEmailChange() { this.showEmailBindModal = true; },
    openNewApiModal() { this.showNewApiModal = true; },
    openBlockSettings(tab = "tags") { this.blockSection = tab; this.blockDialog.showModal(); },
    toggleNotifications() { this.showNotifications = !this.showNotifications; },
    handleLogoClick() { this.showTagLibrary = true; },
    tagPosition(tag) { return { tag, top: 72, count: 200 }; },
    restoreTagLibrary(position) { this.showTagLibrary = true; this.restored = position; },
    openMine() { this.currentTab = "mine"; this.contentSection = "all"; },
    uploadStep: "rules", uploadingCard: null, uploadingTemplate: null, userAuthMode: "login",
  });
  Vue.watch(() => app.showTagLibrary, show => { if (!show) shell.clearTagPosition(); }, { flush: "sync" });
  const { ref } = Vue;
  const place = Vue.reactive({ zone: "", audience: "" });
  Object.assign(app, vm.runInNewContext([
    "let uploadOrigin, resumeCardAfterLogin = false;",
    part("saveUserSettings", "refreshUserCredits"),
    part("closeUpload", "getDownloadFileName"), part("confirmUpload", "toggleFeatured"),
    "({ handleUploadClick, continueUpload, closeUpload, confirmUpload, confirmTemplateUpload, saveUserSettings })",
  ].join("\n"), {
    ...Vue.toRefs(app), StudioShell: shell, document: ctx.document,
    watch: Vue.watch, nextTick: Vue.nextTick, rulesPanel: ref({ ready: true }),
    authorRules: { state: { ready: true } }, cardPauseNotice: ref(""), needsCertification: ref(false),
    uploadPlace: place, UploadZone: { last: () => ({ zone: "", audience: "general" }), remember: (user, at) => { place.kept = user + ":" + at.zone; } },
    uploadDialog: ref(null), quotaFull: ref(false), quotaToken: ref(null), refreshQuota() {},
    isUploading: ref(false), isUploadingTemplate: ref(false), viewingOwnCards: ref(false),
    API_BASE: "", userAuthHeaders: () => ({}), cardSubmissionRequest: () => ({}),
    userSettingsSaving: ref(false), userSettingsForm: { username: "初始昵称", avatarImage: "头像" },
    fetch: async () => ({ ok: save, json: async () => [] }),
    cardSubmissionError: async () => "测试提交失败",
    showToast(message, kind) {
      if (!save && kind === "error") errors.push(message);
      else assert.notEqual(kind, "error", message);
    },
  }));
  shell.bind(app);
  await shell.start();
  await settle();
  return { app, shell, visits, events, location, studio: shell.studio, storage, history, signals, errors, place,
    dataset: ctx.document.documentElement.dataset };
}

test("广场直达操作关闭时只后退一次，设置里的邮箱子层先回设置", async () => {
  for (const [open, key] of Object.entries({
    settings: "showUserSettingsModal", earnings: "showNewApiModal", messages: "showNotifications",
    tags: "showTagLibrary", upload: "showUploadModal", "template-upload": "showUploadModal",
  })) {
    const { app, visits, location } = await workspace(open);
    assert.ok(app[key], open);
    if (open === "settings") {
      app.openEmailChange(); await settle();
      app.showEmailBindModal = false; await settle();
      assert.deepEqual(visits, []);
      assert.ok(app.showUserSettingsModal);
    }
    app[key] = false; await settle();
    assert.deepEqual(visits, ["back"], open);
    assert.equal(location.searchParams.get("open"), "overview");
  }
});

test("只认本标签页的广场来源，单独打开或工作台内打开留在原页面并清理弹窗地址", async () => {
  const { app, studio, visits, location } = await workspace("settings", { square: false });
  app.showUserSettingsModal = false; await settle();
  assert.equal(location.searchParams.get("open"), "overview");
  studio.go("mine"); await settle();
  studio.go("settings"); await settle();
  app.showUserSettingsModal = false; await settle();
  assert.equal(location.searchParams.get("open"), "mine");
  assert.deepEqual(visits, []);
  const local = await workspace("overview");
  local.studio.go("earnings"); await settle();
  local.app.showNewApiModal = false; await settle();
  assert.deepEqual(local.visits, []);
});

test("首页、探索进入登录，取消和成功返回各自来源，不能保存时留在工作台", async () => {
  for (const open of ["login", "register", "forgot", "mine", "earnings"]) {
    const { app, visits } = await workspace(open, { logged: false });
    assert.ok(app.showUserAuthModal);
    app.showUserAuthModal = false; await settle();
    assert.deepEqual(visits, ["back"], open);
  }
  for (const stored of [true, false]) {
    for (const back of ["/?v=5#home", "/?v=5&tag=RPG#explore"]) {
      const { app, studio, visits, location } = await workspace("login", { logged: false, back });
      studio.loginStored = stored;
      Object.assign(app, { showUserAuthModal: false, showEmailBindModal: true, isLoggedIn: true });
      await settle();
      assert.deepEqual(visits, []);
      app.showEmailBindModal = false; await settle();
      assert.deepEqual(visits, stored ? ["back"] : []);
      if (!stored) assert.equal(location.searchParams.get("open"), "overview");
    }
  }
});

test("屏蔽设置可以转登录再继续，只有最终关闭回广场", async () => {
  const { app, visits } = await workspace("blocks", { logged: false });
  app.showUserAuthModal = true;
  app.blockDialog.close(); await settle();
  assert.deepEqual(visits, []);
  app.isLoggedIn = true; app.showUserAuthModal = false; await settle();
  assert.equal(app.blockSection, "mail");
  assert.ok(app.blockDialog.open);
  app.blockDialog.close(); await settle();
  assert.deepEqual(visits, ["back"]);
});

test("标签点进探索保留返回位置，后退恢复标签库，再关闭回广场", async () => {
  const { app, studio, visits, events } = await workspace("tags");
  studio.openTag("RPG"); await settle();
  assert.deepEqual(visits, ["/?v=5&tag=RPG#explore"]);
  events.pageshow({ persisted: true }); await settle();
  assert.equal(app.restored.top, 72);
  app.showTagLibrary = false; await settle();
  assert.deepEqual(visits, ["/?v=5&tag=RPG#explore", "back"]);
});

test("内部投稿和发布模板切换表单类型，不改底下的列表或地址", async () => {
  for (const [base, open, expected] of [["mine", "template-upload", "uitemplates"], ["templates", "upload", "all"]]) {
    const { app, studio, visits, location } = await workspace(base);
    const before = [studio.page, app.currentTab, app.contentSection, location.href];
    studio.go(open); await settle();
    assert.equal(app.uploadSection, expected);
    app.closeUpload(); await settle();
    assert.deepEqual([studio.page, app.currentTab, app.contentSection, location.href], before);
    assert.deepEqual(visits, []);
  }
});

test("工作台模板列表的游客从顶栏登录后继续上传，取消仍在模板列表", async () => {
  const { app, visits, location } = await workspace("templates", { logged: false });
  app.handleUploadClick(); await settle();
  assert.ok(app.showUserAuthModal);
  Object.assign(app, { isLoggedIn: true, showUserAuthModal: false });
  await settle();
  assert.ok(app.showUploadModal);
  assert.equal(app.uploadSection, "uitemplates");
  app.closeUpload(); await settle();
  assert.deepEqual(visits, []);
  assert.equal(location.searchParams.get("open"), "templates");
});

test("点击消息进入详情不触发返回，投稿须知转登录取消后才回原页", async () => {
  const w = await workspace("messages");
  w.shell.followMessage();
  w.app.showNotifications = false; await settle();
  assert.deepEqual(w.visits, []);
  assert.equal(w.location.searchParams.get("open"), "overview");
  const u = await workspace("upload", { logged: false });
  u.app.continueUpload(); await settle();
  assert.deepEqual(u.visits, []);
  u.app.showUserAuthModal = false; await settle();
  assert.deepEqual(u.visits, ["back"]);
});

test("投稿须知转登录与绑定邮箱后继续，投稿成功进入本人作品，刷新不重弹", async () => {
  for (const open of ["upload", "template-upload"]) {
    const { app, visits, location, place } = await workspace(open, { logged: false });
    if (open === "upload") {
      assert.ok(app.showUploadModal);
      assert.equal(app.uploadStep, "zone", "先选分区");
      assert.deepEqual({ ...place }, { zone: "", audience: "general" }, "上次选的先帮着填好");
      Object.assign(place, { zone: "free", audience: "female" });
      app.uploadStep = "rules";
      app.continueUpload(); await settle();
    }
    assert.ok(app.showUserAuthModal);
    Object.assign(app, { isLoggedIn: true, showUserAuthModal: false, showEmailBindModal: true });
    await settle();
    assert.equal(app.showUploadModal, false);
    app.showEmailBindModal = false; await settle();
    assert.ok(app.showUploadModal);
    assert.equal(app.uploadStep, "file");
    if (open === "upload") {
      assert.equal(place.zone, "free", "登录回来不丢刚选的分区");
      app.uploadingCard = { scan: { clean: false } };
      await app.confirmUpload();
      assert.equal(place.kept, "admin:free");
    } else {
      app.uploadingTemplate = { title: "示例" };
      await app.confirmTemplateUpload();
    }
    await settle();
    assert.equal(app.currentTab, "mine");
    assert.equal(location.searchParams.get("open"), open === "upload" ? "mine" : "mytemplates");
    assert.deepEqual(visits, []);
  }
});

test("内嵌模式只认当前操作对应的同源 iframe，普通工作台不受影响", async () => {
  for (const [open, frameAction] of [["settings", "login"], ["mine", "mine"], ["settings", null]]) {
    const w = await workspace(open, { frameAction });
    assert.equal(w.studio.embedded, false);
    assert.equal(w.dataset.spaceForm, undefined);
    assert.equal(w.history.state.studioSource, "/?v=5#home");
    assert.deepEqual(w.signals, []);
  }
});

test("内嵌动作就绪、取消只通知一次，不读取或改写广场历史，也不跳其他工作台页面", async () => {
  for (const [open, field] of Object.entries({
    settings: "showUserSettingsModal", earnings: "showNewApiModal", blocks: "blockDialog",
    login: "showUserAuthModal", register: "showUserAuthModal", upload: "showUploadModal",
    "template-upload": "showUploadModal", tags: "showTagLibrary",
  })) {
    const w = await workspace(open, { frameAction: open, logged: field !== "showUserAuthModal", moderator: true });
    assert.equal(w.studio.embedded, true);
    assert.equal(w.dataset.spaceForm, open);
    assert.deepEqual(w.signals, ["ready"]);
    assert.ok(w.app[field]);
    w.studio.go("mine");
    assert.equal(w.studio.page, "overview");
    if (open === "blocks") w.app.blockDialog.close();
    else w.app[field] = false;
    await settle();
    w.studio.leave();
    assert.deepEqual(w.signals, ["ready", "close"], open);
    assert.equal(w.history.state, null);
    assert.ok(w.storage.has("plaza-studio-entry"));
    assert.equal(w.location.searchParams.get("open"), open);
    assert.deepEqual(w.visits, []);
  }
});

test("嵌入先处理绑定邮箱，登录无法保存时先提示，用户确认才关闭", async () => {
  const w = await workspace("settings", { frameAction: "settings", mustBind: true });
  assert.equal(w.app.showUserSettingsModal, false);
  w.app.showEmailBindModal = false;
  await settle();
  assert.ok(w.app.showUserSettingsModal);
  w.app.openEmailChange(); await settle();
  w.app.showEmailBindModal = false; await settle();
  assert.deepEqual(w.signals, ["ready"]);
  await w.app.saveUserSettings(); await settle();
  assert.deepEqual(w.signals, ["ready", "saved"]);
  for (const stored of [true, false]) {
    const login = await workspace("login", { frameAction: "login", logged: false });
    login.studio.loginStored = stored;
    Object.assign(login.app, { isLoggedIn: true, showUserAuthModal: false, showEmailBindModal: true });
    await settle();
    assert.deepEqual(login.signals, ["ready"]);
    login.app.showEmailBindModal = false; await settle();
    assert.equal(login.studio.storageWarning, !stored);
    if (!stored) {
      assert.deepEqual(login.signals, ["ready"]);
      login.studio.leave();
    }
    assert.deepEqual(login.signals, ["ready", "close"]);
    assert.deepEqual(login.visits, []);
  }
});

test("嵌入投稿登录后接着原操作，服务器成功后发送一次目标，失败继续保留表单", async () => {
  for (const [open, moderator, destination] of [
    ["upload", false, "mine"], ["template-upload", false, "mytemplates"], ["template-upload", true, "templates"],
  ]) {
    for (const save of [false, true]) {
      const w = await workspace(open, { frameAction: open, logged: false, moderator, save });
      if (open === "upload") {
        w.app.continueUpload();
        await settle();
      }
      assert.ok(w.app.showUserAuthModal);
      Object.assign(w.app, { isLoggedIn: true, showUserAuthModal: false, showEmailBindModal: true });
      await settle();
      assert.equal(w.app.showUploadModal, false);
      w.app.showEmailBindModal = false; await settle();
      assert.ok(w.app.showUploadModal);
      assert.deepEqual(w.signals, ["ready"]);
      if (open === "upload") {
        w.app.uploadingCard = {};
        await w.app.confirmUpload();
      } else {
        w.app.uploadingTemplate = { title: "示例" };
        await w.app.confirmTemplateUpload();
      }
      await settle();
      assert.equal(w.app.showUploadModal, !save);
      assert.equal(w.errors.length, save ? 0 : 1);
      assert.deepEqual(w.signals, save ? ["ready", destination] : ["ready"]);
      assert.deepEqual(w.visits, []);
      assert.equal(w.studio.page, "overview");
      assert.equal(w.history.state, null);
    }
  }
});

test("嵌入启动检查登录和安全配置，跳过作品列表、统计、通知、轮询和 RP-Hub 握手", async () => {
  const calls = [], ctx = {
    StudioShell: { studio: { embedded: true, intent: "settings" }, start() { calls.push("start"); } },
    window: { addEventListener() {} }, favoritesDialog: Vue.ref(null), handleWindowResize() {},
    checkAdminToken() { calls.push("admin"); }, checkUserToken() { calls.push("user"); },
    loadPublicSettings() { calls.push("settings"); }, restoringUser: Vue.ref(true), firstSession: {},
    trackVisit() { calls.push("visit"); }, setInterval() { calls.push("poll"); },
    onMounted(mount) { mount(); },
  };
  const mount = core.indexOf("onMounted(() => {\n            if (StudioShell.studio.intent");
  assert.ok(mount > 0);
  vm.runInNewContext(part("applyLocationRoute", "favoritesDialog") +
    core.slice(mount, core.indexOf("onUnmounted(", mount)), ctx);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.restoringUser.value, false);
  assert.deepEqual(calls, ["settings", "admin", "user", "start"]);
});

test("广场内标签库只通知当前标签与位置，浏览历史由外层管理", async () => {
  const tagPosition = { tag: "海", top: 87, count: 200, loaded: 300 };
  const w = await workspace("tags", { frameAction: "tags", tagPosition });
  assert.equal(w.app.restored.top, 87);
  w.studio.openTag("山");
  assert.equal(w.signals[1].tag, "山");
  assert.equal(w.signals[1].position.top, 72);
  assert.equal(w.history.state, null);
  assert.deepEqual(w.visits, []);
});

test("审核员编辑本人的卡按作者身份读退稿和保存，管理员编辑其他卡仍用管理身份", async () => {
  const { ref, computed, watch } = Vue;
  const calls = [];
  const env = {
    ref, computed, watch, isAdmin: ref(true), isLoggedIn: ref(true),
    currentUser: ref({ id: 7, is_moderator: 1 }), userToken: ref("local-user"),
    viewerScope: ref("both"), location: { href: "local" }, showEditModal: ref(false),
    showUploadModal: ref(false), isEditUploading: ref(false), cardPauseNotice: ref(""),
    selectedCard: ref(null), refreshVisibilityLists() {}, API_BASE: "",
    userAuthHeaders: () => ({ scope: "author" }), adminAuthHeaders: () => ({ scope: "admin" }),
    fetchCardDetail: async (id, signal, asAuthor) => {
      calls.push(["read", asAuthor]);
      return { id, uploader_user_id: 7, name: "退回稿", card_version: "revision:2", creator_notes: "更新" };
    },
    cardSubmissionRequest: (card, headers) => ({ headers, body: card.card_version }),
    fetch: async (url, { headers, body }) => {
      calls.push(["save", headers.scope, body]);
      return { ok: true, json: async () => [] };
    },
    showToast(message, kind) { assert.notEqual(kind, "error", message); },
  };
  const api = vm.runInNewContext([
    part("isSelf", "ownerReviewCard"), part("canEditCard", "quotaFull"),
    part("editFileReading", "tagsExpanded"),
    "({ startEditCard, confirmEditCard, editingCard, editingAsAuthor, quotaToken, canEditCard })",
  ].join("\n"), env);
  const own = { id: "coast", uploader_user_id: 7, name: "公开版", card_version: "1", creator_notes: "" };
  const other = { ...own, id: "bay", uploader_user_id: 8 };
  await api.startEditCard(own);
  assert.equal(api.editingCard.value.name, "退回稿");
  assert.equal(api.quotaToken.value, "local-user");
  await api.confirmEditCard();
  await api.startEditCard(other);
  assert.equal(api.quotaToken.value, "");
  await api.confirmEditCard();
  env.isAdmin.value = false;
  assert.equal(api.canEditCard(other), false);
  assert.equal(api.canEditCard(own), true);
  await api.startEditCard(other);
  assert.equal(env.showEditModal.value, false);
  await api.startEditCard(own);
  await api.confirmEditCard();
  assert.deepEqual(calls, [["read", true], ["save", "author", "revision:2"], ["save", "admin", "1"], ["save", "author", "1"]]);
});
