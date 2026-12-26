const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// 运行实际入口和路由，模拟浏览器历史及工作台往返，不需要线上账号。
const source = ["square-catalog", "square-sections", "square-remote", "square-hub", "square"]
  .map(name => readFileSync(join(__dirname, "../public", name + ".js"), "utf8")).join("\n;");
function page(path, previous = null, request = async () => ({}), storage = new Map(), catalog = async () => []) {
  const location = new URL(path, "https://example.invalid");
  const events = {}, documentEvents = {}, entries = [{ href: location.href, state: previous }];
  let index = 0, root;
  const history = {
    get state() { return entries[index].state; }, length: 2,
    replaceState(state, _, address) {
      if (address) location.href = new URL(address, location.origin + "/?v=5").href;
      entries[index] = { href: location.href, state: structuredClone(state) };
    },
    pushState(...args) { entries.splice(++index); this.replaceState(...args); },
    go(step) {
      const entry = entries[index += step];
      location.href = entry.href;
      events.popstate({ state: entry.state });
    },
    back() { this.go(-1); },
  };
  location.assign = address => history.pushState(null, "", address);
  const ctx = vm.createContext({
    URL, URLSearchParams, AbortController, history, location, innerWidth: 390, setInterval() {}, setTimeout() {}, clearTimeout() {},
    localStorage: {
      getItem: k => storage.get("local:" + k) ?? null, setItem: (k,v) => storage.set("local:" + k,v),
      removeItem: k => storage.delete("local:" + k),
    },
    sessionStorage: {
      getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k),
    },
    addEventListener(name, cb, options) {
      const previous = events[name];
      if (!options?.once) { events[name] = cb; return; }
      events[name] = event => {
        events[name] = previous;
        previous?.(event);
        cb(event);
      };
    },
    matchMedia: () => ({ matches: true }), document: {
      querySelector() { return null; },
      addEventListener(name, cb) { (documentEvents[name] ||= []).push(cb); },
    },
    Vue: {
      reactive: value => value, nextTick: cb => Promise.resolve().then(cb),
      createApp(options) { root = options; return { config: { globalProperties: {} }, mount() {}, directive() {}, component() {} }; },
    },
    SquareDiscovery: { rules: () => ({ params: new URLSearchParams() }) },
    SquareDraw: {}, SquareReader: {}, readingMixin: {}, noticeMixin: {},
  });
  ctx.window = ctx.parent = ctx;
  vm.runInContext(source, ctx);
  const api = vm.runInContext("SquareAPI", ctx);
  api.catalog = catalog;
  api.api = request;
  const panel = {
    open: false, showModal() { this.open = true; }, close() { this.open = false; },
  };
  const [_, sections, hub, remote] = root.mixins;
  const app = {
    ...sections.data(), ...sections.methods, ...hub.methods, signin: hub.data().signin, ...root.data(), ...root.methods,
    $refs: { main: {}, panel }, reading: { views: new Map() },
    byId: new Map(), needsR18: () => false, async syncAccount() {},
    loadSiteFacts() {}, loadRecHome() {}, startNotices() {}, offerResume() {},
    reset() {}, restored: [], restoreView() { this.restored.push(this.reading.views.get(this.tab)); }, rememberView() {},
    adopt(cards) { for (const c of cards) this.byId.set(c.id, c); },
  };
  for (const [key, get] of Object.entries({ detailOpen: root.computed.detailOpen, home: root.computed.home,
    catalogTab: remote.computed.catalogTab, inFreeZone: remote.computed.inFreeZone, remoteSpec: remote.computed.remoteSpec,
    sorts: remote.computed.sortChoices, browseAddress: root.computed.browseAddress,
    activeAudience: root.computed.activeAudience, draftReady: root.computed.draftReady, localDraft: root.computed.localDraft,
    partitionScope: root.computed.partitionScope, mainCards: root.computed.mainCards, partitionCards: root.computed.partitionCards,
    catalogPage: sections.computed.catalogPage }))
    Object.defineProperty(app, key, { get });
  const mounted = root.mounted.call(app);
  return { app, api, location, entries, history, mounted, ctx, documentEvents, computed: root.computed, sync: root.watch.browseAddress.bind(app) };
}

test("成绩册进入作品不多塞首页，直接打开分享链接仍然能回广场", async () => {
  for (const eventCardEntry of [true, false]) {
    const { app, entries, location, history, mounted, ctx } = page("/?v=5#card/story", null, async () => ({ id: "story" }));
    ctx.eventCardEntry = eventCardEntry;
    await mounted;
    assert.equal(app.item.id, "story");
    assert.equal(location.hash, "#card/story");
    assert.equal(history.state.detail.id, "story");
    assert.equal(entries.length, eventCardEntry ? 1 : 2);
    assert.equal(ctx.eventCardEntry, false);
    if (eventCardEntry) assert.equal(app.origin, "纯爱杯成绩册");
  }
});

test("赛事区普通点击保存列表样式和筛选，修饰键和站外点击不改变历史", async () => {
  const { app, mounted, location, history } = page("/?v=5#events");
  await mounted;
  Object.assign(app, { evView: "grid", evSlide: 1, evFilter: "past" });
  const link = { origin: location.origin, hasAttribute: () => false };
  const click = { button: 0, target: { closest: () => link } };
  const before = history.state;
  app.rememberLinkedView({ ...click, metaKey: true });
  assert.equal(history.state, before);
  app.rememberLinkedView(click);
  const restored = page("/?v=5#events", history.state);
  await restored.mounted;
  assert.equal(restored.app.evFilter, "past");
  assert.equal(restored.app.evSlide, 1);
  assert.equal(restored.app.evView, "grid");
  link.origin = "https://other.invalid";
  const saved = history.state;
  app.rememberLinkedView(click);
  assert.equal(history.state, saved);
});

