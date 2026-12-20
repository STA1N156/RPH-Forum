const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const read = (file) => readFileSync(join(__dirname, "../public", file), "utf8");
const index = read("index.html");
const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
const [prepare, adopt, reader] = vm.runInNewContext(
  ["card-list-copy.js", "square-catalog.js", "square-remote.js", "square-reader.js"].map(read).join("\n")
    + "\n[prepareCatalog, remoteMixin.methods.adopt, SquareReader]",
);
const card = { id: "work", name: "月影", is_featured: 1, review_status: "approved" };

// 编译页面实际使用的模板片段，逐个检查角标的数量和内容。
function badges(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  const render = Vue.compile(source.slice(from, to + end.length), {
    decodeEntities: (s) => s, isCustomElement: (tag) => tag === "ico" || tag === "square-stats", hoistStatic: false,
  });
  return (state) => {
    const labels = [];
    function visit(node) {
      if (node?.props?.class?.split(" ").includes("wx-featured")) labels.push(node.children);
      if (Array.isArray(node?.children)) node.children.forEach(visit);
    }
    visit(render(state, []));
    return labels;
  };
}

test("精选由服务端标记决定，普通标签和榜单位置不算，无收益区不显示", () => {
  const cards = prepare([card, { ...card, is_featured: 0, tags: ["精选"], feedRanks: { featured: 1 } },
    { ...card, review_status: "unreviewed" }, { ...card, is_featured: undefined }]);
  assert.deepEqual(Array.from(cards, (c) => c.featured), [true, false, false, false]);
  assert.equal(cards[0].labels.includes("精选"), false);
  const app = { byId: new Map([[card.id, cards[0]]]) };
  for (const flag of [0, 1]) {
    const [row] = adopt.call(app, [{ ...card, is_featured: flag }]);
    assert.equal(row, cards[0]);
    assert.equal(row.featured, !!flag);
  }
});

test("作品有图和无图都只显示一次精选，抽一张和多张共用同一标记", () => {
  assert.match(index, /<square-work v-for="c in col"/);
  const { single, results } = require("./work-card-render.cjs");
  const featured = nodes => nodes.filter(n => n.props?.class?.split(" ").includes("wx-featured")).map(n => n.text);
  const [work, plain] = prepare([card, { ...card, id: "plain", is_featured: 0 }]);
  for (const images of [true, false]) {
    const ctx = { images, summary:true, $cover:c=>c.cover };
    const drawState = { ...ctx, clearRecord() {}, draws:1, currentResult:true, cheer:"", empty:false, drawing:false };
    assert.deepEqual(featured(single({ images, card:work })), ["精选"]);
    assert.deepEqual(featured(single({ images, card:plain })), []);
    assert.deepEqual(featured(results({ ...drawState, result:[work] })), ["精选"]);
    assert.deepEqual(featured(results({ ...drawState, result:[plain, work] })), ["精选"]);
  }
});

test("详情没有普通标签也能显示精选，详情响应可以纠正旧列表的标记", () => {
  const keywords = badges(reader.template, '<div v-if="detailLabels.length', '</div>');
  const [work] = prepare([card]);
  for (const [data, expected] of [
    [null, ["精选"]],
    [{ metrics: { ...card, is_featured: 0 } }, []],
    [{ metrics: { ...card, review_status: "unreviewed" } }, []],
    [{ metrics: card }, ["精选"]],
  ]) {
    const metrics = reader.computed.metrics.call({ card: work, data });
    const featured = reader.computed.featured.call({ metrics });
    for (const desktop of [true, false])
      assert.deepEqual(keywords({ card: work, detailLabels: work.labels, featured, expanded: false, desktop }), expected);
  }
});

test("精选作者头衔按当前主页的精选总数显示，包含仅有模板的作者", () => {
  const title = badges(index, '<h1>{{writer.user}}', '</h1>');
  const writer = { id: 3, user: "薄荷" };
  const info = { id: 3, featured_count: 1, card_count: 0, template_count: 1 };
  for (const ownPage of [true, false]) {
    const ctx = { ownPage, writer, writerRole: "author" };
    assert.deepEqual(title({ ...ctx, writerInfo: info }), ["精选作者"]);
    assert.deepEqual(title({ ...ctx, writerInfo: { ...info, featured_count: 0 } }), []);
    assert.deepEqual(title({ ...ctx, writerInfo: { ...info, id: 4 } }), []);
    assert.deepEqual(title({ ...ctx, writerInfo: null }), []);
  }
});

test("广场保留表情标签，作者待审稿可改标签或清空，公开列表不变", () => {
  const [work] = prepare([{ ...card, tags:["旅行", "🌊", "⚓️", "🇨🇳", "加群12345678", "!!!"] }]);
  const labels = data => [...reader.computed.detailLabels.call({ card: work, data })];
  assert.deepEqual(labels(null), ["旅行", "🌊", "⚓️", "🇨🇳"]);
  const revision = { pending_revision:{status:"pending"}, creator_notes:"#夜航#🌃" };
  assert.deepEqual(labels(revision), ["夜航", "🌃"]);
  assert.deepEqual(labels({...revision, creator_notes:""}), []);
  assert.deepEqual([...work.labels], ["旅行", "🌊", "⚓️", "🇨🇳"]);
  work._r18 = true;
  assert.deepEqual(labels(revision), []);
});
