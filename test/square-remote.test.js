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
    URLSearchParams,
    SquareAPI: { rules: { params }, token: () => token },
    sessionStorage: { getItem: () => null, setItem: () => {} },
  };
  ctx.window = ctx;
  load("square-remote.js", ctx);
  load("square-notice.js", ctx);
  const mixin = vm.runInContext("remoteMixin", vm.createContext(ctx));
  return { methods: mixin.methods, build: mixin.buildSpec, sortFromLink: mixin.sortFromLink, hasTag: mixin.hasTag, R18: vm.runInContext("SquareR18", ctx) };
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