test("工作台和旧链接的标签、关键词与排序可以独立打开", async () => {
  for (const suffix of ["", "#explore"]) {
    const { app, mounted } = page("/?q=%E6%B5%B7&tag=A%2BB&tag=雨&any=1&sort=hot" + suffix);
    await mounted;
    assert.equal(app.tab, "探索");
    assert.equal(app.term, "海");
    assert.deepEqual([...app.filters.tags], ["A+B", "雨"]);
    assert.equal(app.filters.any, true);
    assert.equal(app.sort, "热度总榜");
  }
  const { app, mounted } = page("/?tag=纯爱");
  await mounted;
  assert.equal(app.tab, "探索");
  assert.equal(app.filters.tags[0], "纯爱");
});

test("应用分区留在当前页，主页、榜单和抽卡同步，频道与分享链接临时覆盖，重复导航不清偏好", async () => {
  const storage = new Map();
  const { app, mounted, history } = page("/?v=5#home", null, undefined, storage);
  await mounted;
  app.cards = [{id:1, audience:"male"}, {id:2, audience:"female"}];
  app.open("高级筛选");
  app.draft.audiences = ["female"];
  app.apply();
  assert.equal(app.tab, "广场");
  assert.deepEqual(app.partitionCards.map(c => c.id), [2]);
  assert.equal(app.panel.open, false);
  app.browse("hot");
  app.open("高级筛选");
  app.draft.audiences = ["male"];
  app.apply();
  assert.equal(app.tab, "排行榜");
  assert.equal(app.ranking, "hot");
  history.back();
  assert.equal(app.partitionScope, "audiences=male");
  assert.deepEqual([...app.filters.audiences], ["male"]);
  app.route("抽卡");
  app.open("高级筛选");
  app.draft.audiences = ["female"];
  app.apply();
  assert.equal(app.tab, "抽卡");
  app.audienceChannel("male");
  assert.equal(app.activeAudience, "male");
  app.go("探索");
  app.go("探索");
  assert.equal(app.partitionScope, "audiences=female");
  const share = page("/?v=5&audiences=general#explore", null, undefined, storage);
  await share.mounted;
  assert.deepEqual([...share.app.filters.audiences], ["general"]);
  const fresh = page("/?v=5#explore", null, undefined, storage);
  await fresh.mounted;
  assert.deepEqual([...fresh.app.filters.audiences], ["female"]);
  fresh.app.showAllPartitions();
  assert.equal(fresh.app.partitionScope, "");
  assert.equal(storage.has("local:wanxiang-partitions-v1:guest"), false);
});

test("旧首页慢回包和重试都不能把上一个分区的作品放回去", async () => {
  const slow = Promise.withResolvers(), retry = Promise.withResolvers();
  let old;
  const { app, api, mounted } = page("/?v=5#home", null, undefined, undefined, async (show, query, signal) => {
    if (!query) {
      old = signal;
      await slow.promise;
      show("newest", [{ id: "old" }]);
      show("weekly", null);
    } else show("daily", [{ id: query }]);
    return [];
  });
  app.mergeCatalog = rows => app.cards.push(...rows);
  api.reloadShelf = () => retry.promise;
  const pending = app.retryShelf("newest");
  app.changePartitions({ audiences: ["female"] });
  assert.ok(old.aborted);
  slow.resolve();
  retry.resolve([{card:{id:"retried"},rank:1}]);
  await Promise.all([mounted, pending]);
  assert.deepEqual(Array.from(app.cards, c => c.id), ["audiences=female"]);
  assert.equal(app.failedShelves.length, 0);
});

test("受众频道与分级多选能随详情、工作台和历史导航返回，清除后不污染其他页面", async () => {
  const { app, api, location, mounted, sync } = page("/?v=5&audiences=female,male,female&only_r18=1#explore");
  await mounted;
  assert.deepEqual([...app.filters.audiences], ["male", "female"]);
  assert.deepEqual([...app.filters.ratings], ["r18"]);
  assert.equal(app.activeAudience, "");
  app.readGroup({ id: "tide" }, [{ id: "tide" }]);
  const back = new URL(api.href("login"), "https://example.invalid").searchParams.get("back");
  const resumed = page(back, null, async () => ({ id: "tide" }));
  await resumed.mounted;
  resumed.app.panel.close();
  resumed.app.closePanel();
  assert.equal(resumed.location.hash, "#explore");
  assert.equal(resumed.location.searchParams.get("audiences"), "male,female");
  assert.equal(resumed.location.searchParams.get("only_r18"), "1");
  app.audienceChannel("female");
  assert.equal(app.activeAudience, "female");
  assert.equal(location.searchParams.has("only_r18"), false);
  assert.equal(location.searchParams.get("audiences"), "female");
  const old = app.browseAddress;
  app.remove("audiences");
  sync(app.browseAddress, old);
  assert.equal(location.searchParams.has("audiences"), false);
  app.audienceChannel("male");
  app.browse("weekly");
  assert.equal(location.searchParams.has("audiences"), false);
});

