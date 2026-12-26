const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const read = (name) => readFileSync(join(__dirname, "../public", name), "utf8");
const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
const hub = read("square-hub.js");
const source = hub.slice(hub.indexOf("const SquareDiscussion =")) + "\nSquareDiscussion";
const metrics = { comment_count: 1, comment_heat_count: 6, heat_score: 73 };

function setup(user, admin = false, remove = async () => ({ card_metrics: metrics })) {
  const root = { id: 10, user_id: 2, content: "留言" };
  const reply = { id: 11, user_id: 3, reply_to_id: 10, content: "回复内容" };
  const calls = [], events = [];
  const send = (role) => async (path, body, method) => {
    calls.push([role, method, path]);
    if (method === "DELETE") return remove();
    if (body) return { comment: root, card_metrics: metrics };
    return { comments: [root], total: 1, next_offset: 1, has_more: false };
  };
  const SquareAPI = { api: send("user"), adminApi: send("admin") };
  const component = vm.runInNewContext(source, { Vue, SquareAPI, AbortController });
  const render = Vue.compile(component.template, { decodeEntities: (s) => s, hoistStatic: false });
  const ctx = {
    ...Object.fromEntries(component.props.map((name) => [name, undefined])),
    ...component.data(), user, admin, card: { id: "work", uploader_user_id: 1 },
    list: [root, reply], $emit: (...args) => events.push(args),
  };
  for (const [name, get] of Object.entries(component.computed)) Object.defineProperty(ctx, name, { get });
  for (const [name, fn] of Object.entries(component.methods)) ctx[name] = fn.bind(ctx);
  const buttons = (label) => {
    const result = [];
    function visit(node) {
      if (node.type === "button" && node.children === label) result.push(node.props.onClick);
      const kids = Array.isArray(node.children) ? node.children : node.children?.default?.();
      if (Array.isArray(kids)) kids.forEach(visit);
    }
    visit(render(ctx, []));
    return result;
  };
  return { ctx, calls, events, buttons };
}

test("游客、作者、普通审核员都不能删他人评论或回复，管理员可删，本地样本的原站评论只读", async () => {
  for (const user of [null, { id: 1 }, { id: 4, is_moderator: true }]) {
    const { ctx, buttons, calls } = setup(user);
    assert.equal(buttons("删除").length, 0);
    assert.equal(buttons("精选").length, user?.id === 1 ? 2 : 0);
    ctx.deleting = 10;
    await ctx.action("delete", ctx.list[0]);
    assert.deepEqual(calls, []);
  }
  const { ctx, buttons } = setup(null, true);
  assert.equal(buttons("删除").length, 2);
  ctx.remote = true;
  assert.equal(buttons("删除").length, 0);
});

test("仅登录管理员也能删回复，双重登录仍走管理员接口，成功后更新统计和楼层", async () => {
  for (const user of [null, { id: 2, is_moderator: true }]) {
    const { ctx, buttons, calls, events } = setup(user, true);
    buttons("删除")[1]();
    buttons("取消")[0]();
    assert.deepEqual(calls, []);
    buttons("删除")[1]();
    await buttons("确认删除")[0]();
    assert.deepEqual(calls, [
      ["admin", "DELETE", "/api/comments/11"],
      ["user", "GET", "/api/cards/work/comments?limit=8&offset=0"],
    ]);
    assert.deepEqual(events, [["metrics", metrics], ["notify", "评论已删除"], ["total", 1]]);
    assert.equal(ctx.list.length, 1);
    assert.equal(ctx.list[0].id, 10);
  }
});

test("普通审核员可删自己的回复，必须确认，重复点按只发一次，失败不移除楼层", async () => {
  const pending = Promise.withResolvers();
  const { ctx, buttons, calls, events } = setup({ id: 3, is_moderator: true }, false, () => pending.promise);
  assert.equal(buttons("删除").length, 1);
  await ctx.action("delete", ctx.list[1]);
  assert.deepEqual(calls, []);
  buttons("删除")[0]();
  const confirm = buttons("确认删除")[0];
  const deleting = confirm();
  await confirm();
  pending.reject(new Error("删除失败"));
  await deleting;
  assert.deepEqual(calls, [["user", "DELETE", "/api/comments/11"]]);
  assert.deepEqual(events, [["notify", "删除失败"]]);
  assert.equal(ctx.list.length, 2);
  assert.equal(ctx.deleting, null);
  assert.equal(ctx.writing, false);
});

test("发表评论透传服务端热度回执，刷新列表时独立更新评论条数", async () => {
  const { ctx, events } = setup({ id: 2 });
  ctx.text = "这次的开场很喜欢";
  await ctx.action("post");
  assert.deepEqual(events[0], ["metrics", metrics]);
  assert.deepEqual(events.at(-1), ["total", 1]);
});
