const test = require("node:test");
const assert = require("node:assert/strict");
const { definitions, single } = require("./work-card-render.cjs");

function setup() {
  const { components, api, ctx } = definitions();
  const reader = components["square-reader"];
  const card = { id: "work", review_status: "approved", views_count: 11, downloads_count: 3,
    comment_count: 2, comment_heat_count: 2, favorite_count: 4 };
  const page = { ...reader.data(), ...reader.methods, card, $emit() {}, $nextTick() {} };
  for (const [name, get] of Object.entries(reader.computed)) Object.defineProperty(page, name, { get });
  const stats = components["square-stats"];
  const list = (row = card) => stats.computed.entries.call({ card: row });
  return { ctx, api, page, card, list, components };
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

test("卡面标签独立筛选，备注和简介都直接进同一张卡", () => {
  const { components } = setup();
  const def = components["square-note"];
  const card = { id:"one", list_copy:{ has_note:true, excerpt:"作者留言", intro:"森林冒险。" },
    releaseUpdate:{version:"V1.1", text:"增加地图。"} };
  const normal = def.computed.caption.call({ card });
  assert.equal(normal.note, "作者留言");
  assert.equal(normal.intro, "森林冒险。");
  const update = def.computed.caption.call({ card, release:true });
  assert.equal(update.note, "增加地图。");
  assert.equal(update.version, "V1.1");
  assert.equal(update.intro, normal.intro);
  assert.deepEqual([...def.emits], ["detail"]);
  assert.deepEqual([...components["square-tags"].emits], ["channel","tag"]);
  assert.equal(components["square-notebook"], undefined);
});

test("缺少一段时只读已有文字，分级未确认时两段都不展示", () => {
  const { components } = setup();
  const caption = card => components["square-note"].computed.caption.call({ card, release:true });
  const card = { text:"简介", list_copy:{ has_note:true, excerpt:"作者留言" } };
  assert.equal(caption(card).intro, undefined);
  assert.equal(caption({ text:"只有简介" }).intro, "只有简介");
  card._r18 = {};
  card.text = "确认后显示";
  card.list_copy.intro = "作品简介";
  card.releaseUpdate = { text:"更新" };
  assert.deepEqual({ ...caption(card) }, { intro: "确认后显示" });
});

test("竖版、瀑布和横版保留原卡对象与操作，推荐原因不重复可见标签", () => {
  const card = { id:"a", name:"海岛", user:"作者", labels:["日常", "冒险", "夏日", "钓鱼"] };
  for (const layout of ["poster","water","row"]) {
    const events = [];
    const props = { card, layout, images:true, summary:true, saved:false, reason:["日常","钓鱼"],
      onDetail:c=>events.push(["read",c]), onSave:c=>events.push(["save",c]), onAuthor:c=>events.push(["author",c]),
      onChannel:t=>events.push(["channel",t]), onTag:t=>events.push(["tag",t]) };
    const work = single(props);
    const find = name => work.find(el=>el.props?.class?.split(" ").includes(name));
    assert.equal(find("wx-work--"+layout).props["data-id"], card.id);
    assert.equal(find("wx-work-reason").text, "钓鱼");
    find("wx-art").props.onClick();
    find("wx-work-name").props.onClick();
    work.find(el=>el.type==="square-note").props.onDetail(card);
    find("wx-work-save").props.onClick();
    find("wx-work-by").children[0].props.onClick();
    const tags = work.find(el=>el.type==="square-tags").props;
    tags.onChannel("西幻");
    tags.onTag("夏日");
    assert.deepEqual(events, [["read",card],["read",card],["read",card],["save",card],
      ["author",card],["channel","西幻"],["tag","夏日"]]);
    assert.ok(!single({ ...props, saved:null, images:false }).some(el=>el.type==="img"||el.props?.class==="wx-work-save"));
  }
});

test("本次分页的更新优先，普通入口、已撤回和分级遮挡不泄漏更新", () => {
  const def = definitions().components["square-note"];
  const card = { list_copy:{ has_note:true, excerpt:"普通备注", intro:"作品简介" }, releaseUpdate:{text:"上次更新"} };
  const change = { text:"本页更新", version:"V2" };
  const caption = (release, value) => def.computed.caption.call({card, release, change:value});
  assert.equal(caption(true,change).note,"本页更新");
  assert.equal(caption(true,null).note,"普通备注");
  assert.equal(caption(true,undefined).note,"上次更新");
  assert.equal(caption(false,change).note,"普通备注");
  card._r18 = {};
  card.text = "分级确认";
  assert.deepEqual({...caption(true,change)}, {intro:"分级确认"});
});

test("从标题提取的词只用于相似作品，真实标签和频道仍可筛选", () => {
  const { ctx, components } = definitions();
  const [a,b,c] = ctx.prepareCatalog([
    { id:"a", name:"世界书之旅", uploader_user_id:1 },
    { id:"b", name:"世界书物语", uploader_user_id:2 },
    { id:"c", name:"世界书旅行", uploader_user_id:3, tags:["日常"], discovery_genre:"西幻" },
  ]);
  assert.deepEqual([...a.labels], []);
  assert.deepEqual([...a.hints], ["世界书"]);
  assert.deepEqual([...c.labels], ["西幻","日常"]);
  assert.deepEqual([...c.hints], []);
  assert.equal(ctx.similarWorks(a, [a,b,c])[0].card.id, "b");
  assert.match(components["square-tags"].template, /<span v-for="hint in card\.hints/);
  assert.match(components["square-tags"].template, /<button v-for="tag in card\.labels/);
});

test("卡面作者、账号及个人主页共用版本化头像，缺少头像时不发无效请求", () => {
  const avatar = definitions().components["square-avatar"];
  const src = (uid, at) => avatar.computed.src.call({uid, at});
  assert.equal(src(6799, "2026-12-20T06:01:01Z"), "/api/users/6799/avatar?v=2026-12-20T06%3A01%3A01Z");
  assert.equal(src(6799, null), "");
  assert.equal(src(null, "x"), "");
  const card = { id:"a", user:"作者", uploader_user_id:6799, uploader_avatar_at:"v2" };
  const entry = single({card, summary:true}).find(n => n.type==="square-avatar");
  assert.equal(entry.props.uid, card.uploader_user_id);
  assert.equal(entry.props.at, "v2");
});