test("旧筛选默认全选，草稿、重置、取消和我的空间本机筛选互不干扰", async () => {
  const { app, mounted } = page("/?v=5#explore");
  await mounted;
  app.usePreset({ view: { tab: "探索", filters: { tags: ["雨"] } } });
  assert.deepEqual([...app.filters.audiences], ["male", "female", "general"]);
  assert.deepEqual([...app.filters.ratings], ["ordinary", "r18"]);
  app.open("高级筛选");
  app.draft.audiences.splice(0);
  assert.equal(app.draftReady, false);
  app.apply();
  assert.equal(app.panel.open, true);
  app.resetDraft();
  app.draft.ratings.shift();
  assert.equal(app.draftReady, false);
  app.user = { id: 12 };
  assert.equal(app.draftReady, true);
  app.panel.close();
  assert.equal(app.filters.ratings.length, 2);
  assert.equal(app.filters.audiences.length, 3);
  app.scope = [{id: 1, audience: "female", is_r18: true}, {id: 2, audience: "female"}, {id: 3}];
  app.draft.audiences = ["female"];
  assert.deepEqual(app.match(app.draft).map(c => c.id), [1]);
  app.resetDraft();
  assert.equal(app.match(app.draft).length, 3);
});

test("标签、频道、首页查看全部和周期榜切换不会混用旧查询条件", async () => {
  const { app, location, history, mounted, sync } = page("/?v=5&tag=甜&q=旧#explore");
  await mounted;
  const old = app.browseAddress;
  app.remove("query");
  sync(app.browseAddress, old);
  assert.equal(location.searchParams.has("q"), false);
  app.pick("春&秋");
  assert.equal(location.searchParams.get("tag"), "春&秋");
  app.channel("西幻");
  assert.equal(location.searchParams.has("tag"), false);
  assert.equal(location.searchParams.get("genre"), "西幻");
  app.browse("featured");
  assert.equal(location.searchParams.has("genre"), false);
  assert.equal(location.searchParams.get("feed"), "featured");
  app.browse("weekly");
  assert.equal(location.hash, "#charts");
  assert.equal(location.searchParams.get("ranking"), "weekly");
  const fresh = page(location.href);
  await fresh.mounted;
  assert.equal(fresh.app.ranking, "weekly");
  history.back();
  assert.equal(app.feed, "featured");
  history.back();
  assert.equal(app.genre, "西幻");
  history.back();
  assert.equal(app.filters.tags[0], "春&秋");
});

test("首页只露出三个周期榜，总榜和收藏最多在排行榜内切换，刷新和详情返回保留榜单", async () => {
  const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
  const html = read("index.html");
  const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
  const tabs = html.match(/<div class="board-tabs"[\s\S]+?<\/div>/)[0];
  const render = Vue.compile(tabs, { decodeEntities: x => x });
  const { app, mounted, location, sync, history } = page("/?v=5#home");
  await mounted;
  assert.deepEqual(Array.from(app.homeCharts), ["daily", "weekly", "monthly"]);
  assert.ok(!Object.hasOwn(app.sectionNames, "hot") && !Object.hasOwn(app.sectionNames, "favorites"));
  assert.equal((html.match(/v-for="k in homeCharts"/g) || []).length, 2);
  app.browse("weekly");
  for (const [key, label] of [["hot", "总榜"], ["favorites", "收藏最多"], ["daily", "今日"]]) {
    const buttons = () => render(app, []).children[0].children;
    const old = app.browseAddress;
    const target = buttons().find(b => b.children.trim() === label);
    target.props.onClick();
    sync(app.browseAddress, old);
    assert.equal(app.tab, "排行榜");
    assert.equal(app.ranking, key);
    assert.equal(location.hash, "#charts");
    assert.equal(location.searchParams.get("ranking"), key === "daily" ? null : key);
    assert.equal(location.searchParams.has("sort"), false);
    assert.equal(buttons().filter(b => b.props["aria-selected"]).length, 1);
    const refreshed = page(location.href);
    await refreshed.mounted;
    assert.equal(refreshed.app.ranking, key);
    const c = { id: "card-" + key };
    app.readGroup(c, [c], app.rankLabel(key));
    assert.equal(location.searchParams.get("from"), "charts");
    history.back();
    assert.equal(location.hash, "#charts");
    assert.equal(app.tab, "排行榜");
    assert.equal(app.ranking, key);
  }
  const late = Promise.withResolvers();
  const early = page("/?v=5#charts", null, undefined, undefined, () => late.promise);
  early.app.selectChart("favorites");
  assert.equal(early.location.searchParams.get("ranking"), "favorites");
  late.resolve([]);
  await early.mounted;
  assert.equal(early.app.ranking, "favorites");
});

test("标签搜索进入详情，经工作台返回并关闭详情仍在原筛选", async () => {
  const { app, api, mounted } = page("/?v=5&tag=A%2BB&q=港#explore");
  await mounted;
  app.readGroup({ id: "harbor" }, [{ id: "harbor" }]);
  const back = new URL(api.href("login"), "https://example.invalid").searchParams.get("back");
  const resumed = page(back, null, async () => ({ id: "harbor" }));
  await resumed.mounted;
  assert.equal(resumed.app.item.id, "harbor");
  resumed.app.panel.close();
  resumed.app.closePanel();
  assert.equal(resumed.location.hash, "#explore");
  assert.equal(resumed.app.filters.tags[0], "A+B");
  assert.equal(resumed.app.query, "港");
  assert.equal(resumed.location.searchParams.has("from"), false);
});

