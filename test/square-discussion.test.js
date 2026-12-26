const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = (file) => readFileSync(join(__dirname, "../public", file), "utf8");
const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
const hub = read("square-hub.js");
const source = hub.slice(hub.indexOf("const SquareDiscussion =")) + "\nSquareDiscussion";
const comment = (id, parent, who = 2) => ({
  id, reply_to_id: parent, card_id: "coast", card_uploader_id: 1, user_id: who,
  author_name: who === 1 ? "守塔人" : "水手", content: "留言" + id,
});

function setup(user, comments, api, props) {
  const component = vm.runInNewContext(source, { Vue, SquareAPI: { api }, AbortController });
  const render = Vue.compile(component.template, { decodeEntities: (s) => s, hoistStatic: false });
  const events = [];
  const ctx = {
    ...Object.fromEntries(component.props.map((name) => [name, undefined])),
    ...component.data(), user, card: { id: "coast" }, list: comments, ...props,
    $emit: (...args) => events.push(args),
  };
  for (const [name, get] of Object.entries(component.computed)) Object.defineProperty(ctx, name, { get });
  for (const [name, fn] of Object.entries(component.methods)) ctx[name] = fn.bind(ctx);
  const nodes = (kind) => {
    const found = [];
    function visit(node) {
      if (node.type === kind) found.push(node);
      // 楼层包在过渡组件里，内容在它的默认插槽。
      const kids = Array.isArray(node.children) ? node.children : node.children?.default?.();
      if (Array.isArray(kids)) kids.forEach(visit);
    }
    visit(render(ctx, []));
    return found;
  };
  const click = (label, i = 0) => nodes("button").filter((b) => b.children === label)[i].props.onClick();
  const texts = (kind) => nodes(kind).map((node) => node.children);
  return { ctx, events, nodes, click, texts };
}

test("先读主评论，再按顺序读回复，能展开、收起和点用户进主页", () => {
  const { texts, click, events } = setup({ id: 2 }, [
    comment(5, 4), comment(4, 2), comment(3), comment(2, 1, 1), comment(1),
  ]);
  assert.deepEqual(texts("p").slice(1), ["留言3", "留言1", "留言2", "留言4"]);
  assert.deepEqual(texts("small"), ["作者"]);
  assert.deepEqual(texts("span"), ["回复 水手", "回复 守塔人"]);
  assert.ok(!texts("button").includes("精选"));
  click("展开更多 1 条回复");
  assert.equal(texts("p").at(-1), "留言5");
  click("收起回复");
  assert.equal(texts("p").at(-1), "留言4");
  click("守塔人");
  assert.equal(events[0][0], "author");
  assert.equal(events[0][1].uploader_user_id, 1);
  assert.equal(events[0][1].user, "守塔人");
});

test("作者可精选回复，精选楼带上后续回复，取消后回到原楼", async () => {
  const source = [comment(3, 2), comment(2, 1), comment(1)];
  let featured = false;
  const calls = [];
  const { click, texts } = setup({ id: 1 }, source, async (url, data, method) => {
    if (method === "PUT") {
      featured = data.featured;
      calls.push([url, featured]);
      return { featured };
    }
    const comments = featured ? [{ ...source[1], featured_at: 999 }, source[0], source[2]] : source;
    return { comments, total: 3, next_offset: 1, has_more: false };
  });
  await click("精选", 1);
  assert.deepEqual(texts("p").slice(1), ["留言2", "留言3", "留言1"]);
  assert.deepEqual(texts("small"), ["作者精选"]);
  assert.equal(texts("span")[0], "回复 水手");
  await click("取消精选");
  assert.deepEqual(texts("p").slice(1), ["留言1", "留言2", "留言3"]);
  assert.deepEqual(calls, [true, false].map((v) => ["/api/cards/coast/comments/2/feature", v]));
});

test("回复第二页的旧楼时就地展开，身份和下载次数提示保留", async () => {
  const calls = [];
  const { ctx, click, texts, nodes, events } = setup({ id: 1 }, [comment(4)], async (url, data) => {
    calls.push(url);
    if (!data) return { comments: [comment(3, 2), comment(2, 1), comment(1)], total: 4, next_offset: 2 };
    return { comment: comment(5, data.reply_to_id, 1), new_credits: 2, credits_earned: true };
  });
  ctx.next = 1;
  await click("加载更多评论");
  click("回复", 3);
  // 写评论的框一直在最上面，回复另有自己的框，点“回复”时页面不会往上跳。
  assert.equal(nodes("discussion-form").length, 2);
  ctx.text = "还没写完的评论";
  const form = nodes("discussion-form")[1].props;
  assert.equal(form["reply-name"], "水手");
  form["onUpdate:modelValue"]("我也喜欢这个故事");
  await form.onPost();
  assert.deepEqual(calls, ["/api/cards/coast/comments?limit=8&offset=1", "/api/cards/coast/comments"]);
  assert.equal(texts("p").at(-1), "留言5");
  assert.deepEqual([ctx.text, ctx.answer, ctx.reply], ["还没写完的评论", "", null]);
  assert.deepEqual(texts("small"), ["作者"]);
  assert.ok(texts("button").includes("收起回复"));
  assert.deepEqual(events.slice(-3), [
    ["credits", 2], ["notify", "评论发布成功！获得 2 次下载机会"], ["total", 5],
  ]);
});

