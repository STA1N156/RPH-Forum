const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
const core = read("studio-core.js");
const block = (start, end) => {
  const a = core.indexOf(start), b = core.indexOf(end, a);
  assert.ok(a >= 0 && b > a);
  return core.slice(a, b);
};
const ref = value => ({ value });
const nextTick = cb => Promise.resolve().then(cb);
const back = "/?v=5&tag=RPG&sort=hot#explore";
const target = "/studio.html?" + new URLSearchParams({ open: "tags", back });

async function workspace({ url = target, entry, state = {}, referrer = "", length = 3 } = {}) {
  const visits = [], listeners = {}, storage = new Map();
  if (entry) storage.set("plaza-studio-entry", JSON.stringify(entry));
  const location = new URL(url, "https://test.invalid");
  location.assign = address => visits.push(["assign", address]);
  location.replace = address => visits.push(["replace", address]);
  const history = {
    length, state, back() { visits.push(["back"]); },
    replaceState(value, _, address) {
      this.state = value;
      if (address) location.href = new URL(address, location.href).href;
    },
  };
  const browser = {
    URL, URLSearchParams, location, history, scrollTo() {},
    document: { referrer, addEventListener() {} },
    addEventListener(name, callback) { listeners[name] = callback; },
    sessionStorage: {
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    Vue: { reactive: x => x, nextTick },
  };
  browser.window = browser;
  const shell = vm.runInNewContext(read("studio-shell.js") + "\nStudioShell", browser);
  const app = {
    currentTab: "all", contentSection: "all", $watch() {}, restored: [],
    handleLogoClick() { this.showTagLibrary = true; },
    tagPosition(tag) { return { tag, top: 525, count: 400, loaded: 400, offset: 712 }; },
    restoreTagLibrary(position) { this.showTagLibrary = true; this.restored.push(position); },
  };
  if (location.searchParams.get("open") === "author")
    Object.assign(app, { currentTab: "author", viewingAuthor: { id: 9 } });
  shell.bind(app);
  await shell.start();
  return { app, shell, studio: shell.studio, history, visits, listeners, storage };
}

test("确认来自同一广场筛选视图才后退，工作台换页保留来源，作品子页不继承", async () => {
  const entry = { from: "/index.html?sort=hot&tag=RPG#explore", target, at: Date.now() };
  const desk = await workspace({ entry });
  assert.equal(desk.storage.has("plaza-studio-entry"), false);
  desk.studio.go("overview");
  desk.studio.leave();
  assert.deepEqual(desk.visits.pop(), ["back"]);
  desk.history.state = { rphFrom: "/", studioSource: back };
  desk.studio.leave();
  assert.deepEqual(desk.visits.pop(), ["replace", back]);
  for (const props of [
    {}, { length: 1, entry }, { entry: { ...entry, at: 0 } }, { entry: { ...entry, at: Date.now() + 60000 } },
    { entry: { ...entry, target: "/studio.html" } }, { entry: { ...entry, from: "//outside.invalid/" } },
    { entry: { ...entry, from: back.replace("hot", "newest") } }, { entry: { ...entry, from: back.replace("#explore", "#home") } },
    { referrer: "https://outside.invalid" + back }, { referrer: "https://test.invalid/?v=5" },
  ]) {
    const direct = await workspace(props);
    direct.studio.leave();
    assert.deepEqual(direct.visits, [["replace", back]]);
  }
});

test("标签库到探索只导航一次，后退、前进再后退以及重载都能回到同一标签。手动关闭后清空", async () => {
  const desk = await workspace({ entry: { from: back, target, at: Date.now() } });
  const tag = "现代 & RPG+";
  desk.studio.openTag(tag);
  const address = "/?" + new URLSearchParams({ v: "5", tag }) + "#explore";
  assert.deepEqual(desk.visits, [["assign", address]]);
  const marker = JSON.parse(desk.storage.get("plaza-tag-entry"));
  assert.equal(marker.from, target);
  assert.equal(marker.target, address);
  const state = desk.history.state;
  for (let i = 0; i < 2; i++) {
    desk.app.showTagLibrary = false;
    desk.listeners.pageshow({ persisted: true });
    assert.deepEqual(desk.app.restored[i], desk.app.tagPosition(tag));
  }
  desk.listeners.pageshow({ persisted: true });
  assert.equal(desk.app.restored.length, 2);
  const cold = await workspace({ state });
  assert.deepEqual(cold.app.restored, [desk.app.tagPosition(tag)]);
  cold.shell.clearTagPosition();
  assert.equal(cold.history.state.studioTags, undefined);
  assert.equal(cold.history.state.studioSource, back);
  const fresh = await workspace({ state: cold.history.state });
  assert.equal(fresh.app.showTagLibrary, true);
  assert.deepEqual(fresh.app.restored, []);
});

test("从作者的模板页打开标签库，返回时恢复模板分区并保留作者来源", async () => {
  const from = "/?v=5#author/9";
  const url = "/studio.html?" + new URLSearchParams({ open: "author", back: from, id: "9", section: "templates" });
  const desk = await workspace({ url, entry: { from, target: url, at: Date.now() } });
  desk.studio.openTag("奇幻");
  assert.equal(JSON.parse(desk.storage.get("plaza-tag-entry")).from, url);
  const cold = await workspace({ url, state: desk.history.state });
  assert.equal(cold.app.contentSection, "uitemplates");
  assert.equal(cold.app.restored[0].tag, "奇幻");
  assert.equal(cold.studio.fromAuthorTemplates(), true);
  cold.studio.leave();
  assert.deepEqual(cold.visits, [["back"]]);
});

test("标签逐页补齐再定位，用布局坐标避免进场缩放偏差，载入期间关闭不再跳动", async () => {
  const showTagLibrary = ref(false), tagLibraryVisibleCount = ref(600), databaseTags = ref(Array(600));
  let fetched = 0, focused = 0, closed = 0;
  const pane = { scrollTop: 525, offsetTop: 81, querySelectorAll: () => [button] };
  const button = { dataset: { studioTag: "悬疑" }, offsetTop: 685, offsetParent: pane,
    focus(options) { assert.ok(options.preventScroll); focused++; } };
  const app = vm.runInNewContext(block("const tagLibraryPane =", "// User Auth Functions")
      + block("watch(showTagLibrary, open =>", "// ============== Pagination")
      + "\n({ tagLibraryPane, tagPosition, restoreTagLibrary, handleLogoClick })", {
    ref, nextTick, databaseTags, tagLibraryVisibleCount, showTagLibrary, TAG_LIBRARY_PAGE_SIZE: 200,
    tagLibraryLoading: ref(false), tagLibraryTotal: ref(800),
    async fetchCardTags() { fetched++; databaseTags.value.length += 200; },
    StudioShell: { clearTagPosition() { closed++; } },
    watch(target, cb, options) {
      assert.equal(options.flush, "sync");
      let value = target.value;
      Object.defineProperty(target, "value", { get: () => value, set(v) { value = v; cb(v); } });
    },
  });
  app.tagLibraryPane.value = pane;
  const position = app.tagPosition("悬疑");
  databaseTags.value = [];
  pane.scrollTop = 0;
  await app.restoreTagLibrary(position);
  assert.equal(fetched, 3);
  assert.equal(pane.scrollTop, 525);
  assert.equal(tagLibraryVisibleCount.value, 600);
  button.offsetTop += 32;
  await app.restoreTagLibrary(position);
  assert.equal(pane.scrollTop, 557);
  assert.equal(fetched, 3);
  databaseTags.value = [];
  const pending = app.restoreTagLibrary(position);
  showTagLibrary.value = false;
  app.handleLogoClick();
  await pending;
  assert.equal(closed, 1);
  assert.equal(focused, 2);
  assert.equal(pane.scrollTop, 0);
  assert.equal(tagLibraryVisibleCount.value, 200);
});

test("收藏进入详情再回原页恢复分页、列表滚动和焦点，其他页面及手动重开不继承", async () => {
  const selectedCard = ref(null), showR18Modal = ref(false), location = { href: "/studio.html?open=favorites" };
  const pages = [], favoriteShelf = { page: 1 };
  const item = { dataset: { favoriteId: "a" }, focus() { this.focused = true; } };
  const list = { scrollTop: 0, querySelectorAll: () => [item] };
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; }, querySelector: () => list };
  const app = vm.runInNewContext(block("let favoriteOrigin =", "const refreshFavorite =")
    + "\n({ openFavorites, openFavoriteCard, restoreFavorites })", {
      favoritesDialog: ref(dialog), favoriteShelf, showUserMenu: ref(false), isLoggedIn: ref(true), location,
      selectedCard, selectedTemplate: ref(null), showR18Modal, nextTick,
      openCardFromLink(id) { selectedCard.value = { id }; },
      loadFavorites(page = 1) { pages.push(page); favoriteShelf.page = page; list.scrollTop = 0; },
    });
  app.openFavorites();
  favoriteShelf.page = 3;
  list.scrollTop = 235;
  await app.openFavoriteCard("a");
  assert.equal(dialog.open, false);
  selectedCard.value = null;
  const source = location.href;
  location.href = "/studio.html?open=author&id=44";
  await app.restoreFavorites();
  assert.equal(dialog.open, false);
  location.href = source;
  await app.restoreFavorites();
  assert.equal(dialog.open, true);
  assert.equal(list.scrollTop, 235);
  assert.equal(item.focused, true);
  dialog.close();
  app.openFavorites();
  assert.deepEqual(pages, [1, 3, 1]);
});