test("刷新作者主页保留历史和筛选，不重复压入首页与作者页", async () => {
  const first = page("/?v=5#home");
  await first.mounted;
  first.app.author({ uploader_user_id: 8, user: "海盐" });
  const second = page(first.location.href, first.history.state);
  await second.mounted;
  assert.equal(second.entries.length, 1);
  assert.equal(second.app.writer.id, 8);
  assert.equal(second.app.navIndex, first.app.navIndex);
});

test("作者页进入作品，经工作台返回后关闭详情仍在原作者页", async () => {
  for (const uploader_user_id of [8, 9]) {
    const { app, api, mounted } = page("/?v=5#home");
    await mounted;
    app.author({ uploader_user_id: 8, user: "海盐" });
    const card = { id: "story", uploader_user_id, user: uploader_user_id === 8 ? "海盐" : "山茶" };
    app.readGroup(card, [card]);
    const back = new URL(api.href("card", "story"), "https://example.invalid").searchParams.get("back");
    const resumed = page(back, null, async path =>
      path === "/api/authors/8" ? { id: 8, username: "海盐" } : card);
    await resumed.mounted;
    resumed.app.panel.close();
    resumed.app.closePanel();
    assert.equal(resumed.location.hash, "#author/8");
    assert.equal(resumed.app.writer.id, 8);
    assert.equal(resumed.app.writer.user, "海盐");
  }
});

test("慢速作者与卡片链接的成功和失败回执不会覆盖后来打开的页面", async () => {
  for (const path of ["/author/8", "/card/harbor"]) {
    for (const ok of [true, false]) {
      const started = Promise.withResolvers(), pending = Promise.withResolvers();
      const { app, mounted, location } = page(path, null, async url => {
        if (!/authors|cards/.test(url)) return {};
        started.resolve();
        return pending.promise;
      });
      await started.promise;
      app.route("探索", { query: "新搜索" });
      if (ok) pending.resolve({ id: path.includes("author") ? 8 : "harbor", username: "海盐" });
      else pending.reject(Error("请求失败"));
      await mounted;
      assert.equal(location.hash, "#explore");
      assert.equal(app.query, "新搜索");
      assert.equal(app.panel.open, false);
    }
  }
});

test("详情进审核再退回时只显示原列表，不能重新选卡", async () => {
  const { app, api, mounted } = page("/?tag=雨#explore");
  await mounted;
  const card = { id: "night", name: "夜航" };
  app.readGroup(card, [card]);
  const addr = new URL(api.href("card", "night", "review"), "https://example.invalid");
  const back = new URL(addr.searchParams.get("back"), "https://example.invalid");
  assert.equal(back.hash, "#explore");
  assert.equal(back.searchParams.get("tag"), "雨");
  assert.equal(back.searchParams.has("from"), false);
});

test("单卡和相关推荐进入工作台审核，系统后退只回原筛选列表", async () => {
  for (const nested of [false, true]) {
    const { app, location, mounted, history, entries } = page("/?v=5&tag=雨#explore");
    await mounted;
    const card = { id: "night", name: "夜航" };
    app.readGroup(card, [card]);
    if (nested) app.openRelated({ id: "sea" }, [{ id: "sea" }], "相关推荐");
    const id = nested ? "sea" : "night";
    app.studio("card", id, "review");
    assert.equal(location.pathname, "/studio.html");
    assert.equal(location.searchParams.get("id"), id);
    assert.equal(entries.length, 2);
    history.back();
    assert.equal(location.hash, "#explore");
    assert.equal(location.searchParams.get("tag"), "雨");
    assert.equal(app.detailOpen, false);
    assert.equal(history.state.detail, undefined);
  }
});

test("标签结果的返回只认同一标签页刚打开的同源工作台，刷新保留，分享不带来源", async () => {
  const target = "/?v=5&tag=A%2BB#explore", key = "plaza-tag-entry";
  const entry = { target, from: "/studio.html?open=tags", at: Date.now() };
  const visit = async (over, enabled) => {
    const storage = new Map([[key, JSON.stringify({ ...entry, ...over })]]);
    const p = page(target, null, undefined, storage);
    await p.mounted;
    assert.equal(p.app.canBack, enabled);
    assert.equal(storage.has(key), false);
    return p;
  };
  const p = await visit({}, true);
  const refresh = page(target, p.history.state);
  await refresh.mounted;
  assert.equal(refresh.app.canBack, true);
  for (const over of [{ target: "/?v=5#home" }, { at: 1 }, { from: "https://external.invalid/studio.html" }])
    await visit(over, false);
  const direct = page(target);
  await direct.mounted;
  assert.equal(direct.app.canBack, false);
});

test("收藏进入工作台前记录位置与临时条件，公开地址只带返回路径", async () => {
  const storage = new Map();
  const { app, mounted, entries, location } = page("/?v=5#saved", null, undefined, storage);
  await mounted;
  app.filters.min = 6;
  app.sort = "评论最多";
  app.rememberView = () => app.reading.views.set("收藏", { id: "rain", y: 2728, page: 4 });
  app.studio("mine");
  assert.equal(entries[0].state.anchor.y, 2728);
  assert.equal(entries[0].state.view.filters.min, 6);
  assert.equal(entries[0].state.view.sort, "评论最多");
  assert.equal(location.searchParams.get("back"), "/?v=5#saved");
  const entry = JSON.parse(storage.get("plaza-studio-entry"));
  assert.equal(entry.target, location.pathname + location.search);
  assert.equal(entry.from, "/?v=5#saved");
});

