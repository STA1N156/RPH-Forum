const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");

const read = (file) => readFileSync(join(__dirname, "../public", file), "utf8");
const index = read("index.html");

function plaza(saved = {}) {
  let config;
  const calls = [];
  const ctx = {
    innerWidth: 1440, URLSearchParams,
    localStorage: { getItem: () => JSON.stringify(saved) },
    setTimeout: (fn) => fn(),
    window: {
      SquareOnboard: {
        start(app, opts) { calls.push(["welcome", opts.force]); },
        tour(app, id) { calls.push(["chapter", id]); },
      },
    },
    Vue: { createApp(c) { config = c; return { config: { globalProperties: {} }, mount() {}, component() {}, directive() {} }; } },
    sectionsMixin: {}, hubMixin: {}, readingMixin: {}, remoteMixin: {}, noticeMixin: {},
    SquareAPI: {}, SquareDraw: {}, SquareDiscussion: {}, SquareReader: {},
  };
  vm.runInNewContext(read("square-catalog.js") + "\n;" + read("square-mate.js") + "\n;" + read("square.js"), ctx);
  return { app: { ...config.data(), ...config.methods }, calls, art: ctx.window.SquareMate, slides: config.computed.heroSlides() };
}

test("旧版显示偏好不再启用浮动角色，其他偏好照常保留", () => {
  for (const mate of [true, false]) {
    const { app } = plaza({ mate, cols: 5, saved: ["demo"] });
    assert.equal(app.p.cols, 5);
    assert.deepEqual(Array.from(app.p.saved), ["demo"]);
    assert.ok(!("mate" in app.p));
    assert.ok(!Object.values(app.options).some((option) => option.id === "mate"));
    assert.equal(app.mateTalk, undefined);
  }
  assert.doesNotMatch(index, /xr-corner|mateScroll|matePoke/);
});

test("广场横幅只用夜景，个人空间、空列表和工作台只保留导览入口", () => {
  const { slides } = plaza();
  assert.equal(slides.find(slide => slide.id === "guide").art, "/mascot/r3/welcome-bg.webp?v=1");
  assert.match(index, /v-if="b\.id==='guide'"[^>]*@click="startGuide\('welcome'\)"/);
  assert.doesNotMatch(index, /hero-fg|xr-empty|mateSrc|\/mascot\//);
  assert.match(index, /aria-label="继续浏览"/);
  const studio = read("studio.html");
  assert.doesNotMatch(studio, /\/mascot\//);
  assert.match(studio, /guide\('review'\)/);
  assert.match(studio, /guide\('upload'\)/);
});

test("往届赛事和提丰杯显示档案盒与奖杯，工作台指向同一赛事页", () => {
  const archive = read("events/archive.html");
  assert.doesNotMatch(archive, /archive\/hall/);
  assert.match(archive, /archive\/collection-small\.webp/);
  assert.match(archive, /archive\/collection\.webp/);
  const cup = read("events/typhon.js");
  assert.doesNotMatch(cup, /art\('cup'\)|小R/);
  assert.match(cup, /art\('trophy'\)/);
  const source = html => html.match(/src="(\/events\/typhon\.js\?v=[^"]+)"/)?.[1];
  const script = source(read("events/typhon.html"));
  assert.ok(script);
  assert.match(read("studio.html"), /<a href="\/events\/typhon\.html"/);
  assert.equal(source(read("studio.html")), undefined);
  for (const file of ["archive/collection.webp", "archive/collection-small.webp", "typhon/trophy.webp"]) {
    const image = readFileSync(join(__dirname, "../public/events", file));
    assert.equal(image.toString("ascii", 8, 12), "WEBP");
  }
});

test("我的空间仍可从头或按章节开始导览，配套表情和头像保留", () => {
  const hub = index.slice(index.indexOf("modal==='我的空间'"), index.indexOf('class="hub-panel xr-about"'));
  assert.match(hub, /startGuide\('welcome'\)/);
  assert.match(hub, /startGuide\(g\.id\)/);
  const { app, calls, art } = plaza();
  app.panel = { open: true, close() { this.open = false; } };
  app.startGuide();
  assert.equal(app.panel.open, false);
  app.startGuide("reader");
  assert.deepEqual(calls, [["welcome", true], ["chapter", "reader"]]);
  assert.notEqual(art.src("hi"), art.src("success"));
  assert.notEqual(art.faceOf("hi"), art.faceOf("success"));
});
