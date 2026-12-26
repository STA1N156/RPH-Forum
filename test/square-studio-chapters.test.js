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
    offsetHeight: 54, closest: selector => {
      assert.equal(selector, mobile ? ".reader-scroll" : ".st-reader-scroll");
      return viewport;
    },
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
  const { labels, listeners, collect, view, viewport, flush, unmount } = setup(true);
  assert.deepEqual(labels(), ["简介", "开场白", "UI 模板", "评论"]);
  collect();
  viewport.scrollTop = 410;
  listeners().scroll();
  flush();
  assert.equal(view.current.value, ".st-opening");
  viewport.scrollTop = 0;
  listeners().scroll();
  flush();
  assert.equal(view.current.value, ".reader-summary");
  unmount();
  assert.equal(listeners().scroll, null);
  assert.match(read("studio.html"), /<div :key="selectedCard.id" class="st-reader-scroll /);
  assert.match(source, /mobile \? \['settings', 'opening'\] : \['opening', 'settings'\]/);
  assert.match(source, /<square-frame [^>]*:display="selectedCard\._display"\s+mode="opening"/);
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

test("工作台里点书单的消息，去广场打开那份书单并翻到评论", async () => {
  const went = [];
  const ctx = {
    StudioShell: { followMessage() {} }, showNotifications: { value: true }, location: { assign: (to) => went.push(to) },
    openAuthor: () => went.push("主页"), openCardFromLink: () => went.push("作品"), openTemplateDetail: () => went.push("模板"),
    selectedCard: { value: null }, selectedTemplate: { value: null },
  };
  const code = source.slice(source.indexOf("const NOTIFICATION_ACTIONS ="), source.indexOf("watch([canBrowseR18, () => currentUser.value?.id]"));
  const { open, go, says } = vm.runInNewContext(code + "({ open: openNotification, go: notificationDestination, says: notificationAction })", ctx);
  for (const type of ["list_comment", "reply"]) {
    assert.equal(go({ type, list_id: "rain", actor: { id: 3 } }), "查看评论");
    await open({ type, list_id: "rain", actor: { id: 3 } });
  }
  assert.deepEqual(went, ["/?v=5#lists/rain/talk", "/?v=5#lists/rain/talk"]);
  assert.equal(ctx.showNotifications.value, false);
  assert.equal(says({ type: "list_comment" }), "评论了你的书单");
});

test("工作台从列表进详情、直达和修改后都显示当前版本的标签与附言，不污染列表", () => {
  const CardListCopy = require("../public/card-list-copy");
  const { prepareCard, WorkTags } = vm.runInNewContext([
    source.slice(source.indexOf("const isR18Tag ="), source.indexOf("const WorkCoverCounts =")),
    source.slice(source.indexOf("const parseCreatorNotes ="), source.indexOf("let cardsRequestId =")),
    source.slice(source.indexOf("const prepareCard ="), source.indexOf("const plazaActivity =")),
    "({prepareCard, WorkTags})"
  ].join("\n"), {
    CardListCopy, isUiTemplateCard: () => false, getCardAssetVersion: () => 1,
    buildCardAssetUrl: () => "", API_BASE: "",
  });
  const creator_notes = "#航海#🌊 #灯塔 #航海\n📮 收到新来信。";
  const list_copy = CardListCopy.read({creator_notes, description:"简介"}, {author:true});
  const raw = { id:"coast", is_r18:true, list_copy };
  const before = prepareCard({ ...raw, tags:list_copy.tags });
  const after = prepareCard({ ...raw, creator_notes });
  const direct = prepareCard({ creator_notes, is_r18:true });
  const labels = card => [...WorkTags.computed.tags.call({ card, full:true })];
  for (const c of [before, after, direct]) {
    assert.deepEqual(labels(c), ["R18", "航海", "🌊", "灯塔"]);
    assert.equal(c.clean_notes, "📮 收到新来信。");
  }
  const revised = prepareCard({ ...after, creator_notes:"#新航线\n🎉" });
  assert.deepEqual(labels(revised), ["R18", "新航线"]);
  assert.equal(revised.clean_notes, "🎉");
  for (const creator_notes of ["", null]) {
    const empty = prepareCard({ ...revised, creator_notes });
    assert.deepEqual(labels(empty), ["R18"]);
    assert.equal(empty.clean_notes, "");
  }
  assert.equal(list_copy.excerpt, "📮 收到新来信。");
  assert.deepEqual(list_copy.tags, ["航海", "🌊", "灯塔"]);
  assert.equal(prepareCard({list_copy: { tags:[], excerpt:"只有简介" }}).clean_notes, "");
});

test("手机模板首次量高后滚动范围缩短，选中的章节仍是模板，手动滑动可继续切换", async () => {
  const { view, viewport, listeners, flush, collect } = setup(true);
  collect();
  flush();
  await view.jumpTo(".st-template");
  viewport.scrollHeight -= 15;
  viewport.scrollTop = viewport.scrollHeight - viewport.clientHeight;
  listeners().resize();
  flush();
  assert.equal(view.current.value, ".st-template");
  viewport.scrollTop -= 250;
  listeners().scroll();
  flush();
  assert.equal(view.current.value, ".st-opening");
  await view.jumpTo(".comment-section");
  flush();
  assert.equal(view.current.value, ".comment-section");
});