test("重载深页详情后，列表晚到的下一张仍能翻到", async () => {
  const { app, mounted, history } = page("/?v=5#explore");
  await mounted;
  const card = {id: "c97"}, next = {id: "c98"};
  app.byId.set(card.id, card);
  app.readGroup(card, [card, next]);
  const detail = history.state.detail;
  await app.restoreDetail(detail);
  assert.deepEqual([...app.sequence], [card.id, next.id]);
  app.byId.set(next.id, next);
  app.index = 0;
  app.step(1);
  assert.equal(app.item.id, next.id);
});

test("探索和标签返回先恢复列表，慢首页加载完成后不二次抢走滚动", async () => {
  for (const path of ["/?v=5&sort=hot#explore", "/?v=5&tag=海#explore", "/?v=5#saved"]) {
    const original = page(path);
    await original.mounted;
    const prior = original.app.pageState();
    prior.anchor = { y: 1252, id: "rain" };
    const wait = Promise.withResolvers();
    const { app, mounted } = page(path, prior, undefined, undefined, () => wait.promise);
    assert.equal(app.restored.length, path.endsWith("#saved") ? 0 : 1);
    wait.resolve([]);
    await mounted;
    assert.equal(app.restored.length, 1);
    assert.equal(app.restored[0].y, 1252);
  }
});

test("首页第一栏到达即可用，慢周榜不拖住推荐和通知，全部失败可就地重取", async () => {
  const slow = Promise.withResolvers();
  let finished = false, notices = 0, rec = 0;
  const first = page("/?v=5#home", null, undefined, undefined, async onShelf => {
    await new Promise(setImmediate);
    onShelf("newest", []);
    await slow.promise;
    onShelf("weekly", null);
    return [];
  });
  first.app.mergeCatalog = () => {};
  first.app.loadRecHome = () => { rec++; };
  first.app.startNotices = () => { notices++; };
  first.mounted.then(() => { finished = true; });
  await new Promise(setImmediate);
  const live = [first.app.catalogReady, first.app.loadingCatalog, finished, rec, notices];
  slow.resolve();
  await first.mounted;
  await new Promise(setImmediate);
  assert.deepEqual(live, [true, true, true, 1, 1]);
  assert.deepEqual(Array.from(first.app.failedShelves), ["weekly"]);
  assert.deepEqual([first.app.loadingCatalog, rec, notices], [false, 1, 1]);

  let tries = 0;
  const retry = page("/?v=5#home", null, undefined, undefined, async () => {
    if (++tries === 1) throw Error("offline");
    return [];
  });
  await retry.mounted;
  assert.match(retry.app.error, /加载失败/);
  await Promise.all([retry.app.loadCatalog(), retry.app.loadCatalog()]);
  assert.equal(tries, 2);
  assert.equal(retry.app.error, "");
  assert.equal(retry.app.catalogReady, true);
  assert.equal(retry.entries.length, 1);
});

test("不同栏目可以同时重试，同栏只重取一次，最新上架恢复首发时间", async () => {
  const { app, mounted, api } = page("/?v=5#home");
  await mounted;
  const shared = { id: "rain", feedRanks: { daily: 3 } };
  app.cards = [shared];
  app.byId.set(shared.id, shared);
  app.failedShelves = ["newest", "weekly"];
  const newest = Promise.withResolvers(), weekly = Promise.withResolvers();
  const keys = [];
  api.reloadShelf = key => {
    keys.push(key);
    return key === "newest" ? newest.promise : weekly.promise;
  };
  const reads = [app.retryShelf("newest"), app.retryShelf("weekly"), app.retryShelf("newest")];
  assert.deepEqual(keys, ["newest", "weekly"]);
  assert.equal(app.retryingShelves.size, 2);
  const card = { id: "rain", first_approved_at: "2026-10-12" };
  weekly.resolve([{ card, rank: 2 }]);
  newest.resolve([{ card, rank: 1 }]);
  await Promise.all(reads);
  assert.deepEqual({ ...shared.feedRanks }, { daily: 3, weekly: 2, newest: 1 });
  assert.equal(shared.first_approved_at, "2026-10-12");
  assert.equal(app.retryingShelves.size, 0);
  assert.equal(app.failedShelves.length, 0);
});

function attachForm(app) {
  app.$refs.spaceDialog = {
    open: false, showModal() { this.open = true; }, close() { this.open = false; },
  };
  app.$refs.spaceFrame = { contentWindow: { postMessage() {} } };
  return detail => app.handleSpaceForm({ currentTarget: app.$refs.spaceFrame, detail });
}

test("个人表单与标签库保持列表和菜单挂载，浏览器返回只关一层，前进能再打开", async () => {
  for (const open of ["login", "register", "settings", "blocks", "tags", "upload", "earnings", "template-upload"]) {
    const { app, history, location, mounted } = page("/?v=5#saved");
    await mounted;
    const signal = attachForm(app);
    app.open("我的空间");
    app.panel.scrollTop = 115;
    app.studio(open);
    assert.equal(app.$refs.spaceDialog.open, true, open);
    assert.equal(history.state.spaceForm, open);
    assert.equal(location.pathname + location.search + location.hash, "/?v=5#saved");
    const src = new URL(app.spaceForm.src);
    assert.equal(src.pathname + src.search, "/studio.html?form=1", "各表单共用一个网址，取一次就能反复用");
    assert.equal(new URLSearchParams(src.hash.slice(1)).get("open"), open);
    if (open === "login") {
      // 登录由广场自己画，点开就能输入，不等工作台启动。
      assert.equal(app.spaceForm.native, true);
      assert.equal(app.spaceForm.ready, true);
      app.closeSpaceForm();
    } else {
      app.handleSpaceForm({ currentTarget: {}, detail: "ready" });
      assert.equal(app.spaceForm.ready, false);
      signal("ready");
      assert.equal(app.spaceForm.ready, true);
      signal("close");
    }
    assert.equal(app.$refs.spaceDialog.open, false);
    assert.equal(app.panel.open, true);
    assert.equal(app.panel.scrollTop, 115);
    assert.equal(history.state.spaceForm, undefined);
    history.go(1);
    assert.equal(app.spaceForm.name, open);
    history.back();
    assert.equal(app.spaceForm, null);
    assert.equal(app.modal, "我的空间");
    assert.equal(app.tab, "收藏");
  }
});

