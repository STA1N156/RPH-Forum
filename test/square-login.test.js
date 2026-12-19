const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const read = file => readFileSync(join(__dirname, "../public", file), "utf8");

async function workspace(intent, back = "/?v=5#home", logged = false) {
  const navigations = [], panels = [], watches = [];
  const browser = { URL, URLSearchParams, setTimeout, clearTimeout,
    document: { referrer: "", addEventListener() {} }, scrollTo() {},
    location: { origin: "https://test.invalid", search: "?" + new URLSearchParams({ open:intent, back }),
      assign(url) { navigations.push(url); }, replace(url) { navigations.push(url); } },
    history: { replaceState(_, title, url) { panels.push(new URL(url, browser.location.origin).searchParams.get("open")); } },
    Vue: { reactive: x => x, nextTick: f => Promise.resolve().then(f) } };
  browser.window = browser;
  const shell = vm.runInNewContext(read("studio-shell.js") + "\nStudioShell", browser);
  const app = { isLoggedIn: logged, showEmailBindModal: false, showUserAuthModal: false,
    currentTab: "all", contentSection: "all",
    openNewApiModal() { panels.push("earnings"); },
    openUserSettingsModal() { panels.push("settings"); },
    $watch(fn, cb) { if (String(fn).includes("vm.showUserAuthModal") && String(fn).includes("vm.isLoggedIn")) watches.push([fn,cb]); },
  };
  shell.bind(app);
  await shell.start();
  assert.equal(watches.length, 1);
  const state = async (logged, auth, bind) => {
    Object.assign(app, { isLoggedIn: logged, showUserAuthModal: auth, showEmailBindModal: bind });
    await watches[0][1](watches[0][0]());
  };
  return { app, studio:shell.studio, navigations, panels, state };
}

test("从首页以访客身份登录，登录成功停留在工作台，重开登录链接不会自动跳回首页", async () => {
  for (const intent of ["login","register","forgot"]) {
    const w = await workspace(intent);
    assert.equal(w.app.showUserAuthModal,true);
    await w.state(false,true,false);
    await w.state(true,false,false);
    assert.deepEqual(w.navigations,[]);
    assert.deepEqual(w.panels,["overview"]);
  }
  const restored = await workspace("login", "/?v=5#home", true);
  assert.deepEqual(restored.panels, ["overview"]);
  assert.deepEqual(restored.navigations, []);
});

test("访客打开收益后登录，先等绑定邮箱再继续；从作品登录只回到对应作品一次", async () => {
  const w = await workspace("earnings");
  assert.equal(w.app.showUserAuthModal,true);
  await w.state(true,false,true);
  assert.deepEqual(w.panels,[]);
  await w.state(true,false,false);
  assert.deepEqual(w.panels,["earnings"]);
  assert.deepEqual(w.navigations,[]);
  const detail = await workspace("login","/?v=5#card/story");
  await detail.state(true,false,false);
  await detail.state(true,false,false);
  assert.deepEqual(detail.navigations,["/?v=5#card/story"]);
});

test("工作台恢复登录复用启动请求，载入期间切换账号使用当前身份", async () => {
  let version = "first", reads = 0;
  const ctx = { localStorage: { getItem(k) {
    if (k === "user_token") { reads++; return version; }
    return version;
  } }, fetch: async url => ({url}) };
  const source = read("studio.html").match(/<script>([\s\S]*?)<\/script>/)[1];
  const session = vm.runInNewContext(source + "\nfirstSession",ctx);
  assert.equal(session.initial(),"first");
  assert.equal((await session.user("first")).url,"/api/user/me");
  assert.equal(reads,1);
  version = "second";
  assert.equal(session.initial(),"second");
});

test("连续切卡取消无人使用的请求，保留共用请求，旧请求结算不删除同一卡的新请求", async () => {
  const requests = [];
  const acquire = vm.runInNewContext(read("square-reader.js") + "\nfetchDetail", { AbortController,
    SquareAPI: { getCard(id,signal) { return new Promise(resolve => requests.push({id,signal,resolve})); } } });
  const one = acquire("a"), two = acquire("a");
  assert.equal(requests.length,1);
  one.release();
  assert.equal(requests[0].signal.aborted,false);
  two.release();
  assert.equal(requests[0].signal.aborted,true);
  const next = acquire("a");
  requests[0].resolve({});
  await one.promise;
  assert.equal(acquire("a").promise, next.promise);
  requests[1].resolve({});
  await next.promise;
});

test("小封面按需使用已有尺寸，分级占位图和本地样本地址不变", () => {
  const coverAt = vm.runInNewContext(read("square-catalog.js")+"\ncoverAt");
  for (const size of [240,352,480]) {
    assert.equal(coverAt("/api/cards/demo/thumbnail?w=480",size),"/api/cards/demo/thumbnail?w="+size);
    for (const url of ["/samples/demo.webp","/r18-cover.svg?v=1"])
      assert.equal(coverAt(url,size),url);
  }
});

test("浏览器拒绝保存时，不误通知其他标签页，也不把当前登录带回访客页", async () => {
  const code = read("studio-core.js");
  const storage = code.slice(code.indexOf("const safeStorage ="), code.indexOf("const CardTransferProgress ="));
  const keys = [];
  const save = vm.runInNewContext(storage + "\nstoreLoginChange", { localStorage: {
    setItem(k) { keys.push(k); throw new Error("存储不可用"); },
  }});
  const w = await workspace("login", "/?v=5#card/story");
  w.studio.loginStored = save("demo");
  await w.state(true,false,false);
  assert.equal(w.studio.loginStored,false);
  assert.deepEqual(keys,["user_token"]);
  assert.deepEqual(w.navigations,[]);
  assert.deepEqual(w.panels,["overview"]);
});

test("收益或打赏加载失败可单独重试，错误时不冒充零余额和空记录", async () => {
  const code = read("studio-core.js");
  const block = code.slice(code.indexOf("const loadNewApiReward ="), code.indexOf("const bindNewApiUser ="));
  const ref = value => ({value});
  let good = false;
  const ctx = {ref, userToken:ref(true),currentUser:ref({id:1}),userAuthHeaders:()=>({}),
    newApiRewardLoading:ref(false),newApiReward:{},rewardError:ref(""),newApiForm:{},
    tipsLoading:ref(false),tipsError:ref(false),tipsRequest:0,rewardRequest:0,
    clampCookieAmount:n=>n, API_BASE:"",
    fetch:async url=>({ok:good,json:async()=>!good?{}:url.endsWith("/tips")?{items:[]}:{available_cookies:0}})};
  const {loadNewApiReward,loadReceivedTips} = vm.runInNewContext(block+"\n({loadNewApiReward,loadReceivedTips})",ctx);
  await Promise.all([loadNewApiReward(), loadReceivedTips()]);
  assert.ok(ctx.rewardError.value);
  assert.equal(ctx.tipsError.value,true);
  assert.equal(ctx.newApiReward.available_cookies,undefined);
  good=true;
  await Promise.all([loadNewApiReward(), loadReceivedTips()]);
  assert.equal(ctx.rewardError.value,"");
  assert.equal(ctx.tipsError.value,false);
  assert.equal(ctx.newApiReward.available_cookies,0);
});
