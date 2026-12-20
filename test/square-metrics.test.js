const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

function setup() {
  const components = {}, api = {};
  const ctx = vm.createContext({
    window: {}, AbortController, SquareAPI: api,
    Vue: { createApp: () => ({
      config: { globalProperties: {} }, mount() {}, directive() {}, component(name, def) { components[name] = def; },
    }) },
    sectionsMixin: {}, hubMixin: {}, readingMixin: {}, remoteMixin: {}, noticeMixin: {},
    SquareDraw: {}, SquareDiscussion: {},
  });
  for (const file of ["square-catalog.js", "square-reader.js", "square.js"]) {
    vm.runInContext(readFileSync(join(__dirname, "../public", file), "utf8"), ctx, { filename: file });
  }
  const reader = components["square-reader"];
  const card = { id: "work", review_status: "approved", views_count: 11, downloads_count: 3,
    comment_count: 2, comment_heat_count: 2, favorite_count: 4 };
  const page = { ...reader.data(), ...reader.methods, card, $emit() {}, $nextTick() {} };
  for (const [name, get] of Object.entries(reader.computed)) Object.defineProperty(page, name, { get });
  const stats = components["square-stats"];
  const list = (row = card) => stats.computed.entries.call({ card: row });
  return { ctx, api, page, card, list };
}

test("卡面沿用原热度，收藏不加分，服务端热度和计入热度的评论数优先", () => {
  const { card, list, ctx } = setup();
  assert.deepEqual(Array.from(list(), ([, name, value]) => [name, value]),
    [["热度", 23], ["评论", 2], ["收藏", 4]]);
  assert.equal(ctx.cardHeat({ ...card, favorite_count: 99, comment_count: 10 }), 23);
  assert.equal(ctx.cardHeat({ ...card, comment_heat_count: null, comment_count: 3 }), 25);
  assert.equal(ctx.cardHeat({ ...card, heat_score: 0 }), 0);
  assert.equal(ctx.formatCardMetric(12345), "1.2万");
  assert.equal(ctx.formatCardMetric(100000000), "1亿");
});

test("缺失的统计留空，真正的零照常显示", () => {
  const { page, list } = setup();
  page.card = { id: "sample", comment_count: 0 };
  assert.equal(list({}).length, 0);
  for (const rows of [list(page.card), page.visibleStats]) {
    assert.equal(rows.length, 1);
    assert.equal(rows[0][1], "评论");
    assert.equal(rows[0][2], 0);
  }
  assert.equal(list({ review_status: "unreviewed", favorite_count: 0 }).length, 0);
});

test("详情、卡面共用浏览、评论、下载回执，慢详情不会覆盖新评论", async () => {
  const { page, api, card, list } = setup();
  const pending = Promise.withResolvers();
  const metrics = { ...card, heat_score: 23 };
  api.getCard = () => pending.promise;
  api.api = async () => ({ views_count: 12 });
  const loading = page.load();
  page.syncMetrics({ comment_count: 3, comment_heat_count: 3 });
  pending.resolve({ metrics });
  await loading;
  assert.equal(list()[0][2], 26);
  assert.equal(page.visibleStats[0][2], 26);
  assert.equal(page.visibleStats[1][2], 3);
  page.syncMetrics({ downloads_count: 4 });
  assert.equal(list()[0][2], 28);
  assert.equal(page.visibleStats[0][2], 28);
  page.syncMetrics({ comment_count: 1, comment_heat_count: 1 });
  assert.equal(list()[0][2], 24);
  assert.equal(page.visibleStats[0][2], 24);
});

test("重新加载评论只更新条数，保留调整过的热度和计入热度的评论数", () => {
  const { page, card, list } = setup();
  delete card.downloads_count;
  page.data = { metrics: { ...card } };
  page.syncMetrics({ comment_count: 12, comment_heat_count: 4, heat_score: 27 });
  page.syncComments(13);
  for (const item of [card, page.metrics]) {
    assert.equal(item.comment_count, 13);
    assert.equal(item.comment_heat_count, 4);
    assert.equal(item.heat_score, 27);
  }
  assert.equal(list()[0][2], 27);
  assert.equal(page.visibleStats[0][2], 27);
});