test("从表单跨多级历史前进和后退也恢复底页，登录后前进不重复打开登录", async () => {
  const { app, history, location, mounted } = page("/?v=5#home");
  await mounted;
  attachForm(app);
  app.route("探索", { filters: { tags: ["雨"] } });
  app.studio("login");
  history.go(-2);
  assert.equal(location.hash, "#home");
  assert.equal(app.tab, "广场");
  history.go(2);
  assert.equal(app.tab, "探索");
  assert.equal(app.filters.tags[0], "雨");
  assert.equal(app.spaceForm.name, "login");
  history.back();
  app.user = { id: 8 };
  history.go(1);
  assert.equal(app.spaceForm, null);
  assert.equal(app.tab, "探索");
});

test("我的空间标签库到探索使用站内路由，返回恢复标签位置和底层菜单，前进再回探索", async () => {
  const { app, history, location, mounted } = page("/?v=5#saved");
  await mounted;
  const signal = attachForm(app);
  app.open("我的空间");
  app.panel.scrollTop = 123;
  app.studio("tags");
  signal("ready");
  signal({ tag: "春&秋", position: { tag: "春&秋", top: 843, count: 250 } });
  assert.equal(app.tab, "探索");
  assert.equal(location.pathname, "/");
  assert.equal(app.filters.tags[0], "春&秋");
  assert.equal(app.spaceForm, null);
  history.back();
  await Promise.resolve();
  assert.equal(app.tab, "收藏");
  assert.equal(app.panel.open, true);
  assert.equal(app.panel.scrollTop, 123);
  assert.equal(app.spaceForm.tagPosition.top, 843);
  history.go(1);
  assert.equal(app.spaceForm, null);
  assert.equal(app.tab, "探索");
  assert.equal(app.filters.tags[0], "春&秋");
  history.back();
  signal("close");
  assert.equal(app.tab, "收藏");
  assert.equal(app.modal, "我的空间");
});

test("进入作品和创作中心是整页，返回原列表不弹菜单", async () => {
  for (const open of ["overview", "mine", "templates"]) {
    const from = page("/?v=5#saved");
    await from.mounted;
    const { app } = from;
    attachForm(app);
    app.open("我的空间");
    app.studio(open);
    const state = from.entries[0].state;
    assert.equal(state.spaceReturn, undefined);
    assert.equal(from.location.searchParams.get("back"), "/?v=5#saved");
    const back = page("/?v=5#saved", state);
    await back.mounted;
    assert.equal(back.app.panel.open, false);
  }
});

test("屏蔽规则变更刷新后菜单只恢复一次，账号中途变更后投稿成功消息也只消费一次", async () => {
  const w = page("/?v=5#saved");
  await w.mounted;
  const signal = attachForm(w.app);
  w.app.open("我的空间");
  w.app.panel.scrollTop = 115;
  w.app.studio("blocks");
  let reloads = 0;
  w.location.reload = () => reloads++;
  w.ctx.SquareDiscovery.rules = () => ({ params: new URLSearchParams("block=1") });
  signal("close");
  assert.equal(reloads, 1);
  const logged = page("/?v=5#saved", w.history.state);
  await logged.mounted;
  assert.equal(logged.app.panel.scrollTop, 115);
  assert.equal(logged.history.state.spaceReturn, undefined);
  const post = attachForm(logged.app);
  logged.app.studio("upload");
  logged.location.reload = () => reloads++;
  logged.api.ensureAccount({ url: logged.app.spaceForm.src, key: "user_token", newValue: "mock" });
  assert.equal(reloads, 1);
  post("mine");
  assert.equal(reloads, 2);
  const after = page("/?v=5#saved", logged.history.state);
  await after.mounted;
  assert.match(after.app.message, /投稿已提交/);
  assert.doesNotMatch(after.app.message, /我的作品/);
  assert.equal(after.history.state.spaceSubmission, undefined);
  assert.equal(after.app.panel.open, false);
});

test("我的空间不向不同登录身份恢复菜单；二级弹窗返回保留菜单进度", async () => {
  const first = page("/?v=5#home");
  await first.mounted;
  const { app } = first;
  app.user = { id: 8 };
  app.open("我的空间");
  app.panel.scrollTop = 102;
  app.open("显示设置");
  app.panelBack();
  await Promise.resolve();
  assert.equal(app.modal, "我的空间");
  assert.equal(app.panel.scrollTop, 102);
  const guest = page("/?v=5#home", { ...app.pageState(), spaceReturn: app.spacePosition() });
  await guest.mounted;
  assert.equal(guest.app.panel.open, false);
  assert.equal(guest.history.state.spaceReturn, undefined);
});

