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
    Vue: { createApp(c) { config = c; return { mount() {}, component() {}, directive() {} }; } },
    sectionsMixin: {}, hubMixin: {}, readingMixin: {}, remoteMixin: {}, noticeMixin: {},
    SquareDraw: {}, SquareDiscussion: {}, SquareReader: {},
  };
  vm.runInNewContext(read("square-mate.js") + "\n;" + read("square.js"), ctx);
  return { app: { ...config.data(), ...config.methods }, calls, art: ctx.window.SquareMate };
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

test("个人空间、空列表和工作台没有小R立绘，海报与功能入口保留", () => {
  assert.match(index, /class="hero-fg" src="\/mascot\//);
  assert.doesNotMatch(index.slice(index.indexOf("</main>")), /\/mascot\//);
  assert.doesNotMatch(index, /xr-empty|mateSrc/);
  assert.match(index, /aria-label="继续浏览"/);
  const studio = read("studio.html");
  assert.doesNotMatch(studio, /\/mascot\//);
  assert.match(studio, /guide\('review'\)/);
  assert.match(studio, /guide\('upload'\)/);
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
