// 被封禁的账号打开广场时只看到这一页。样式写在页面里，除了站点图标不加载别的文件。
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
const day = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'long' });

module.exports = ({ username, ban_reason: reason, banned_at: at } = {}) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>账号已被封禁 · 万相广场</title>
<link rel="icon" href="/wanxiang.svg?v=3">
<style>
:root { --page: #f5f5f7; --panel: #fff; --text: #202126; --sub: #5d5f69; --line: #e2e2e8; --link: #5a49c8; }
@media (prefers-color-scheme: dark) { :root { --page: #17181c; --panel: #212228; --text: #ececf0; --sub: #a9abb6; --line: #34363f; --link: #b4a9ff; } }
* { box-sizing: border-box; margin: 0; }
body { min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px; background: var(--page); color: var(--text);
  font: 16px/1.75 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; }
main { width: min(460px, 100%); padding: 28px; border: 1px solid var(--line); border-radius: 16px; background: var(--panel); }
.site { display: flex; align-items: center; gap: 8px; color: var(--sub); font-size: 14px; }
.site img { width: 22px; height: 22px; }
h1 { margin: 18px 0 8px; font-size: 22px; line-height: 1.4; }
p { overflow-wrap: anywhere; }
dl { margin: 18px 0; padding: 14px 0; border: solid var(--line); border-width: 1px 0; }
dt { color: var(--sub); font-size: 14px; }
dd { margin: 0 0 10px; overflow-wrap: anywhere; white-space: pre-wrap; }
dd:last-child { margin: 0; }
.note { color: var(--sub); font-size: 15px; }
a { display: inline-block; margin-top: 16px; padding: 9px 18px; border: 1px solid var(--line); border-radius: 10px; color: var(--link); font-size: 15px; font-weight: 600; text-decoration: none; }
a:hover { border-color: currentColor; }
</style>
</head>
<body>
<main>
<div class="site"><img src="/wanxiang.svg?v=3" alt="">万相广场</div>
<h1>账号已被封禁</h1>
<p>${username ? `「${escape(username)}」` : '这个账号'}不能再访问万相广场。</p>
${reason || at ? `<dl>${reason ? `<dt>封禁原因</dt><dd>${escape(reason)}</dd>` : ''}${at ? `<dt>封禁时间</dt><dd>${day.format(new Date(at))}</dd>` : ''}</dl>` : '<br>'}
<p class="note">如果觉得有误，请联系广场管理员。解除封禁后，点下面的按钮就能恢复。</p>
<a href="/">重新打开广场</a>
</main>
</body>
</html>`;