test("收藏内按标题、作者、标签组合查找，保持收藏顺序，不匹配简介，不把搜索词写进分享地址", async () => {
  const { app, computed, mounted, history, location } = page("/?v=5#saved");
  await mounted;
  app.savedIds = ["b", "c", "a"];
  app.byId = new Map([
    ["a", { id: "a", name: "海上日记", user: "陈", labels: ["航行"], hay: "", has_update: true }],
    ["b", { id: "b", name: "月亮号", user: "ADA", labels: ["航行"], hay: "海上日记" }],
    ["c", { id: "c", name: "星空", user: "陈", labels: [], hay: "" }],
    ["d", { id: "d", name: "海上日记", user: "陈", labels: ["航行"], hay: "", has_update: true }],
  ]);
  const matches = () => Array.from(computed.scope.call(app), c => c.id);
  assert.deepEqual(matches(), ["b", "c", "a"]);
  assert.equal(computed.savedUpdates.call(app), 1);
  app.savedSearch = "ada 航行";
  assert.deepEqual(matches(), ["b"]);
  app.savedSearch = "海上日记";
  assert.deepEqual(matches(), ["a"]);
  app.route("探索", {});
  assert.equal(app.savedSearch, "");
  assert.equal("savedSearch" in app.view(), false);
  history.back();
  assert.equal(app.savedSearch, "海上日记");
  assert.equal(location.hash, "#saved");
  assert.equal(location.search, "?v=5");
  assert.equal(app.term, "");
  app.clearSavedSearch();
  assert.deepEqual(matches(), ["b", "c", "a"]);
  assert.equal(history.state.view.savedSearch, "");
  const reload = page("/?v=5#saved", history.state);
  await reload.mounted;
  assert.equal(reload.app.savedSearch, "");
});

test("手机换页先建首屏，转场放完再分步补齐；回到半路的位置和电脑上一次建好", async () => {
  const { app, mounted, ctx, computed } = page("/?v=5#home");
  await mounted;
  const settled = () => new Promise(resolve => setImmediate(resolve));
  const timers = [], finish = [];
  ctx.setTimeout = run => timers.push(run);
  ctx.SquareMotion = { calm: { matches: false }, idle: () => new Promise(resolve => finish.push(resolve)) };
  app.main = { querySelector: () => null };
  app.pageMotion = () => {};
  const works = Array.from({ length: 24 }, (_, i) => ({ id: "work-" + i, ratio: 0.75 }));
  const shown = () => computed.columns.call({ ...app, workLayout: "water", results: works }).flat().length;
  app.width = 390;
  app.p.phone = 2;
  app.route("探索", {});
  assert.equal(shown(), 10);
  finish.shift()();
  await settled();
  assert.equal(shown(), 16);
  timers.shift()();
  assert.equal(shown(), 22);
  timers.shift()();
  assert.equal(shown(), 24);
  assert.equal(timers.length, 0);

  // 要回到半路，得全部建好才量得出原来的地方。
  app.reading.views.set("广场", { y: 900, page: 1 });
  app.route("广场");
  assert.equal(shown(), 24);

  // 连着换页，只听最后一次的。
  app.route("探索", {});
  app.route("排行榜", {});
  finish.shift()();
  await settled();
  assert.equal(app.brief, 3);
  finish.shift()();
  await settled();
  assert.equal(app.brief, 2);

  app.width = 1280;
  app.route("探索", {});
  assert.equal(shown(), 24);
});

test("打开弹窗前冻住底页屏幕外的内容，关上后才放开", async () => {
  const { app, mounted, ctx } = page("/?v=5#home");
  await mounted;
  const calls = [];
  ctx.SquareMotion = { calm: { matches: true }, hold: main => calls.push(["冻住", main, app.panel.open]), thaw: () => calls.push(["放开", app.panel.open]) };
  ctx.SquareMotion.enter = () => {};
  app.panel.querySelector = () => null;
  app.main = { name: "底页" };
  app.open("显示设置");
  app.open("高级筛选");
  assert.equal(calls.length, 1, "弹窗里换一页不重复冻");
  assert.equal(calls[0][1], app.main);
  assert.equal(calls[0][2], false, "要在弹窗出现之前");
  app.panel.close();
  app.closePanel();
  assert.deepEqual(calls[1], ["放开", false]);
});

