const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
const source = read("studio-core.js");

function setup(mobile = false) {
  const detail = {
    selectedCard: { value: { id: "a", description: "一段简介", _display: {} } },
    personalityExpanded: { value: false },
  };
  let mount, unmount, collect, scroll, resize, frame;
  const viewport = {
    scrollTop: 0, clientHeight: 500, scrollHeight: 1560,
    getBoundingClientRect: () => ({ top: 76 }),
    scrollTo({ top, behavior }) {
      assert.equal(behavior, "instant");
      this.scrollTop = Math.min(top, this.scrollHeight - this.clientHeight);
      scroll();
    },
    addEventListener(name, cb, options) {
      assert.equal(name, "scroll");
      assert.equal(options.passive, true);
      scroll = cb;
    },
    removeEventListener(name, cb) { assert.equal(scroll, cb); scroll = null; },
  };
  const offsets = {
    ".reader-summary": 180, ".st-opening": 350, ".st-settings-section": 800,
    ".st-template": 1170, ".comment-section": 1350,
  };
  const raw = source.slice(source.indexOf("const CardDetailChapters ="), source.indexOf("const CardDetailBody ="));
  const browser = {
    inject: () => detail, ref: value => ({ value }), computed: get => ({ get value() { return get(); } }),
    onMounted(fn) { mount = fn; }, onUnmounted(fn) { unmount = fn; },
    watch(_, cb, options) { assert.equal(options.flush, "post"); collect = cb; },
    nextTick: async () => {}, matchMedia: () => ({ matches: true }),
    requestAnimationFrame(cb) { assert.ok(!frame); frame = cb; return 1; },
    cancelAnimationFrame() { frame = null; },
    ResizeObserver: class {
      constructor(cb) { resize = cb; }
      observe() {}
      disconnect() { resize = null; }
    },
  };
  browser.window = browser;
  const view = vm.runInNewContext(raw + "CardDetailChapters", browser).setup({ mobile });
  view.nav.value = {
    offsetHeight: 54, closest: () => viewport,
    parentElement: {
      querySelector: selector => ({
        getBoundingClientRect: () => ({ top: 76 + offsets[selector] - viewport.scrollTop }),
      }),
    },
  };
  mount();
  const flush = () => { const update = frame; frame = null; update?.(); };
  flush();
  detail.selectedCard.value._display = { first_mes: "开场白", personality: "设定", uiTemplates: [{}] };
  return {
    detail, view, viewport, offsets, flush, collect, unmount,
    labels: () => Array.from(view.chapters.value, pair => pair[1]),
    listeners: () => ({ scroll, resize, frame }),
  };
}

test("桌面章节跟随完整详情、滚动和开场白高度变化，设置跳转会展开内容", async () => {
  const { detail, view, labels, listeners, viewport, offsets, flush, collect, unmount } = setup();
  assert.equal(view.current.value, ".reader-summary");
  collect();
  flush();
  assert.deepEqual(labels(), ["简介", "开场白", "设定", "UI 模板", "评论"]);
  viewport.scrollTop = 400;
  const { scroll, resize } = listeners();
  scroll();
  scroll();
  flush();
  assert.equal(view.current.value, ".st-opening");
  offsets[".st-opening"] = 550;
  resize();
  flush();
  assert.equal(view.current.value, ".reader-summary");
  await view.jumpTo(".st-settings-section");
  flush();
  assert.equal(detail.personalityExpanded.value, true);
  assert.equal(viewport.scrollTop, 800 - 54 - 12);
  assert.equal(view.current.value, ".st-settings-section");
  await view.jumpTo(".st-template");
  flush();
  assert.equal(view.current.value, ".st-template");
  viewport.scrollTop = 200;
  scroll();
  flush();
  viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
  scroll();
  flush();
  assert.equal(view.current.value, ".comment-section");
  scroll();
  unmount();
  assert.deepEqual(listeners(), { scroll: null, resize: null, frame: null });
});

test("跳到评论时模板异步变高会校正落点，手动滚走后不拉回", async () => {
  const { view, listeners, viewport, offsets, flush, collect } = setup();
  viewport.scrollHeight = 1900;
  collect();
  flush();
  await view.jumpTo(".comment-section");
  offsets[".comment-section"] += 51;
  viewport.scrollHeight += 51;
  listeners().resize();
  flush();
  assert.equal(viewport.scrollTop, offsets[".comment-section"] - 66);
  assert.equal(view.current.value, ".comment-section");
  viewport.scrollTop = 420;
  listeners().scroll();
  flush();
  listeners().resize();
  flush();
  assert.equal(view.current.value, ".st-opening");
  assert.equal(viewport.scrollTop, 420);
});

test("桌面切卡更换滚动容器并保留开场白前端渲染，手机沿用原目录和顺序", () => {
  const { labels, listeners } = setup(true);
  assert.deepEqual(labels(), ["简介", "开场白", "UI 模板", "评论"]);
  assert.equal(listeners().scroll, undefined);
  assert.match(read("studio.html"), /<div :key="selectedCard.id" class="st-reader-scroll /);
  assert.match(source, /mobile \? \['settings', 'opening'\] : \['opening', 'settings'\]/);
  assert.match(source, /renderMarkdown\(selectedCard\._display\.first_mes, true\)/);
});

test("评论跳转等待加载时换卡，旧跳转不会滚动新作品", async () => {
  const selectedCard = { value: { id: "a" } };
  let calls = 0;
  const ctx = {
    selectedCard, selectedTemplate: { value: null }, selectedCardDetailLoading: { value: true },
    selectedTemplateLoading: { value: false }, nextTick: async () => {},
    window: { matchMedia: () => ({ matches: true }) },
    cardReader: { value: { querySelector: () => ({ scrollIntoView: () => { calls++; } }) } },
    setTimeout(fn) {
      selectedCard.value = { id: "b" };
      ctx.selectedCardDetailLoading.value = false;
      fn();
    },
  };
  const code = source.slice(source.indexOf("const scrollToComments ="), source.indexOf("const openNotification ="));
  const jump = vm.runInNewContext(code + "scrollToComments", ctx);
  await jump();
  assert.equal(calls, 0);
  await jump();
  assert.equal(calls, 1);
});
