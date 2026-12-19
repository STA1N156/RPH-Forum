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

test("不支持 dvh 的手机也给主列表留出独立滚动区", () => {
  const css = read("square.css");
  const supports = /@supports\s*\(height:\s*1dvh\)\s*\{\s*:root\s*\{\s*--wx-vh:\s*1dvh;\s*\}\s*\}/;
  assert.match(css, supports);
  assert.match(css.slice(0, css.search(supports)), /:root\s*\{[^}]*--wx-vh:\s*1vh;/);
  assert.match(css, /#app\s*\{[^}]*height:\s*calc\(100 \* var\(--wx-vh\)\)/);
  assert.match(css, /main\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*auto;/);
  assert.match(css, /nav\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/);
  // 旧内核仍会接受自定义属性里的未知单位，直到将其用于布局才失效。
  for (const file of ["square.css", "square-reader.css", "square-tools.css", "square-remote.css"])
    assert.doesNotMatch(read(file).replace(supports, ""), /\d+dvh\b/, file);
});

test("旧 WebView 不识别 :has 时仍可限制详情、筛选和开场白的高度", () => {
  for (const [file, selector, prop] of [
    ["square-reader.css", "dialog.rd-window", "height"],
    ["square-tools.css", "dialog.tools-panel", "max-height"],
  ]) {
    const block = read(file).split("@media (max-width: 820px) {")
      .map(part => part.trimStart()).find(part => part.startsWith(selector + " {"));
    assert.ok(block, file + " 手机规则不能与 :has 选择器并列");
    assert.ok(block.split("}")[0].includes(prop + ": calc("), file);
  }
  // 预览样式也用于没有加载 square.css 的工作台。
  const frame = read("square-frame.css");
  assert.match(frame, /height: min\(58vh, 520px\);\s*height: min\(58dvh, 520px\);/);
  assert.match(frame, /height: 100vh;\s*height: 100dvh;/);
});