test("书单每一层都有自己的地址：刷新在原处，返回一层层退，菜单回到列表", async () => {
  for (const [hash, tab, list] of [["lists", "书单", ""], ["lists/new", "书单", "new"], ["lists/ab-12", "书单", "ab-12"],
    ["lists/ab-12/edit", "书单", "ab-12/edit"], ["lists/ab-12/talk", "书单", "ab-12/talk"], ["lists/ab-12/drop", "广场", ""], ["lists/../x", "广场", ""]]) {
    const { app, mounted } = page("/?v=5#" + hash);
    await mounted;
    assert.deepEqual([app.tab, app.list], [tab, list], hash);
  }
  const { app, mounted, location, history, entries } = page("/?v=5#home");
  await mounted;
  app.pageMotion = () => {};
  app.route("书单", { list: "" });
  app.openList("ab-12");
  assert.equal(location.hash, "#lists/ab-12");
  app.item = { id: "story" };
  history.back();
  assert.deepEqual([app.list, location.hash], ["", "#lists"]);

  // 发布后顶替编辑页那一条历史，返回时不会退回空的编辑页。
  app.openList("new");
  const depth = entries.length;
  app.openList("cd-34", true);
  assert.equal(entries.length, depth);
  assert.equal(location.hash, "#lists/cd-34");
  history.back();
  assert.equal(app.list, "");

  // 从消息点进来带着“翻到评论”，翻过去以后收回成普通地址，返回还是回到来的地方。
  app.openList("ab-12/talk");
  assert.equal(location.hash, "#lists/ab-12/talk");
  const steps = entries.length;
  app.settleList("ab-12");
  assert.deepEqual([app.list, location.hash, entries.length, history.state.view.list], ["ab-12", "#lists/ab-12", steps, "ab-12"]);
  history.back();
  assert.equal(app.list, "");

  // 从书单打开作品，地址里记着来处。
  app.openList("ab-12");
  const card = { id: "story", name: "故事" };
  app.byId.set(card.id, card);
  app.read(card);
  assert.match(location.href, /from=lists%2Fab-12#card\/story$/);
  const shared = page(location.href.replace(location.origin, ""), null, async () => ({ id: "story" }));
  await shared.mounted;
  assert.deepEqual([shared.app.tab, shared.app.list], ["书单", "ab-12"]);

  app.go("书单");
  assert.equal(app.list, "");
});

test("无收益区有自己的地址：刷新留在原处，搜索和点标签不离开，去别的栏目不带过去", async () => {
  const asked = app => Object.fromEntries(new URLSearchParams(app.remoteSpec.params));
  const linked = page("/?q=海&tag=日常#free");
  await linked.mounted;
  assert.deepEqual([linked.app.tab, linked.app.query, [...linked.app.filters.tags]], ["无收益区", "海", ["日常"]]);
  assert.deepEqual([asked(linked.app).zone, asked(linked.app).q, asked(linked.app).tag], ["unreviewed", "海", "日常"]);

  const { app, mounted, location, history } = page("/?v=5#home");
  await mounted;
  app.pageMotion = () => {};
  app.go("无收益区");
  assert.equal(location.hash, "#free");
  assert.deepEqual([asked(app).zone, asked(app).sort], ["unreviewed", "newest"]);
  assert.deepEqual([...app.sorts], ["综合排序", "最近更新", "收藏最多"], "没有榜单和热度排序");
  app.pick("治愈");
  assert.deepEqual([app.tab, location.hash, asked(app).tag], ["无收益区", "#free", "治愈"]);
  app.$refs.search = { blur() {} };
  app.term = "信";
  app.search();
  assert.deepEqual([app.tab, asked(app).q, asked(app).zone], ["无收益区", "信", "unreviewed"]);
  history.back();
  assert.deepEqual([app.tab, [...app.filters.tags]], ["无收益区", ["治愈"]]);

  // 逛过的卡留在本机，也不会混进抽卡、频道计数、关注和搜索候选。
  const { computed } = page("/?v=5#home");
  const cards = [{ id: "a", g: "现代", labels: ["甲"], hay: "海", name: "海", uploader_user_id: 7, review_status: "approved" }, { id: "b", g: "古代", labels: ["乙"], hay: "海", name: "海", uploader_user_id: 7, review_status: "unreviewed" }];
  const local = { cards, tab: "关注", term: "海", query: "", followedIds: [7], filters: {}, partitionScope: "", p: { history: ["b"] }, savedIds: ["b"], byId: new Map(cards.map(c => [c.id, c])) };
  for (const key of ["mainCards", "partitionCards", "genres", "tagIndex", "scope", "matches"]) Object.defineProperty(local, key, { get: computed[key] });
  const ids = rows => [...rows].map(c => c.id);
  assert.deepEqual([ids(local.partitionCards), Object.keys(local.genres), [...local.tagIndex], ids(local.scope), ids(local.matches)], [["a"], ["现代"], ["甲"], ["a"], ["a"]]);
  local.tab = "无收益区";
  assert.deepEqual(ids(local.matches), ["b"]);
  local.tab = "收藏";
  local.savedSearch = "";
  assert.deepEqual(ids(local.scope), ["b"], "自己收藏的照常看得到");

  // 从这里点作者，进主页先看 TA 的无收益区；收益区的卡照旧。
  app.author({ uploader_user_id: 7, user: "拂柳", review_status: "unreviewed" });
  assert.deepEqual([app.tab, app.zone, asked(app).zone, asked(app).author, location.hash], ["探索", "unreviewed", "unreviewed", "7", "#author/7"]);
  app.author({ uploader_user_id: 7, user: "拂柳", review_status: "approved" });
  assert.equal(asked(app).zone, undefined);
  app.go("探索");
  app.channel("现代");
  assert.deepEqual([app.tab, asked(app).zone, asked(app).genre], ["探索", undefined, "现代"]);
});

// 审核插件看到页面请求了哪张卡的详情，就当作打开了那张卡。列表里提前取，鼠标一经过插件就会弹出来。
test("鼠标经过、按下，或滚动时卡片从鼠标下面过，都不取卡片详情，点开才取", async () => {
  const { api, ctx, mounted, documentEvents } = page("/?v=5#home");
  await mounted;
  vm.runInContext(readFileSync(join(__dirname, "../public/square-reader.js"), "utf8"), ctx);
  const asked = [];
  api.getCard = async id => { asked.push(id); return { id }; };
  ctx.setTimeout = run => { run(); return 1; };
  const card = { dataset: { id: "story" }, closest: () => card };
  for (const type of ["pointerover", "pointermove", "mouseover", "mousemove", "pointerdown", "mousedown"])
    for (const listener of documentEvents[type] || [])
      listener({ type, target: card, button: 0, pointerType: "mouse" });
  assert.deepEqual(asked, []);
  await vm.runInContext("openDetail", ctx)("story").promise;
  assert.deepEqual(asked, ["story"]);
});
