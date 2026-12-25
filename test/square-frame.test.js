const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const {buildCardDetailPreview} = require("../card-detail-preview");
const ctx = {
  module: {exports:{}},
  marked: require("../public/marked.min.js"),
  PreviewFrame: require("../public/preview-frame.js"),
  UiTemplatePreview: require("../public/ui-template-preview.js"),
  crypto:globalThis.crypto,
  setTimeout() {},
};
const asset = filename => fs.readFileSync(path.join(__dirname, "../public", filename), "utf8");
vm.runInNewContext(asset("square-frame.js"),ctx);
const { component, openingBlocks, sourceFrame, frameDocument, templates, renderTemplate } = ctx.module.exports;

test("server-projected mixed openings preserve executable HTML and Markdown boundaries", () => {
  const content = {
    data: {
      name: "测试",
      first_mes:"<think>omit</think>**玩家**\n\n```html\n<button data-slash=\"/send 继续\">继续</button>\n```\n\n结束",
      extensions:{regex_scripts:[{findRegex:"继续",replaceString:"继续走",placement:[2]}]}
    }
  };
  const projected=buildCardDetailPreview(content);
  const blocks = openingBlocks(projected.first_mes);
  assert.equal(blocks.length,3);
  assert.match(blocks[0].html,/<strong>玩家<\/strong>/);
  assert.equal(blocks[1].markdown,undefined);
  assert.ok(blocks[1].html.includes("data-slash"));
  assert.equal(blocks[2].markdown,true);
  assert.doesNotMatch(JSON.stringify(blocks),/omit/);
  const [sample]=openingBlocks("```js\n<div>只有代码</div>\n```");
  assert.ok(sample.markdown);
  assert.match(sample.html,/&lt;div&gt;/);
});

test("an opening keeps the style marker with its prose and choices, outside the standalone manual", () => {
  const css = '<hr class="seed"><style>.markdown-body:has(.seed) .choice{color:red}</style>';
  const manual = '<!doctype html><html><body><script>const original="**"</script>手册</body></html>';
  const button = '<button class="choice" onclick="document.querySelector(&quot;textarea&quot;).focus()">选项</button>';
  const raw = css + "\n\n" + manual + "\n\n**正文**\n\n" + button;
  const blocks = openingBlocks(raw);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].html, manual);
  assert.ok(blocks[1].html.startsWith('<div class="markdown-body">' + css));
  assert.match(blocks[1].html, /<strong>正文<\/strong>/);
  assert.ok(blocks[1].html.includes(button));
  assert.match(blocks[1].html, /<textarea readonly/);
  assert.deepEqual(component.styledOpening(raw), blocks);
  assert.match(asset("studio-core.js"), /<square-frame [^>]*mode="opening"/);
  assert.equal(component.styledOpening(manual), null);
  assert.equal(component.styledOpening("普通前言" + manual + "尾声"), null);
  assert.equal(component.styledOpening(css + "\n~~~js\nalert(1)\n~~~"), null);
});

test("themed Markdown preserves both sides, existing inputs and inline emphasis around Chinese spans", () => {
  const css = '<style>.markdown-body p{color:teal}</style>';
  const [start, middle, end] = openingBlocks(css + '前言\n<html>手册</html>\n尾声');
  assert.ok(start.html.includes(css) && start.html.includes('前言'));
  assert.equal(middle.html, "<html>手册</html>");
  assert.ok(end.html.includes(css) && end.html.includes('尾声'));
  const [body] = openingBlocks(css + '领取**<span class="name">物品</span>**之后\n\n<textarea></textarea>');
  assert.match(body.html, /领取<strong><span class="name">物品<\/span><\/strong>之后/);
  assert.equal((body.html.match(/<textarea/g) || []).length, 1);
});

test("embedded previews respect enabled, placement and order without hiding the original upload", () => {
  const source = [
    {name:"关闭", enabled:false, htmlTemplate:"<div>不可见</div>"},
    {name:"下", order:300, htmlTemplate:"<p>末尾</p>"},
    {name:"上", placement:"top", order:1, htmlTemplate:"<p>上</p>"},
    {name:"首", placement:"top", htmlTemplate:"<p>{{v}}</p>", initialVariableState:{v:0}, variableState:{v:1}},
  ];
  const items=templates({uiTemplates:source});
  assert.deepEqual(items.map(item => item.name), ["首","上","下"]);
  assert.equal(renderTemplate(items[0]), "<p>0</p>");
  assert.equal(ctx.UiTemplatePreview.extractItems(source).length, 4);
  assert.equal(templates({uiTemplates:[source[0]]}).length, 0);
});