test("访客回复会跳去登录，原站只读评论没有写入入口，缺少父评论时保留回复对象", () => {
  const { ctx, click, texts, events } = setup(null, [{ ...comment(5, 4), reply_to_name: "老船长" }]);
  click("回复");
  assert.deepEqual(events, [["studio", "login"]]);
  ctx.remote = true;
  assert.deepEqual(texts("span"), ["回复 老船长"]);
  assert.ok(!texts("button").includes("回复"));
});

test("书单用自己的接口：不提奖励、没有精选，作者有标记，审核员能删别人的", async () => {
  const calls = [];
  const said = (id, who, parent) => ({ id, user_id: who, reply_to_id: parent, author_name: "读者" + who, content: "留言" + id, list_user_id: 1 });
  const server = async (url, data, method) => {
    calls.push([method || (data ? "POST" : "GET"), url]);
    if (method === "DELETE") return { success: true };
    if (url.endsWith("/like")) return { liked: true, likes_count: 3 };
    if (data) return { comment: said(9, 7), comment_hidden: false };
    return { comments: [said(9, 7), said(2, 1), said(1, 5)], total: 3, next_offset: 3, has_more: false };
  };
  const props = { kind: "list", card: { id: "rain", uploader_user_id: 1 }, moderator: true };
  const { ctx, click, texts, events } = setup({ id: 7 }, [said(2, 1), said(1, 5)], server, props);
  assert.deepEqual(texts("p"), ["书单下的评论不奖励下载次数", "留言2", "留言1"]);
  assert.deepEqual(texts("small"), ["书单作者"]);

  ctx.text = "第一张很适合下雨天看";
  await ctx.action("post");
  assert.deepEqual(events.filter((e) => e[0] === "notify"), [["notify", "评论发布成功"]]);
  assert.ok(!events.some((e) => e[0] === "credits"));
  await ctx.action("like", ctx.list[1]);
  assert.deepEqual([ctx.list[1].user_liked, ctx.list[1].likes_count], [true, 3]);

  // 审核员也有删除按钮；写书单的人在别人的评论上没有，也没有精选。
  assert.equal(texts("button").filter((t) => t === "删除").length, 3);
  click("删除", 2);
  await click("确认删除");
  assert.deepEqual(calls, [
    ["POST", "/api/card-lists/rain/comments"], ["GET", "/api/card-lists/rain/comments?limit=8&offset=0"],
    ["POST", "/api/card-list-comments/2/like"],
    ["DELETE", "/api/card-list-comments/1"], ["GET", "/api/card-lists/rain/comments?limit=8&offset=0"],
  ]);
  const writer = setup({ id: 1 }, [said(2, 1), said(1, 5)], server, { ...props, moderator: false });
  assert.equal(writer.texts("button").filter((t) => t === "删除").length, 1);
  assert.ok(!writer.texts("button").includes("精选"));
});

test("重读时旧的先留着，已经翻开几页就一次读回几页，页面不会忽短忽长", async () => {
  const calls = [];
  let answer, broken;
  const { ctx, click, texts } = setup({ id: 2 }, [comment(3), comment(2), comment(1)], (url, data, method) => {
    calls.push(url);
    return method === "DELETE" ? Promise.resolve({}) : new Promise((done, fail) => (answer = done, broken = fail));
  });
  ctx.next = 24;
  ctx.expanded.add(2);
  click("删除", 2);
  const done = click("确认删除");
  await new Promise(setImmediate);
  assert.deepEqual(ctx.list.map((c) => c.id), [3, 2], "删掉的马上拿走，别的不清空");
  assert.deepEqual(calls, ["/api/comments/1", "/api/cards/coast/comments?limit=24&offset=0"]);
  answer({ comments: [comment(3), comment(2)], total: 2, next_offset: 2, has_more: false });
  await done;
  assert.deepEqual([ctx.list.length, ctx.next, ctx.more, ctx.expanded.has(2)], [2, 2, false, true]);

  // 有人回复过的不先拿走，不然底下的回复会先冒出来再消失。这次读取失败，点重试是整份换掉。
  ctx.list = [comment(4, 3), comment(3), comment(2)];
  click("删除", 0);
  const slow = click("确认删除");
  await new Promise(setImmediate);
  assert.deepEqual(ctx.list.map((c) => c.id), [4, 3, 2]);
  broken(Error("断网了"));
  await slow;
  assert.ok(texts("button").includes("重试"));
  const again = click("重试");
  answer({ comments: [comment(2)], total: 1, next_offset: 1, has_more: false });
  await again;
  assert.deepEqual(ctx.list.map((c) => c.id), [2]);
});

test("出错的提示跟着出错的那个框，第一次读多少楼由外面定", async () => {
  const calls = [];
  const { ctx, texts } = setup({ id: 2 }, [comment(2), comment(1)], async (url) => {
    calls.push(url);
    return { comments: [comment(2), comment(1)], total: 2, next_offset: 2, has_more: false };
  }, { first: 24 });
  ctx.reply = ctx.list[0];
  ctx.answer = "太短";
  await ctx.action("post", ctx.reply);
  assert.equal(ctx.wrong, 2);
  assert.equal(texts("p").filter((p) => p === "评论至少需要 5 个字").length, 1);
  ctx.text = "短";
  await ctx.action("post");
  assert.equal(ctx.wrong, null);
  assert.equal(texts("p").filter((p) => p === "评论至少需要 5 个字").length, 1);
  assert.deepEqual(calls, []);
  await ctx.load();
  await ctx.load();
  assert.deepEqual(calls.map((u) => u.split("?")[1]), ["limit=24&offset=0", "limit=8&offset=2"]);
});
