const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const ctx = vm.createContext({
  SquareAPI: { host: {} },
  marked: require("../public/marked.min.js"),
  addEventListener() {},
  setTimeout() {},
  getComputedStyle: node => node.style,
});
ctx.window = ctx;
for (const file of ["card-list-copy.js", "square-frame.js", "square-reader.js"]) {
  vm.runInContext(readFileSync(join(__dirname, "../public", file), "utf8"), ctx, { filename: file });
}
const reader = vm.runInContext("SquareReader", ctx);
function createReader() {
  return {
    ...reader.data(), ...reader.methods, card: { id: "one" },
    $refs: { scroll: { scrollTop: 0 } }, $nextTick(fn) { fn(); },
  };
}

test("only a full detail response can select the isolated introduction", () => {
  const page = createReader();
  page.card.rawText = "<div>列表摘要</div>";
  assert.equal(reader.computed.introBlocks.call(page), null);
  page.data = { description: "普通 **介绍**" };
  assert.equal(reader.computed.introBlocks.call(page), null);
  page.data.description = "<html><body><p hidden>检索用</p><main>正篇</main></body></html>";
  assert.equal(reader.computed.introBlocks.call(page)[0].html, page.data.description);
  assert.match(reader.template, /<square-frame v-else-if="introBlocks" :intro="introBlocks"[^>]*><\/square-frame>\s*<template v-else>/);
});

test("returning from a related work restores expanded text without storing its contents in history", () => {
  const first = createReader();
  first.data = { description: "长简介".repeat(120), personality: "长设定".repeat(200) };
  first.summaryOpen = first.settingOpen = first.expanded = true;
  first.view = "设定";
  first.$refs.scroll.scrollTop = 1082;
  const next = createReader();
  next.restore = JSON.parse(JSON.stringify(first.bookmark()));
  assert.doesNotMatch(JSON.stringify(next.restore), /长简介|长设定/);
  reader.mounted.call(next);
  assert.equal(next.data, first.data);
  assert.ok(next.expanded && next.summaryOpen && next.settingOpen);
  assert.equal(next.view, "设定");
  assert.equal(next.$refs.scroll.scrollTop, 1082);
});

test("horizontal controls and scrollers retain swipes and arrow keys, plain swipes can still change cards", () => {
  const page = createReader();
  const moved = [];
  page.move = dir => moved.push(dir);
  const swipe = target => {
    page.start({ target, touches: [{ clientX: 250, clientY: 40 }] });
    page.end({ changedTouches: [{ clientX: 135, clientY: 41 }] });
  };
  const wide = { scrollWidth: 840, clientWidth: 320, style: { overflowX: "auto" } };
  for (const target of [
    { isContentEditable: true }, { closest: sel => sel.includes("textarea") },
    { closest: sel => sel.includes(".rd-keywords") }, { parentElement: wide },
  ]) {
    swipe(target);
    let stopped = false;
    page.guardArrows({ target, key: "ArrowRight", stopPropagation() { stopped = true; } });
    assert.ok(stopped);
  }
  assert.deepEqual(moved, []);
  swipe({});
  assert.deepEqual(moved, [1]);
});

test("the loading reader never renders list copy as a temporary work description", () => {
  const page = createReader();
  page.card.text = page.card.rawText = "V1.15 更新摘要";
  assert.equal(reader.computed.summary.call(page), "");
  assert.equal(reader.computed.authorNote.call(page), null);
  page.data = { name: "你的世界V1.15", description: "<div>专属介绍</div>", creator_notes: "#世界书\nV1.15：新增世界配方\nV1.14：修复旧版" };
  page.summary = reader.computed.summary.call(page);
  assert.equal(page.summary, page.data.description);
  const note = reader.computed.authorNote.call(page);
  assert.equal(note.update.text, "新增世界配方");
  assert.equal(note.text, "V1.15：新增世界配方\nV1.14：修复旧版");
  page.card._r18 = true;
  assert.equal(reader.computed.authorNote.call(page), null);
  page.card._r18 = false;
  page.data.creator_notes = "  这是简介。 \n #世界书";
  page.summary = "这是简介。";
  assert.equal(reader.computed.authorNote.call(page), null);
});

test("短卡点模板后到达页尾，异步量高不抢选评论，滑离后正常切换", () => {
  const page = createReader();
  const scroll = page.$refs.scroll;
  Object.assign(scroll, {scrollTop:0, clientHeight:500, scrollHeight:1000,
    getBoundingClientRect:()=>({top:0}), scrollTo({top}) { this.scrollTop = Math.min(500,top); }});
  page.$refs.tabs = { offsetHeight:44 };
  page.sections = ["简介","模板","评论"];
  page.measureInk = () => {};
  const offset = { 简介:0, 模板:580, 评论:810 };
  page.sectionEl = name => ({ getBoundingClientRect: () => ({top:offset[name]-scroll.scrollTop}) });
  let update;
  ctx.requestAnimationFrame = fn => { update = fn; return 1; };
  ctx.clearTimeout = () => {};
  page.select("模板");
  page.jumping = "";
  scroll.scrollHeight -= 15;
  scroll.scrollTop -= 15;
  page.spy(); update();
  assert.equal(page.view, "模板");
  scroll.scrollTop = 0;
  page.spy(); update();
  assert.equal(page.view, "简介");
  scroll.scrollTop = 485;
  page.spy(); update();
  assert.equal(page.view, "评论");
});