test("document injection precedes authored scripts and preserves the opaque sandbox", () => {
  const source='开场\n<!doctype html><html lang="zh"><head class="x"><script>start()</script></head><body>欢迎</body></html>\n尾声';
  const blocks=openingBlocks(source);
  assert.equal(blocks.length,3);
  const doc=frameDocument(blocks[1],"demo");
  assert.equal((doc.match(/<head\b/g)||[]).length,1);
  assert.equal((doc.match(/<html\b/g)||[]).length,1);
  assert.ok(doc.indexOf("window.triggerSlash") < doc.indexOf("start()"));
  assert.ok(doc.includes("ResizeObserver"));
  assert.match(component.template,/sandbox="allow-scripts/);
  assert.doesNotMatch(component.template,/allow-same-origin|allow-top-navigation|v-html|allow-popups-to-escape-sandbox/);
  assert.ok(component.template.includes(':srcdoc="frame.srcdoc"'));
});

test("multi-template rendering respects RP-Hub order, initial state and escaping", ()=>{
  const items=templates({uiTemplates:[
    {name:"标题",htmlTemplate:"<h1>{{name}}</h1>",initialVariableState:{name:"A<B"},variableState:{name:"old"},order:1},
    {name:"队伍",htmlTemplate:"{{#each heroes}}{{@number}} {{name}}{{/each}}",variables:{heroes:[{name:"舟"}]},order:9}
  ]});
  assert.equal(renderTemplate(items[0]),"1 舟");
  assert.equal(renderTemplate(items[1]),"<h1>A&lt;B</h1>");
  assert.equal(renderTemplate(null),"");
});

test("only the current opaque document can resize its own frame",()=>{
  const frame={contentWindow:{},dataset:{rphFrameId:"active"},style:{}};
  const stage={querySelectorAll:()=>[frame]};
  const evt={origin:"null",source:frame.contentWindow,data:{frameId:"active",type:"rph_iframe_resize",height:820}};
  assert.equal(sourceFrame(evt,stage),frame);
  assert.equal(sourceFrame({...evt,source:{}},stage),undefined);
  assert.equal(sourceFrame({...evt,data:{frameId:"previous"}},stage),undefined);
  assert.equal(sourceFrame({...evt,origin:"https://example.org"},stage),null);
  const host={$refs:{stage}};
  for(const [height,expected] of [[820,820],[300,300],[Infinity,300],[80000,50000],[-3,1]]) {
    component.methods.receive.call(host,{...evt,data:{...evt.data,height}});
    assert.equal(frame.style.height,expected+"px");
  }
});

test("expanded mode keeps the same srcdoc generation and dialog body",()=>{
  const events=[];
  const stage={close:()=>events.push("close"), show:()=>events.push("inline"), showModal:()=>events.push("modal")};
  const host={...component.data(), $refs:{stage,body:{scrollTop:145}}, $nextTick(fn){fn()}};
  component.methods.toggle.call(host);
  assert.ok(host.expanded);
  component.methods.toggle.call(host);
  assert.ok(!host.expanded);
  assert.deepEqual(events,["close","modal","close","inline"]);
  assert.equal(host.generation,0);
  assert.equal(host.$refs.body.scrollTop,145);
});

test("inline jQuery openers receive the pinned library before their own script",()=>{
  const page=frameDocument({html:'<script>$(function(){ window.ready = true; })</script>'},"inline");
  assert.ok(page.includes('<script src="/jquery-3.7.1.min.js"></script>'));
  assert.ok(page.indexOf('jquery-3.7.1.min.js')<page.indexOf('$(function'));
  assert.ok(!frameDocument({html:'<b>plain</b>'},"plain").includes('jquery-3.7.1.min.js'));
  assert.equal(require('node:crypto').createHash('sha256').update(asset('jquery-3.7.1.min.js')).digest('base64'),'/JqT3SQfawRcv/BIHPThkBvs0OEvtFFmqPF/lYI/Cxo=');
});

test("full HTML introductions retain the hidden excerpt, layout, scripts and isolated scroll bridge", () => {
  const html = '<!doctype html><html lang="zh-CN"><head><style>.container{color:teal}</style></head>' +
    '<body><p hidden>摘要</p><section class="container"><button onclick="fit()">展开</button></section>' +
    '<script>function fit(){} new ResizeObserver(fit).observe(document.body);fit();</script></body></html>';
  const intro = component.descriptionBlocks(html);
  assert.equal(intro.length, 1);
  assert.equal(intro[0].html, html);
  const host = { intro, generation: 0 };
  host.blocks = component.computed.blocks.call(host);
  assert.equal(component.computed.label.call(host), "作品简介");
  const [{ srcdoc }] = component.computed.frames.call(host);
  assert.equal((srcdoc.match(/<head>/g) || []).length, 1);
  assert.ok(srcdoc.includes(html.slice(html.indexOf("<style>"))));
  assert.ok(srcdoc.includes("rph_scroll"));
  assert.ok(srcdoc.indexOf("rph_iframe_resize") < srcdoc.indexOf("function fit()"));
  assert.ok(!srcdoc.includes(".reality-panel"), "don't override the author's own container sizes");
  assert.match(component.template, /referrerpolicy="no-referrer" credentialless/);
  assert.doesNotMatch(component.template, /allow-same-origin|allow-top-navigation|v-html/);
});

test("old introduction blocks and mixed Markdown keep their boundaries", () => {
  const parse = component.descriptionBlocks;
  const body = '<div style="color:red">正文</div>';
  assert.equal(parse(body)[0].html, body);
  assert.equal(parse('&lt;div style=&quot;color:red&quot;&gt;正文&lt;/div&gt;')[0].html, body);
  for (const lang of ["html", "xml", ""]) {
    const blocks = parse("**说明**\n\n```" + lang + "\n" + body + "\n```\n\n尾声");
    assert.equal(blocks.length, 3);
    assert.match(blocks[0].html, /<strong>说明<\/strong>/);
    assert.equal(blocks[1].html, body);
    assert.match(blocks[2].html, /尾声/);
  }
  for (const basic of [
    "", "普通简介", "**提示**\n\n![图](https://example.org/a.png)\n[出处](https://example.org/)",
    '<img src="picture.webp" alt="图">', "<details><summary>故事</summary>背景</details>",
    "```js\n<div>只显示代码</div>\n```", "用 `<style>` 表示样式",
  ]) assert.equal(parse(basic), null, basic);
});

test('简介按完整高度显示，页面里不再套一层滚动', () => {
    const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../public/square-reader.css'), 'utf8');
    const rules = [...css.matchAll(/([^{}]*\.wx-frame-body[^{}]*)\{([^{}]*)\}/g)];
    for (const [, selector, body] of rules)
        assert.ok(!/max-height|overflow(?:-y)?:\s*(?:auto|scroll|hidden)/.test(body), selector.trim() + ' 不能限制高度');
});

test('量过的高度按内容和宽度记住，重新打开时直接用', () => {
    const make = (width) => {
        const el = { dataset: { rphFrameId: 'a' }, style: {}, clientWidth: width, offsetHeight: 520, contentWindow: {}, parentElement: null };
        const frames = [{ id: 'a', html: '<!doctype html><p>同一份</p>' }];
        const stage = { querySelectorAll: () => [el] };
        return { el, vm: { ...component.methods, frames, $refs: { stage } } };
    };
    const first = make(665);
    first.vm.prepare();
    assert.equal(first.el.style.height, undefined);
    first.vm.receive({ origin: 'null', source: first.el.contentWindow, data: { type: 'rph_iframe_resize', frameId: 'a', height: 1411 } });
    assert.equal(first.el.style.height, '1411px');
    assert.equal(first.el.dataset.ready, 'yes');
    const again = make(665);
    again.vm.prepare();
    assert.equal(again.el.style.height, '1411px', '同样宽度直接用上次的高度');
    const phone = make(390);
    phone.vm.prepare();
    assert.equal(phone.el.style.height, undefined, '宽度不同要重新量');
});
