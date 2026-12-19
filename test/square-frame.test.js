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
