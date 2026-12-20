const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const origin = "https://plaza.invalid";
const path = "/api/cards/cover_A-12/thumbnail";
const src = path + "?w=352";
const image = () => new Response("cover", { headers: { "Content-Type": "image/webp" } });

function setup(reply = image, token = "fixture-user") {
  const local = { user_token: token }, requests = [];
  const ctx = vm.createContext({
    URL, URLSearchParams, Blob, AbortController,
    location: { origin, reloads: 0, reload() { this.reloads++; } },
    localStorage: { getItem: key => local[key] ?? null },
    Vue: { reactive: value => value },
    addEventListener() {},
    fetch: async (url, options) => {
      requests.push({ url: new URL(url, origin).href, options });
      return reply();
    },
  });
  ctx.window = ctx.parent = ctx;
  for (const file of ["square-discovery.js", "square-hub.js"]) {
    vm.runInContext(readFileSync(join(__dirname, "../public", file), "utf8"), ctx, { filename: file });
  }
  return { api: vm.runInContext("SquareAPI", ctx), requests, local, location: ctx.location };
}

test("封面只请求同源缩略图，登录凭据只随请求头发送，保留优先级和取消信号", async () => {
  const { api, requests } = setup();
  const { signal } = new AbortController();
  for (const width of [240, 352, 480]) {
    const source = path + "?w=" + width;
    const blob = await api.readCover(source, signal, "high");
    assert.ok(blob instanceof Blob);
    assert.equal(blob.type, "image/webp");
    assert.equal(await blob.text(), "cover");
    const { url, options } = requests.at(-1);
    assert.equal(url, origin + source);
    assert.equal(options.headers.Authorization, "Bearer fixture-user");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.priority, "high");
    assert.equal(options.signal, signal);
  }
  assert.equal(requests.length, 3);
  const guest = setup(image, "");
  await guest.api.readCover(src);
  assert.equal(guest.requests[0].options.headers.Authorization, undefined);
});

test("封面遇到外站地址、绝对地址、其他接口或不支持的参数时不发请求", async () => {
  const { api, requests } = setup();
  for (const address of [
    "https://other.invalid" + src, "//other.invalid" + src, origin + src,
    "/api/cards/cover_A-12/avatar?w=352", "/api/cards/cover_A-12/download/file",
    "/api/cards/other/../cover_A-12/thumbnail?w=352", "/api/cards/a%2Fb/thumbnail?w=352",
    path, path + "?w=800", src + "&revision=1", src + "#detail",
  ]) {
    await assert.rejects(api.readCover(address), address);
  }
  assert.equal(requests.length, 0);
});

test("封面请求拒绝未成功的响应和误返回的 HTML", async () => {
  for (const [status, type] of [[404, "image/webp"], [503, "image/webp"], [200, "text/html"]]) {
    const { api, requests } = setup(() => new Response("error", { status, headers: { "Content-Type": type } }));
    await assert.rejects(api.readCover(src), { status });
    assert.equal(requests.length, 1);
  }
});

test("读取封面正文期间换号，旧图片不返回，后续请求不再携带旧凭据", async () => {
  const response = image();
  const { api, local, requests, location } = setup(() => response);
  const read = response.blob.bind(response);
  response.blob = async () => {
    const blob = await read();
    local["plaza-account-change-v1"] = "next-account";
    return blob;
  };
  await assert.rejects(api.readCover(src));
  assert.equal(location.reloads, 1);
  await assert.rejects(api.readCover(src));
  assert.equal(requests.length, 1);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
function renderer(readCover) {
  const urls = [], released = [], observers = [];
  class Observer {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    unobserve() {}
    disconnect() { this.closed = true; }
    show(target) { this.callback([true, false, true].map(isIntersecting => ({ target, isIntersecting }))); }
  }
  const { bind, create } = vm.runInNewContext(
    readFileSync(join(__dirname, "../public/square-catalog.js"), "utf8") +
      "\n;({bind:squareCoverBinding,create:squareCoverDirective})",
    {
      URL: { createObjectURL: () => "blob:" + urls.push(1), revokeObjectURL: url => released.push(url) },
      AbortController, setTimeout, clearTimeout, IntersectionObserver: Observer,
    },
  );
  const dom = create({ token: () => true, readCover });
  const img = (loading = "eager") => ({
    classList: { remove() {} }, closest() { return null; }, complete: true,
    getAttribute(k) { return k === "loading" ? loading : this[k]; },
    setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; },
    addEventListener(k, f) { this[k] = f; }, removeEventListener(k) { delete this[k]; },
  });
  const update = (el, card) => dom.updated(el, { value: bind(card, 352) });
  return { urls, released, observers, img, update, remove: dom.beforeUnmount };
}
const rated = { is_r18: true, cover: path + "?w=480" };

test("旧内核只有 loading 属性时也按需加载，遮罩不取原图，重复交叉通知不重复创建地址", async () => {
  const reads = [];
  const r = renderer(async url => { reads.push(url); return new Blob(); });
  const el = r.img("lazy");
  const card = { ...rated, _r18: rated, cover: "/r18-cover.svg?v=1" };
  r.update(el, card);
  assert.equal(el.src, undefined);
  r.observers[0].show(el);
  assert.equal(el.src, card.cover);
  assert.equal(reads.length, 0);
  Object.assign(card, rated, { _r18: null });
  r.update(el, card);
  r.observers[0].show(el);
  assert.equal(reads.length, 0);
  r.observers[1].show(el);
  await flush();
  r.update(el, card);
  assert.deepEqual(reads, [src]);
  assert.equal(el.src, "blob:1");
  assert.equal(r.urls.length, 1);
  r.remove(el);
  assert.deepEqual(r.released, ["blob:1"]);
  assert.ok(r.observers.every(o => o.closed));
});

test("详情两层共享请求，最后离开才取消，切卡不会被上张卡的慢响应覆盖", async () => {
  let finish;
  const signals = [];
  const r = renderer((_, signal) => {
    signals.push(signal);
    return new Promise(resolve => { finish = resolve; });
  });
  const a = r.img(), b = r.img();
  r.update(a, rated);
  r.update(b, rated);
  assert.equal(signals.length, 1);
  r.remove(a);
  assert.equal(signals[0].aborted, false);
  r.update(b, { cover: "/samples/demo.webp" });
  assert.equal(signals[0].aborted, true);
  finish(new Blob());
  await flush();
  assert.equal(b.src, "/samples/demo.webp");
  assert.equal(r.urls.length, 0);
  r.remove(b);
});

test("临时故障只补一次，拒绝访问直接显示占位，普通图优先原生加载", async () => {
  for (const status of [503, 404]) {
    let attempts = 0;
    const r = renderer(async () => {
      if (++attempts === 1) throw Object.assign(Error(), { status });
      return new Blob();
    });
    const el = r.img();
    r.update(el, rated);
    await flush();
    assert.equal(attempts, status === 503 ? 2 : 1);
    assert.equal(el.src, status === 503 ? "blob:1" : "/wanxiang.svg?v=3");
    r.remove(el);
  }
  let attempts = 0;
  const r = renderer(async () => { attempts++; throw Error("offline"); });
  const el = r.img();
  r.update(el, { cover: rated.cover });
  assert.equal(el.src, src);
  assert.equal(attempts, 0);
  el.error();
  await flush();
  assert.equal(attempts, 1);
  assert.equal(el.src, "/wanxiang.svg?v=3");
  assert.equal(el.error, undefined);
  r.remove(el);
});
