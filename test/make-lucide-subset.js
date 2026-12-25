// 从整包 lucide.min.js 里挑出广场和工作台实际用到的图标，写成 public/lucide-plaza.js。
// 广场首屏少下载约 58 KB（br 压缩后）。加了新图标以后重跑：./preview/.runtime/node preview/make-lucide-subset.js
// preview/square-icons.test.js 会检查广场用到的图标是不是都在子集里。
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..", "public");

function fullIcons() {
  const ctx = { exports: {}, module: {} };
  ctx.module.exports = ctx.exports;
  vm.runInNewContext(fs.readFileSync(path.join(root, "lucide.min.js"), "utf8"), ctx);
  return (ctx.module.exports.icons ? ctx.module.exports : ctx.exports).icons;
}

function plazaFiles() {
  return ["index.html", "studio.html", "studio-core.js", "studio-shell.js", "scan-view.js", "upload-zone.js", ...fs.readdirSync(root).filter((f) => /^square.*\.js$/.test(f))].map((f) => path.join(root, f));
}

// 页面和脚本里所有用引号括起来、又恰好是图标名的词（模板里的 n="X"、三元式里的 'X'、数据里的 "X"）。
function usedNames(names) {
  const used = new Set(["Circle"]);
  for (const file of plazaFiles()) {
    const text = fs.readFileSync(file, "utf8");
    // 一个字母的图标名也要算上（比如关闭用的 X）。
    for (const m of text.matchAll(/["'`]([A-Z][A-Za-z0-9]*)["'`]/g)) if (names.has(m[1])) used.add(m[1]);
  }
  return [...used].sort();
}

function build() {
  const icons = fullIcons();
  const used = usedNames(new Set(Object.keys(icons)));
  const subset = Object.fromEntries(used.map((n) => [n, icons[n]]));
  return (
    "/* lucide v0.468.0 - ISC. 广场和工作台图标，由 make-lucide-subset.js 生成。 */\n" +
    "var lucide={icons:" + JSON.stringify(subset) + "};\n"
  );
}

if (require.main === module) {
  fs.writeFileSync(path.join(root, "lucide-plaza.js"), build());
  console.log("写好了 public/lucide-plaza.js");
}
module.exports = { build, usedNames, fullIcons };
