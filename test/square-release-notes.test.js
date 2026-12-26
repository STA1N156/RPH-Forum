const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const source = ["square-discovery", "square-hub", "square-catalog", "square-sections",
  "square-remote", "square-notice"].map(name =>
  readFileSync(join(__dirname, "..", "public", name + ".js"), "utf8")).join("\n;");
const short = "她在海边等一封很久以前的信。";
const note = { version: "V1.4", text: "补上来信和回信两段开场。" };
const row = (id, update, options = {}) => ({
  id, name: "来信", review_status: "approved", created_at: "2026-10-11",
  list_copy: { excerpt: update ? short + "这是仅更新栏携带的长摘要。" : short, update },
  ...options,
});

function page(serve, { lab = false, signedIn = false } = {}) {
  const requests = [];
  const ctx = vm.createContext({
    URL, URLSearchParams, location: new URL(lab ? "http://localhost/" : "https://example.invalid/"),
    Vue: { reactive: value => value }, addEventListener() {},
    localStorage: { getItem: key => key === "user_token" && signedIn ? "demo" : null },
    fetch: async url => {
      const path = new URL(url, ctx.location);
      requests.push(path);
      const sorts = path.searchParams.get("sorts")?.split(",");
      const rows = sorts ? Object.fromEntries(await Promise.all(sorts.map(async key => [key, await serve(key, path)])))
        : await serve(path.searchParams.get("sort"), path);
      return { ok: true, json: async () => rows };
    },
  });
  ctx.window = ctx.parent = ctx;
  vm.runInContext(source, ctx);
  const [api, shelves, remote, gate] = vm.runInContext(
    "[SquareAPI, sectionsMixin, remoteMixin, SquareR18]", ctx);
  const app = {
    width: 390, cards: [], r18ok: false, catalogVersion: 1, partitionScope: "",
    ...shelves.data(), ...shelves.methods, ...remote.methods,
    get byId() { return new Map(this.cards.map(card => [card.id, card])); },
  };
  for (const [name, get] of Object.entries(shelves.computed))
    Object.defineProperty(app, name, { get });
  async function load(stream = true) {
    const rows = await api.catalog(stream ? (key, list) => {
      if (list) app.mergeCatalog(list);
      else app.failedShelves.push(key);
    } : undefined, app.partitionScope);
    if (rows.length) app.mergeCatalog(rows);
  }
  return { app, requests, gate, load };
}

test("最近更新单独请求长摘要，分批和整批合并都保留短简介及唯一卡片", async () => {
  for (const stream of [true, false]) for (const last of ["newest", "releases"]) {
    const { app, requests, load } = page(async key => {
      if (key === last) await new Promise(resolve => setImmediate(resolve));
      if (key === "newest") return [row("a")];
      if (key === "releases") return [row("b"), row("a", note)];
      return [];
    });
    app.partitionScope = "audiences=female";
    await load(stream);
    // 首屏两栏各取各的，下面四栏合成一次。
    assert.deepEqual(requests.map(r => r.pathname).sort(), ["/api/card-shelves", "/api/cards", "/api/cards"]);
    for (const { searchParams: p } of requests) {
      assert.equal(p.get("excerpt"), p.get("sort") === "releases" ? "expanded" : null);
      assert.equal(p.get("limit"), "42");
      assert.equal(p.get("audiences"), "female");
      assert.equal(p.get("exclude_r18"), "1");
    }
    const { newest, releases } = app.highlights;
    assert.equal(app.cards.length, 2);
    assert.equal(newest[0], releases[1]);
    assert.equal(newest[0].text, short);
    assert.equal(newest[0].rawText, short);
    assert.deepEqual(releases[1].releaseUpdate, note);
    assert.ok(!releases[0].releaseUpdate);
    assert.equal(releases[0].text, short);
  }
});

