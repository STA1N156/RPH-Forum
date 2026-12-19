const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const read = file => readFileSync(join(__dirname, "../public", file), "utf8");
const sidebar = read("index.html").match(/<aside class="wx-sidebar"[\s\S]*?<\/aside>/)[0];

test("收起时每个图标都有可读名称，足迹和收藏仍能被导览定位", () => {
  const compact = sidebar.replace(/<section v-if="!mini\|\|drawer">[\s\S]*?<\/section>/, "");
  for (const button of compact.matchAll(/<button\b[^\n]*?>/g)) {
    assert.match(button[0], /aria-label="/, button[0]);
  }
  assert.match(compact, /:title="headings\[name\]"/);
  assert.match(compact, /:aria-expanded="drawer\|\|!mini"/);
  assert.match(compact, /class="wx-account" @click="open\('我的空间'\)"/);
});

test("桌面侧栏只把中间高度分给导航，保留窄屏滚动和键盘提示", () => {
  const css = read("square.css");
  assert.doesNotMatch(css, /\.mini[^{}]*aside button\s*\{[^}]*flex:\s*1\b/);
  assert.match(css, /\.wx-sidebar\s*\{[^}]*grid-template-rows:\s*auto minmax\(0, 1fr\) auto auto/);
  assert.match(css, /\.wx-sidebar nav\s*\{[^}]*overscroll-behavior:\s*contain/);
  const polish = read("square-polish.css");
  assert.match(polish, /\.wx-sidebar button:focus-visible\s*\{\s*outline:/);
  assert.match(polish, /\.wx-sidebar button:is\(:hover, :focus-visible\)::after\s*\{\s*content: attr\(aria-label\)/);
});
