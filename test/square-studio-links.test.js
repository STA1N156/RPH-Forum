const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
const core = read("studio-core.js");

async function workspace(search = "?open=overview", reviewEntry = null) {
  const visits = [];
  const browser = {
    URL, URLSearchParams, setTimeout, clearTimeout,
    document: { referrer: "", addEventListener() {} },
    location: {
      origin: "https://test.invalid", pathname: "/studio.html", search,
      assign: href => visits.push(["assign", href]),
      replace: href => visits.push(["replace", href]),
    },
    history: { length: 2, replaceState() {}, back() { visits.push(["back"]); } }, scrollTo() {},
    sessionStorage: {
      getItem(key) { return key === "plaza-review-entry" ? JSON.stringify(reviewEntry) : null; },
      removeItem(key) { if (key === "plaza-review-entry") reviewEntry = null; },
    },
    Vue: { reactive: value => value, nextTick: f => Promise.resolve().then(f) },
  };
  browser.window = browser;
  const shell = vm.runInNewContext(read("studio-shell.js") + "\nStudioShell", browser);
  const app = {
    currentTab: "all", contentSection: "all", $watch() {},
    openSearch() { app.showSearchModal = true; },
  };
  shell.bind(app);
  await shell.start();
  const field = key => ({
    get value() { return app[key]; },
    set value(value) { app[key] = value; },
  });
  const submit = vm.runInNewContext(
    core.slice(core.indexOf("const submitWorkSearch ="), core.indexOf("const submitSearch =")) + "\nsubmitWorkSearch",
    { StudioShell: shell, searchDraft: field("searchDraft"), selectedTag: field("selectedTag"),
      searchQuery: field("searchQuery"), currentPage: { value: 1 }, closeSearch() { app.showSearchModal = false; } },
  );
  return { app, studio: shell.studio, submit, visits };
}

test("工作台审核作品从列表返回，直达或过期链接改用指定地址", async () => {
  const search = "?open=card&id=night&section=review&back=%2F%3Fv%3D5%23explore";
  const target = "/studio.html" + search;
  const fromList = await workspace(search, { target, at: Date.now() });
  fromList.studio.leave();
  assert.deepEqual(fromList.visits, [["back"]]);
  for (const entry of [null, { target, at: 1 }, { target: "/studio.html?open=reviews", at: Date.now() }]) {
    const direct = await workspace(search, entry);
    direct.studio.leave();
    assert.deepEqual(direct.visits, [["replace", "/?v=5#explore"]]);
  }
});

test("工作台标签库在模板、审核、个人和作者列表中均直达广场，不混入旧关键词", async () => {
  assert.match(read("studio.html"), /@click="studio\.openTag\(item\.tag\)"/);
  for (const [currentTab, contentSection] of [
    ["all", "all"], ["all", "uitemplates"], ["mine", "all"], ["mine", "uitemplates"], ["author", "all"],
  ]) {
    const { app, studio, visits } = await workspace();
    const tag = "现代+校园 & 科幻";
    Object.assign(app, { currentTab, contentSection, showTagLibrary: true, searchQuery: "无关", selectedTag: tag });
    studio.openTag(tag);
    assert.equal(app.showTagLibrary, false);
    assert.deepEqual(visits, [["assign", "/?" + new URLSearchParams({v: "5", tag}) + "#explore"]]);
  }
  const { app, studio, visits } = await workspace();
  Object.assign(app, { currentTab: "mine", contentSection: "unreviewed", searchQuery: "无关" });
  studio.openTag("作者自测");
  assert.equal(app.searchQuery, "");
  assert.equal(app.selectedTag, "作者自测");
  assert.deepEqual(visits, []);
});

test("旧目录链接只替换一次地址，保留搜索、标签、排序和频道", async () => {
  const { visits } = await workspace("?open=catalog&q=wind+%26+rain&tag=RPG&tag=AI&tag=RPG&sort=hot&genre=现代&back=/");
  assert.deepEqual(visits, [["replace", "/?v=5&q=wind+%26+rain&tag=RPG&tag=AI&sort=hot&genre=%E7%8E%B0%E4%BB%A3#explore"]]);
});

test("搜索按所在页面区分，审核记录页搜索时回到可见的作品队列", async () => {
  const { app, studio, submit, visits } = await workspace("?open=search&q=RPG");
  assert.equal(app.searchDraft, "RPG");
  submit();
  assert.equal(app.showSearchModal, false);
  assert.deepEqual(visits.pop(), ["assign", "/?v=5&q=RPG#explore"]);
  submit("A+B");
  assert.deepEqual(visits.pop(), ["assign", "/?v=5&tag=A%2BB#explore"]);
  for (const [currentTab, contentSection] of [["all", "uitemplates"], ["mine", "all"], ["author", "all"]]) {
    Object.assign(app, { currentTab, contentSection, searchDraft: " 雾港 " });
    submit();
    assert.equal(app.searchQuery, "雾港");
    assert.equal(app.contentSection, contentSection);
  }
  Object.assign(app, { currentTab: "mine", isReviewQueue: true });
  studio.modTab = "card-holds";
  submit("悬疑");
  assert.equal(studio.modTab, "queue");
  assert.equal(app.selectedTag, "悬疑");
  assert.deepEqual(visits, []);
});

test("从全站模板点角色卡进入探索，个人或作者模板仍切回本人作品", async () => {
  assert.match(read("studio.html"), /@click="studio\.showCards\(\)"/);
  const { app, studio, visits } = await workspace("?open=templates");
  studio.showCards();
  assert.deepEqual(visits.pop(), ["assign", "/?v=5#explore"]);
  for (const currentTab of ["author", "mine"]) {
    Object.assign(app, { currentTab, contentSection: "uitemplates" });
    studio.showCards();
    assert.equal(app.contentSection, "all");
  }
  assert.deepEqual(visits, []);
});

test("公开标签只请求可探索的作品，自己的无收益区仍取原分区标签", async () => {
  const calls = [];
  const contentSection = { value: "all" };
  const load = vm.runInNewContext(
    "let cardTagsRequestId = 0, cardTagsRequestController;\n" +
    core.slice(core.indexOf("const fetchCardTags ="), core.indexOf("const prepareCard =")) + "\nfetchCardTags",
    {
      URLSearchParams, AbortController, setTimeout, clearTimeout, contentSection,
      API_BASE: "", TAG_LIBRARY_PAGE_SIZE: 200, tagLibraryVisibleCount: {}, tagLibraryLoading: {},
      tagLibraryTotal: {}, databaseTags: { value: [] }, getCardRequestHeaders: () => ({}),
      async fetch(path) {
        calls.push(new URL(path, "https://test.invalid").searchParams);
        return { ok: true, json: async () => [], headers: { get: () => "0" } };
      },
    },
  );
  await load({ reset: true });
  assert.equal(calls[0].get("scope"), "public");
  contentSection.value = "unreviewed";
  await load({ reset: true });
  assert.equal(calls[1].get("zone"), "unreviewed");
  assert.equal(calls[1].has("scope"), false);
});
