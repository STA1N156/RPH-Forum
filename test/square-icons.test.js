const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { build, usedNames, fullIcons } = require("./make-lucide-subset.js");

test("广场用到的图标都在 lucide-plaza.js 子集里（加了新图标要重跑生成脚本）", () => {
  const file = fs.readFileSync(path.join(__dirname, "../public/lucide-plaza.js"), "utf8");
  assert.equal(file, build(), "子集和页面不一致：运行 ./preview/.runtime/node preview/make-lucide-subset.js");
  const ctx = {};
  vm.runInNewContext(file, ctx);
  for (const name of usedNames(new Set(Object.keys(fullIcons())))) assert.ok(ctx.lucide.icons[name], name);
  assert.ok(ctx.lucide.icons.Circle, "找不到的图标退回 Circle");
  // 页面模板里每一个 n="…" 都要在子集里，不然会显示成圆圈。
  const page = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
  const scripts = fs.readdirSync(path.join(__dirname, "../public")).filter((f) => /^square.*\.js$/.test(f))
    .map((f) => fs.readFileSync(path.join(__dirname, "../public", f), "utf8")).join("\n");
  // 只看写死的 n="…"，不看 :n="…" 这种绑定。
  for (const m of (page + scripts).matchAll(/(?<![:\w-])n="([A-Za-z0-9]+)"/g))
    assert.ok(ctx.lucide.icons[m[1]], "缺图标 " + m[1]);
});
