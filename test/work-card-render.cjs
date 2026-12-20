// 用项目自带 Vue 挂载真实卡面与插槽。其他子组件保留为节点，便于断言它们收到的参数和事件。
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const read = name => readFileSync(join(__dirname, "../public", name), "utf8");
const Vue = vm.runInNewContext(read("vue.global.js") + "\nVue");
const node = type => ({ type, props: {}, children: [] });
const renderer = Vue.createRenderer({
  createElement: node, createText: text => ({ text }), createComment: () => node("comment"),
  patchProp(el, key, old, next) { el.props[key] = next; },
  insert(el, parent, before) {
    const at = parent.children.indexOf(before);
    parent.children.splice(at < 0 ? parent.children.length : at, 0, el);
  },
  setElementText(el, text) { el.text = text; },
});
const compile = source => Vue.compile(source, {
  decodeEntities: s => s,
  isCustomElement: tag => tag === "ico" || (tag.startsWith("square-") && tag !== "square-work"),
  hoistStatic: false,
});
function definitions() {
  const components = {}, api = {};
  const ctx = vm.createContext({
    window: {}, AbortController, SquareAPI: api,
    Vue: { createApp: () => ({
      config: { globalProperties: {} }, mount() {}, directive() {}, component(name, def) { components[name] = def; },
    }) },
    sectionsMixin: {}, hubMixin: {}, readingMixin: {}, remoteMixin: {}, noticeMixin: {},
    SquareDraw: {}, SquareDiscussion: {},
  });
  for (const file of ["square-catalog.js", "square-reader.js", "square.js"]) {
    vm.runInContext(readFileSync(join(__dirname, "../public", file), "utf8"), ctx, { filename: file });
  }
  return { components, api, ctx };
}
const component = definitions().components["square-work"];
component.render = compile(component.template);
const template = vm.runInNewContext(read("square-draw.js") + "\nSquareDraw.template");
const start = template.indexOf('<section class="wx-draw-results"');
const draw = compile(template.slice(start, template.indexOf("</section>", start) + 10));
function nodes(el) {
  return [el, ...(el.children || []).flatMap(nodes)];
}
function mount(render) {
  const root = node("root");
  const app = renderer.createApp({ render });
  app.component("square-work", component);
  app.directive("cover", {});
  app.config.globalProperties.$cover = card => card.cover;
  app.mount(root);
  return nodes(root);
}
const results = state => mount(() => draw(state, []));
const single = props => mount(() => Vue.h(component, props));
module.exports = { definitions, results, single, nodes };
