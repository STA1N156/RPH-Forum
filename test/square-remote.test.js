const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const root = join(__dirname, "..", "public");
const load = (name, ctx) => vm.runInNewContext(readFileSync(join(root, name), "utf8"), ctx);

// 探索页把视图换成一次服务端查询。这里只检查查询本身和本机补筛，不发请求。
function setup({ token = "", blocks = {} } = {}) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(blocks)) params.set(k, JSON.stringify(v));
  const ctx = {
    URLSearchParams, AbortController, setTimeout, clearTimeout,
    SquareAPI: { rules: { params }, token: () => token },
    sessionStorage: { getItem: () => null, setItem: () => {} },
  };
  ctx.window = ctx;
  load("square-remote.js", ctx);
  load("square-sections.js", ctx);
  load("square-notice.js", ctx);
  const mixin = vm.runInContext("remoteMixin", vm.createContext(ctx));
  return { methods: mixin.methods, build: mixin.buildSpec, sortFromLink: mixin.sortFromLink, hasTag: mixin.hasTag, R18: vm.runInContext("SquareR18", ctx),
    mixin, sections: vm.runInContext("sectionsMixin", ctx), api: ctx.SquareAPI };
}
const view = (over = {}) => ({
  feed: "",
  query: "",
  genre: "",
  writer: null,
  zone: "",
  sort: "综合排序",
  filters: { tags: [], exclude: "", ui: false, min: 0, any: false, hideAuthors: [], hideTags: [], unseen: false },
  ...over,
});
const env = { seed: 42, snapshot: { rv: "v1", seen: "AQ", base: "0", opened: "", last: "" } };
const card = (over = {}) => ({ id: "x", g: "其他", labels: [], tags: [], hay: "", user: "u", review_status: "approved", ...over });

test("全选沿用原请求，分区组合进入服务端分页、随机种子和缓存键", () => {
  const { build } = setup({ token: "member" });
  const all = { ratings: ["ordinary", "r18"], audiences: ["male", "female", "general"] };
  assert.equal(build(view({filters: all}), env).key, build(view(), env).key);
  const filters = { ratings: ["r18"], audiences: ["male", "female"] };
  const subset = build(view({filters}), env);
  assert.equal(subset.exact, true);
  assert.notEqual(subset.key, build(view(), env).key);
  const p = new URLSearchParams(subset.params);
  assert.equal(p.get("audiences"), "male,female");
  assert.equal(p.get("only_r18"), "1");
  assert.equal(p.has("exclude_r18"), false);
  assert.equal(p.get("seed"), "42");
  const guest = setup().build(view({filters}), env);
  assert.equal(new URLSearchParams(guest.params).get("exclude_r18"), "1");
  const work = build(view({ query: "海", genre: "现代", filters: { ratings: ["ordinary"], audiences: ["general"] } }), env);
  const q = new URLSearchParams(work.params);
  assert.deepEqual(["exclude_r18", "audiences", "genre", "q"].map(k => q.get(k)), ["1", "general", "现代", "海"]);
  assert.equal(q.has("only_r18"), false);
});

test("同一关键词换分区，过期的搜索候选不会覆盖新作品", async () => {
  const { mixin, methods, api } = setup({ token: "member" });
  const app = { term: "海", filters: { audiences: ["male"], ratings: ["ordinary"] }, adopt: rows => rows };
  Object.defineProperty(app, "suggestionKey", { get: mixin.computed.suggestionKey });
  const late = Promise.withResolvers();
  const calls = [];
  api.authors = async () => [];
  api.page = async path => {
    const p = new URL(path, "https://example.invalid").searchParams;
    calls.push([p.get("audiences"), p.get("exclude_r18")]);
    return calls.length === 1 ? late.promise : { items: [card({ id: "new" })] };
  };
  const old = methods.loadSuggestions.call(app, "海");
  app.filters.audiences = ["female"];
  await methods.loadSuggestions.call(app, "海");
  late.resolve({ items: [card({ id: "old" })] });
  await old;
  assert.deepEqual(calls, [["male","1"], ["female","1"]]);
  assert.equal(app.suggestWorks[0].id, "new");
});

