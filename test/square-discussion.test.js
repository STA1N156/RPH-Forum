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

function setup(user, comments, api) {
  const component = vm.runInNewContext(source, { Vue, SquareAPI: { api }, AbortController });
  const render = Vue.compile(component.template, { decodeEntities: (s) => s, hoistStatic: false });
  const events = [];
  const ctx = {
    ...component.data(), user, card: { id: "coast" }, list: comments,
    $emit: (...args) => events.push(args),
  };
  for (const [name, get] of Object.entries(component.computed)) Object.defineProperty(ctx, name, { get });
  for (const [name, fn] of Object.entries(component.methods)) ctx[name] = fn.bind(ctx);
  const nodes = (kind) => {
    const found = [];
    function visit(node) {
      if (node.type === kind) found.push(node);
      if (Array.isArray(node.children)) node.children.forEach(visit);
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
  const form = nodes("discussion-form")[0].props;
  assert.equal(form["reply-name"], "水手");
  form["onUpdate:modelValue"]("我也喜欢这个故事");
  await form.onPost();
  assert.deepEqual(calls, ["/api/cards/coast/comments?limit=8&offset=1", "/api/cards/coast/comments"]);
  assert.equal(texts("p").at(-1), "留言5");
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