test("作者 A 模板详情再看作者 B，退一步回详情，再退回 A 的原分页、筛选、排序和滚动", async () => {
  const viewingAuthor = ref({ id: 3 }), contentSection = ref("uitemplates"), selectedTemplate = ref({ id: "book" });
  const currentTab = ref("author"), searchQuery = ref("星空"), cardSort = ref("hot"), selectedTag = ref("");
  const pages = [], window = { scrollY: 723, scrollTo(options) { this.scrollY = options.top ?? 0; } };
  let path = "/template/book", backs = 0;
  const history = {
    state: { rphFrom: "/author/3" },
    replaceState(state) { this.state = state; },
    back() { backs++; },
  };
  const app = vm.runInNewContext(block("let plazaReturn =", "// Opening adds a history entry")
    + block("const applyLocationRoute =", "// Whatever shows an author")
    + "\n({ openAuthor, leaveAuthor, applyLocationRoute })", {
      window, history, viewingAuthor, currentTab, contentSection, searchQuery, selectedTag, cardSort, selectedTemplate,
      selectedCard: ref(null), currentPage: ref(4), authorBioEditing: ref(false), detailRequest: null,
      StudioShell: { path: () => path }, computed: getter => ({ get value() { return getter(); } }),
      nextTick, requestAnimationFrame: callback => callback(), restoreFavorites() {},
      closeSelectedCard() {}, closeTemplateDetail() { selectedTemplate.value = null; },
      openTemplateDetail(item) { selectedTemplate.value = item; },
      fetchUiTemplates({ page }) { pages.push(page); }, fetchCards() {},
    });
  await app.openAuthor(8);
  const detail = history.state;
  assert.equal(detail.rphFrom, "/author/3");
  assert.equal(detail.studioAuthor.authorId, 3);
  path = "/author/8";
  history.state = { rphFrom: "/template/book" };
  cardSort.value = "latest";
  app.leaveAuthor();
  assert.equal(backs, 1);
  history.state = detail;
  path = "/template/book";
  await app.applyLocationRoute();
  assert.equal(selectedTemplate.value.id, "book");
  assert.equal(viewingAuthor.value.id, 3);
  path = "/author/3";
  history.state = { studioSource: "/?v=5#author/3" };
  await app.applyLocationRoute();
  assert.equal(selectedTemplate.value, null);
  assert.equal(viewingAuthor.value.id, 3);
  assert.equal(contentSection.value, "uitemplates");
  assert.equal(searchQuery.value, "星空");
  assert.equal(cardSort.value, "hot");
  assert.deepEqual(pages, [4]);
  assert.equal(window.scrollY, 723);
  assert.equal(history.state.studioSource, "/?v=5#author/3");
});