test("最近更新重试可补回、替换和清除更新，重试其他栏或重新进入不串文案", async () => {
  let entries;
  const { app, requests, load } = page(key => {
    if (key === "newest") return [row("a")];
    if (key !== "releases") return [];
    if (!entries) throw Error("暂时无法加载");
    return entries;
  });
  await load();
  assert.deepEqual(Array.from(app.failedShelves), ["releases"]);
  entries = [row("a", note), row("b", note)];
  await app.retryShelf("releases");
  assert.equal(requests.at(-1).searchParams.get("excerpt"), "expanded");
  assert.equal(app.failedShelves.length, 0);
  const [a, b] = app.highlights.releases;
  await app.retryShelf("newest");
  assert.deepEqual(a.releaseUpdate, note);
  assert.deepEqual(b.releaseUpdate, note);
  assert.equal(a.text, short);
  const latest = { version: "", text: "新加了雨天的开场。" };
  entries = [row("a", latest)];
  await app.retryShelf("releases");
  assert.deepEqual(a.releaseUpdate, latest);
  assert.ok(!b.releaseUpdate);
  for (const c of app.cards) delete c.feedRanks;
  assert.ok(!a.releaseUpdate);
  entries = [row("a")];
  await load();
  assert.equal(app.highlights.releases[0], a);
  assert.ok(!a.releaseUpdate);
  assert.equal(a.text, short);
});

test("先从探索进入的卡片继续使用短简介，更新排位不变也会刷新说明", async () => {
  let update = note;
  const { app, load } = page(key => key === "releases" ? [row("a", update)] : []);
  const Vue = vm.runInNewContext(readFileSync(join(__dirname, "../public/vue.global.js"), "utf8") + "\nVue");
  app.cards = Vue.reactive([]);
  app.adopt([row("a")]);
  const initial = app.cards[0];
  const text = Vue.computed(() => app.highlights.releases[0]?.releaseUpdate?.text);
  await load();
  assert.equal(text.value, note.text);
  update = { version: "V1.5", text: "增加寄给未来的明信片。" };
  await load();
  assert.equal(text.value, update.text);
  assert.equal(initial, app.highlights.releases[0]);
  assert.equal(initial.text, short);
});

test("未确认分级时更新文字和短简介均不可见，确认、重试与再次遮挡都跟随原卡", async () => {
  const { app, gate, load } = page(async key => {
    if (key === "newest") await new Promise(resolve => setImmediate(resolve));
    if (key === "newest" || key === "releases")
      return [row("a", key === "releases" ? note : undefined, { is_r18: true })];
    return [];
  }, { signedIn: true });
  await load();
  const [card] = app.highlights.releases;
  assert.ok(!card.releaseUpdate);
  assert.notEqual(card.text, short);
  await app.retryShelf("releases");
  assert.ok(!card.releaseUpdate);
  gate.unlock(card);
  assert.deepEqual(card.releaseUpdate, note);
  assert.equal(card.text, short);
  gate.lock(card);
  assert.ok(!card.releaseUpdate);
});

test("本地快照直接显示已有更新，沿用原有请求", async () => {
  const { app, requests, load } = page((sort, url) => {
    if (url.pathname === "/lab/info") return { isolated: true };
    if (url.pathname === "/samples/cards.json")
      return [row("00000000-0000-4000-8000-000000000101", note, { feedRanks: { releases: 1 } })];
    return [];
  }, { lab: true });
  await load();
  assert.equal(requests.length, 3);
  assert.deepEqual(app.highlights.releases[0].releaseUpdate, note);
});

test("先从旧收藏拿到缺文案的卡，后续结果补齐两段文字，分级遮挡保持到解锁", () => {
  const {app,gate} = page(() => []);
  const first = row("a", null, { is_r18:true, list_copy:null });
  const [saved] = app.adopt([first]);
  const list_copy = { has_note:true, excerpt:"作者的备注", intro:"独立的简介", tags:["钓鱼"] };
  const [after] = app.adopt([{ ...first, list_copy }]);
  assert.equal(saved, after);
  assert.equal(app.cards.length, 1);
  assert.notEqual(saved.text, list_copy.excerpt);
  gate.unlock(saved);
  assert.equal(saved.list_copy.intro, list_copy.intro);
  assert.equal(saved.text, list_copy.excerpt);
  assert.ok(saved.labels.includes("钓鱼"));
});

test("先载入的卡保留作者头像，后续明确删除才回到首字", () => {
  const { app } = page(() => []);
  const [c] = app.adopt([row("a",null,{ uploader_avatar_at:"v1" })]);
  app.adopt([row("a")]);
  assert.equal(c.uploader_avatar_at, "v1");
  app.adopt([row("a",null,{ uploader_avatar_at:"v2" })]);
  assert.equal(c.uploader_avatar_at, "v2");
  app.adopt([row("a",null,{ uploader_avatar_at:null })]);
  assert.equal(c.uploader_avatar_at, null);
});