test("在无收益区里输入，候选作品也来自这个区", async () => {
  const { mixin, methods, api } = setup();
  const asked = [];
  api.authors = async () => [];
  api.page = async path => { asked.push(new URL(path, "https://example.invalid").searchParams.get("zone")); return { items: [card({ id: "a" }), card({ id: "b", review_status: "unreviewed" })] }; };
  for (const [tab, ids] of [["探索", ["a"]], ["无收益区", ["b"]]]) {
    const app = { tab, term: "海", filters: {}, adopt: rows => rows };
    Object.defineProperty(app, "suggestionKey", { get: mixin.computed.suggestionKey });
    await methods.loadSuggestions.call(app, "海");
    assert.deepEqual(app.suggestWorks.map(c => c.id), ids, tab);
  }
  assert.deepEqual(asked, [null, "unreviewed"]);
});

test("筛选估数丢弃慢响应，空组选项不再发请求", async () => {
  const { methods, api } = setup({ token: "member" });
  const app = { tab: "探索", catalogTab: true, modal: "高级筛选", panel: { open: true }, draftReady: true, view, p: {history: []},
    draft: { audiences: ["female"] }, exploreSeed: 42 };
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  api.page = path => { started.resolve(path); return pending.promise; };
  methods.countDraft.call(app);
  assert.match(await started.promise, /audiences=female/);
  app.draftReady = false;
  methods.countDraft.call(app);
  pending.resolve({ total: 7 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.draftTotal, null);
});

function rankingList(token = "") {
  const { mixin, sections, api } = setup({ token, blocks: { blocked_authors: [7] } });
  const app = {
    ...sections.data(), ...mixin.data(), ...mixin.methods, ...view(),
    tab: "排行榜", ranking: "daily", batch: 24, page: 1, end: 1, cards: [], p: { flow: false },
    adopt: rows => rows,
  };
  for (const m of [mixin, sections])
    for (const [k, get] of Object.entries(m.computed)) Object.defineProperty(app, k, { get });
  const calls = [];
  api.page = (path, signal) => {
    const p = new URL(path, "https://example.invalid").searchParams;
    const request = Promise.withResolvers();
    calls.push({ p, signal, ...request });
    return request.promise;
  };
  return { app, calls };
}

test("分页榜、随机推荐、抽卡候选及回填共用全局分区，旧推荐迟到不回填", async () => {
  const { app, calls } = rankingList("member");
  app.partitions = { audiences: ["female", "general"], ratings: ["r18"] };
  for (const key of ["hot", "favorites"]) {
    app.ranking = key;
    const p = new URLSearchParams(app.remoteSpec.params);
    assert.equal(p.get("audiences"), "female,general");
    assert.equal(p.get("only_r18"), "1");
  }
  const range = { include: [], exclude: [] }, ctl = new AbortController();
  const pending = [app.loadRecHome(), app.drawPool(range, ctl.signal), app.drawFetch(range, ["a"], ctl.signal)];
  assert.deepEqual(calls.map(c => c.p.get("sort")), ["random", "draw", "draw"]);
  assert.equal(calls[1].p.get("ids_only"), "1");
  assert.deepEqual(JSON.parse(calls[2].p.get("draw_ids")), ["a"]);
  app.recHome = { items: [], busy: false, error: "" };
  for (const { p, resolve } of calls) {
    assert.equal(p.get("audiences"), "female,general");
    assert.equal(p.get("only_r18"), "1");
    assert.equal(p.get("exclude_r18"), null);
    resolve({ items: [card({id:"a"})] });
  }
  await Promise.all(pending);
  assert.equal(app.recHome.items.length, 0);
  assert.equal(app.exploreLinked, false);
});

test("周期榜复用首页；总榜和收藏最多按需分页、保留服务端顺序和名次", async () => {
  const { app, calls } = rankingList();
  for (const key of app.homeCharts) {
    app.ranking = key;
    app.remoteReset();
    assert.equal(app.remoteSpec, null);
  }
  assert.equal(calls.length, 0);
  Object.assign(app, { ranking: "favorites", writer: { id: 12 }, zone: "unreviewed", query: "旧条件" });
  app.remoteReset();
  app.remoteReset();
  assert.equal(calls.length, 1);
  const { p } = calls[0];
  for (const [key, value] of Object.entries({
    ranking: "1", view: "list", zone: "reviewed", sort: "favorites", blocked_authors: "[7]", exclude_r18: "1",
    limit: "48", offset: "0", author: null, q: null, shelf: null,
  })) assert.equal(p.get(key), value, key);
  const rows = Array.from({ length: 51 }, (_, i) => card({ id: "fav" + (i + 1), favorite_count: 100 - i }));
  calls[0].resolve({ total: rows.length, items: rows.slice(0, 48) });
  await app.remoteBusy;
  assert.equal(app.remotePages, 3);
  assert.equal(app.boardRows.length, 24);
  app.page = 2;
  assert.equal(app.boardOffset, 24);
  assert.equal(app.boardRows[0].id, "fav25");
  const load = app.remoteLoad(app.needRows);
  assert.equal(calls[1].p.get("offset"), "48");
  calls[1].resolve({ total: rows.length, items: rows.slice(48) });
  await load;
  app.page = 3;
  assert.deepEqual(Array.from(app.boardRows, c => c.id), ["fav49", "fav50", "fav51"]);
  app.p.flow = true;
  app.end = 3;
  assert.equal(app.boardOffset, 0);
  assert.deepEqual(Array.from(app.boardRows, c => c.id), rows.map(c => c.id));
});

test("收藏榜用本次排名的收藏数，首页旧快照晚到也不能改回去", async () => {
  const { methods } = setup();
  const known = card({ favorite_count: 21 });
  const app = { byId: new Map([[known.id, known]]), pagedRanking: true, remote: { items: [] }, r18ok: true };
  app.remote.items = methods.adopt.call(app, [card({ favorite_count: 0 })], true);
  assert.equal(app.remote.items[0].favorite_count, 0);
  methods.mergeCatalog.call(app, [card({ favorite_count: 21 })]);
  assert.equal(known.favorite_count, 0);
});

test("快速切榜会取消旧榜，失败能原地重试，切回不重复拉取已完成的榜单", async () => {
  const { app, calls } = rankingList("t");
  app.ranking = "hot";
  app.remoteReset();
  const slow = app.remoteBusy;
  assert.equal(calls[0].p.get("sort"), "hot");
  assert.equal(calls[0].p.has("exclude_r18"), false);
  app.ranking = "favorites";
  app.remoteReset();
  assert.equal(calls[0].signal.aborted, true);
  calls[1].reject(Error("超时"));
  await app.remoteBusy;
  assert.equal(app.remote.error, "超时");
  app.remoteRetry();
  assert.equal(calls[2].p.get("sort"), "favorites");
  calls[2].resolve({ total: 2, items: [card(), card({ id: "hidden", review_status: "pending" })] });
  await app.remoteBusy;
  calls[0].resolve({ total: 1, items: [card({ id: "old" })] });
  await slow;
  assert.deepEqual(Array.from(app.boardRows, c => c.id), ["x"]);
  app.ranking = "weekly";
  app.remoteReset();
  app.ranking = "favorites";
  app.remoteReset();
  assert.equal(calls.length, 3);
  assert.equal(app.boardRows[0].id, "x");
});

test("the default explore list follows the recommendation rules with the session seed", () => {
  const { build } = setup();
  const spec = build(view(), env);
  const p = new URLSearchParams(spec.params);
  assert.equal(p.get("sort"), "random");
  assert.equal(p.get("seed"), "42");
  assert.equal(p.get("rv"), "v1");
  assert.equal(p.get("exclude_r18"), "1", "guests never see R18");
  assert.equal(spec.exact, true);
});

test("不看已浏览的探索返回后排除新足迹，保留原分页游标，普通列表不受影响", () => {
  const { build, methods } = setup();
  for (const unseen of [true, false]) {
    const filters = { ...view().filters, unseen };
    const remoteSpec = build(view({filters}), { ...env, history: ["a"] });
    const remote = { key: remoteSpec.key, items: [card({id:"a"}), card({id:"b"})], offset: 48, dropped: 0 };
    methods.remoteReset.call({ filters, remoteSpec, remote });
    assert.deepEqual(remote.items.map(c => c.id), unseen ? ["b"] : ["a", "b"]);
    assert.equal(remote.offset, 48);
    assert.equal(remote.dropped, unseen ? 1 : 0);
  }
});

test("legacy sorting links keep their server order in the new catalog", () => {
  const { build, sortFromLink } = setup();
  for (const key of ["newest", "updated", "hot", "latest", "daily", "weekly", "monthly", "favorites", "releases"]) {
    assert.equal(new URLSearchParams(build(view({ sort: sortFromLink(key) }), env).params).get("sort"), key);
  }
  assert.equal(sortFromLink("unknown"), undefined);
});

test("signed-in viewers ask without the R18 exclusion, as in the original plaza", () => {
  const { build } = setup({ token: "t" });
  assert.equal(new URLSearchParams(build(view(), env).params).has("exclude_r18"), false);
});

test("exact tags, including those named like a channel, are distinct from genre links", () => {
  const { build } = setup();
  const tag = new URLSearchParams(build(view({ filters: { ...view().filters, tags: ["纯爱"] } }), env).params);
  assert.equal(tag.get("tag"), "纯爱");
  assert.equal(tag.get("sort"), "newest");
  const sameName = new URLSearchParams(build(view({ filters: { ...view().filters, tags: ["现代"] } }), env).params);
  assert.equal(sameName.get("tag"), "现代");
  assert.equal(sameName.has("genre"), false);
  const genre = new URLSearchParams(build(view({ genre: "现代" }), env).params);
  assert.equal(genre.get("genre"), "现代");
  assert.equal(genre.has("tag"), false);
  const search = build(view({ query: " 修仙 " }), env);
  const q = new URLSearchParams(search.params);
  assert.equal(q.get("q"), "修仙");
  assert.equal(q.get("search_scope"), "work");
  assert.equal(q.get("sort"), "newest");
  assert.equal(search.exact, true);
});

test("any of several tags is filtered here and the total is no longer exact", () => {
  const { build } = setup();
  const spec = build(view({ filters: { ...view().filters, tags: ["纯爱", "群像"], any: true } }), env);
  assert.equal(new URLSearchParams(spec.params).has("tag"), false);
  assert.equal(spec.exact, false);
  assert.equal(spec.keep(card({ labels: ["群像"] })), true);
  assert.equal(spec.keep(card({ labels: ["悬疑"] })), false);
});

test("the 其他 channel is filtered here and never shares a list with the plain explore view", () => {
  const { build } = setup();
  const plain = build(view(), env);
  const other = build(view({ genre: "其他" }), env);
  assert.notEqual(other.key, plain.key);
  assert.equal(other.exact, false);
  assert.equal(other.keep(card({ g: "其他" })), true);
  assert.equal(other.keep(card({ g: "现代" })), false);
});

test("hidden authors and tags join the long-term blocks; unpublished works stay out", () => {
  const { build } = setup({ blocks: { blocked_authors: [7] } });
  const spec = build(
    view({ filters: { ...view().filters, hideAuthors: [{ id: 9, user: "b" }], hideTags: ["ntr"] } }),
    env,
  );
  const p = new URLSearchParams(spec.params);
  assert.deepEqual(JSON.parse(p.get("blocked_authors")), [7, 9]);
  assert.deepEqual(JSON.parse(p.get("blocked")), ["ntr"]);
  assert.equal(spec.keep(card({ review_status: "pending" })), false);
  assert.equal(spec.keep(card({ tags: ["NTR"] })), false);
});

test("the no-revenue zone of an author's own page lists only unreviewed works", () => {
  const { build } = setup({ token: "t" });
  const spec = build(view({ writer: { id: 5, user: "me" }, zone: "unreviewed" }), env);
  const p = new URLSearchParams(spec.params);
  assert.equal(p.get("zone"), "unreviewed");
  assert.equal(p.get("author"), "5");
  assert.equal(spec.keep(card({ review_status: "unreviewed" })), true);
  assert.equal(spec.keep(card({ review_status: "approved" })), false);
});

test("an R18 work stays covered until the viewer confirms, then gets its own cover back", () => {
  const { R18 } = setup();
  const c = { is_r18: true, cover: "/a.webp", name: "真名", text: "简介" };
  R18.lock(c);
  assert.equal(c.cover, R18.cover);
  assert.notEqual(c.name, "真名");
  R18.lock(c);
  R18.unlock(c);
  assert.deepEqual([c.cover, c.name, c.text], ["/a.webp", "真名", "简介"]);
  const plain = { is_r18: false, cover: "/b.webp", name: "n" };
  R18.lock(plain);
  assert.equal(plain.cover, "/b.webp");
});

test("reply navigation yields to manual scrolling or a replacement reader", async () => {
  const actions = [];
  let scheduled;
  const ctx = { setTimeout(fn) { scheduled = fn; } };
  ctx.window = ctx;
  load("square-notice.js", ctx);
  const methods = vm.runInContext("noticeMixin.methods", vm.createContext(ctx));
  const item = { id: "test-item" };
  const view = {
    byId: new Map([[item.id, item]]), modal: "消息", panel: { open: true, close() {} },
    ensureCards() {}, $nextTick() {}, readGroup() {}, item, detailOpen: true, $refs: {},
  };
  for (const scenario of ["open", "detached", "replaced"]) {
    view.$refs.reader = { select(name) { actions.push(name); } };
    await methods.openCardById.call(view, item.id, true);
    if (scenario === "detached") view.$refs.reader.detached = true;
    if (scenario === "replaced") view.$refs.reader = { ...view.$refs.reader };
    scheduled();
  }
  assert.deepEqual(actions, ["评论"]);
});

test("探索最近更新的第二页也取更新说明，切换排序时隔离，返回时恢复", async () => {
  const {app, calls} = rankingList();
  Object.assign(app, {tab:"探索", feed:"releases", view() { return view({feed:this.feed}); }});
  app.remoteReset();
  assert.equal(calls[0].p.get("excerpt"), "expanded");
  const items = Array.from({length:48}, (_,i)=>card({id:"first"+i}));
  calls[0].resolve({items, total:49});
  await app.remoteBusy;
  const loading = app.remoteLoad(49);
  const update = { text:"第二页的更新" };
  assert.equal(calls[1].p.get("offset"), "48");
  assert.equal(calls[1].p.get("excerpt"), "expanded");
  calls[1].resolve({items:[card({id:"last",list_copy:{update}})], total:49});
  await loading;
  assert.equal(app.remote.updates.get("last"), update);
  app.feed = "newest";
  app.remoteReset();
  assert.equal(calls[2].p.has("excerpt"),false);
  calls[2].resolve({items:[card({id:"last"})], total:1});
  await app.remoteBusy;
  assert.equal(app.remote.updates.size,0);
  app.feed = "releases";
  app.remoteReset();
  assert.equal(app.remote.updates.get("last"), update);
  assert.equal(calls.length,3);
});
