// 同一部作品在各栏共用对象。普通栏提供短简介，最近更新只额外提供更新说明。
function copyShortSummary(card, row) {
  if (!row.list_copy) return;
  card.list_copy = row.list_copy;
  (card._r18 || card).text = row.text;
  card.rawText = row.rawText;
  card.hay = row.hay;
}

function mergeShelfCopy(card, row, key, confirmed) {
  if (row.is_r18 && !card.is_r18) {
    card.is_r18 = true;
    if (confirmed === false) SquareR18.lock(card);
  }
  if (key !== "releases") {
    if (card.feedRanks?.releases) copyShortSummary(card, row);
    return;
  }
  const update = "releaseUpdate" in row ? row.releaseUpdate : row.list_copy?.update;
  // 分区切换会先清空排名，分级确认会原地解锁。两个状态都随当前卡片读取。
  Object.defineProperty(card, "releaseUpdate", {
    configurable: true,
    get() { return this.feedRanks?.releases && !this._r18 && update?.text ? update : null; },
  });
}

// Use the same bearer and HTTP routes as the RPH forum. No session data enters a card frame.
const SquareAPI = (() => {
  const lab =
    location.hostname === "127.0.0.1" || location.hostname === "localhost";
  function stored(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  // 页面只在初始化时读取一次登录凭据。之后的请求和回执只检查工作台的变更标记。
  // 浏览器扩展可能在加载完成后限制存储访问，读取不到不代表用户退出。
  const changeKey = "plaza-account-change-v1";
  const pageChange = stored(changeKey);
  const pageToken = stored("user_token") || "";
  const token = () => Boolean(pageToken);
  // 只用于在首屏请求前找到当前账号在本机的偏好，实际身份仍由服务端核对。
  const viewerKey = "wanxiang-viewer-v1";
  let owner = pageToken ? null : "guest";
  if (pageToken) {
    try {
      const cached = JSON.parse(stored(viewerKey));
      if (cached?.id && cached.change === pageChange) owner = cached.id;
    } catch {}
  }
  const partitionKey = () => owner ? "wanxiang-partitions-v1:" + owner : "";
  function readPartitions() {
    try { return owner ? JSON.parse(stored(partitionKey())) : null; }
    catch { return null; }
  }
  function bindViewer(id) {
    if (!id || !pageToken || owner === id) return false;
    owner = id;
    try { localStorage.setItem(viewerKey, JSON.stringify({ id, change: pageChange })); } catch {}
    return true;
  }
  let reloading = false;
  // 改名和换头像可能在同一次保存里进行。此时停止沿用旧身份，
  // 等本页表单结束再刷新；其他标签页换号仍立即处理。
  let formURL = "", pendingChange = false;
  function trackForm(url) { formURL = url; }
  function ensureAccount(event) {
    if (reloading) return false;
    // 旧工作台仍可能只写 user_token。用原生变更通知兼容它，忽略重复通知。
    const changed = event && (
      (event.key === "user_token" && "newValue" in event && (event.newValue || "") !== pageToken) ||
      (event.key === null && pageToken)
    );
    const current = stored(changeKey);
    if (!pendingChange && !changed && (!current || current === pageChange)) return true;
    if (formURL && (!event || event.url === formURL)) {
      pendingChange = true;
      return false;
    }
    reloading = true;
    location.reload();
    return false;
  }
  function checkAccount() {
    if (!ensureAccount()) throw Error("登录状态已变更，正在刷新广场");
  }
  function accountHeaders() {
    checkAccount();
    return pageToken ? { Authorization: "Bearer " + pageToken } : {};
  }
  // 内嵌浏览器可能不带资源 Cookie。只对本站固定的缩略图接口附带当前账号。
  async function readCover(src, signal, priority) {
    if (!/^\/api\/cards\/[A-Za-z0-9_-]+\/thumbnail\?w=(?:240|352|480)$/.test(src))
      throw Error("封面地址无效");
    const response = await fetch(src, {
      headers: accountHeaders(), mode: "same-origin", redirect: "error",
      cache: "no-store", signal, priority,
    });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/"))
      throw Object.assign(Error("封面不可用"), { status: response.status });
    const blob = await response.blob();
    checkAccount();
    return blob;
  }
  // 广场自己的登录框：写下的内容和工作台登录后写的一样，其他标签页据此同步。
  function signIn(value, id) {
    const change = Date.now() + "-" + Math.random();
    try {
      localStorage.setItem("user_token", value);
    } catch {
      return false;
    }
    try { localStorage.setItem(viewerKey, JSON.stringify({ change, id })); } catch {}
    try { localStorage.setItem(changeKey, change); } catch {}
    return true;
  }
  async function logout() {
    checkAccount();
    if (!pageToken) return false;
    // 和工作台一样只清用户的资源 Cookie。成功是 204 空响应，不能按 JSON 解析。
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(new URL("/api/user/logout", location.origin), {
        method: "POST", signal: controller.signal,
      });
      if (res.status !== 204) throw Error("退出失败");
    } finally {
      clearTimeout(timer);
    }
    checkAccount();
    // 旧工作台可能只写登录凭据，变更通知也可能还在排队。不能清掉刚登录的新账号。
    const current = localStorage.getItem("user_token");
    if (current && current !== pageToken) return ensureAccount({ key: "user_token", newValue: current });
    localStorage.removeItem("user_token");
    try { localStorage.removeItem(viewerKey); } catch {}
    try { localStorage.removeItem("r18_confirmed"); } catch {}
    try { localStorage.setItem(changeKey, Date.now() + "-" + Math.random()); } catch {}
    // 当前标签页不会收到自己触发的 storage 事件。
    ensureAccount({ key: "user_token", newValue: null });
    return true;
  }
  // 列表和账号同步都可能卡在响应头之后。计时覆盖正文，切换筛选时仍听调用方的取消信号。
  async function requestJson(url, options) {
    const bounded = (!options.method || options.method === "GET") &&
      ["/api/cards", "/api/ui-templates", "/api/user/favorites", "/api/user/me", "/api/user/work-summary", "/api/auth/me"].includes(url.pathname);
    const caller = options.signal;
    const controller = bounded && typeof AbortController !== "undefined" && typeof setTimeout !== "undefined"
      ? new AbortController() : null;
    const cancel = () => controller.abort();
    let timer, expired = false;
    if (controller) {
      if (caller?.aborted) cancel();
      else caller?.addEventListener("abort", cancel, { once: true });
      options.signal = controller.signal;
      timer = setTimeout(() => { expired = true; cancel(); }, 15000);
    }
    try {
      const res = await fetch(url, options);
      const data = await res.json().catch(error => {
        if (options.signal?.aborted) throw error;
        return null;
      });
      checkAccount();
      // 账号被封禁：换到说明页。服务器已经记住这个浏览器，之后打开哪一页都一样。
      if (res.status === 403 && data?.code === "USER_BANNED") location.replace("/banned");
      return { res, data };
    } catch (error) {
      if (expired && !caller?.aborted) throw Error("加载超时，请重试");
      throw error;
    } finally {
      if (controller) {
        clearTimeout(timer);
        caller?.removeEventListener("abort", cancel);
      }
    }
  }
  let passwordRedirected = false;
  async function api(
    path,
    body,
    method = body === undefined ? "GET" : "POST",
    signal,
    asAdmin = false,
    priority = "auto",
  ) {
    if (asAdmin) checkAccount();
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || !/^\/(api|lab)\//.test(url.pathname))
      throw Error("无效路径");
    const headers = !asAdmin && url.pathname.startsWith("/api/") ? accountHeaders() : {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const { res, data } = await requestJson(url, {
      method,
      priority,
      signal,
      cache: "no-store",
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    // 账号被要求重设密码：交给创作中心弹出「设置新密码」，改完才能继续用广场。
    if (res.status === 403 && data?.code === "PASSWORD_CHANGE_REQUIRED" && !passwordRedirected) {
      passwordRedirected = true;
      const back = location.pathname + location.search + location.hash;
      location.assign("/studio.html?" + new URLSearchParams({ back }));
    }
    if (!res.ok || data === null)
      throw Object.assign(Error(data?.error || "请求未完成，请稍后重试"), { status: res.status });
    return data;
  }
  // 管理员与广场账号可同时登录。管理操作只使用服务端核验的管理会话。
  const adminApi = (path, body, method) => api(path, body, method, undefined, true);
  // A list page and the X-Total-Count header that the catalog sends with it.
  async function page(path, signal, asAdmin = false) {
    if (asAdmin) checkAccount();
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || !["/api/cards", "/api/ui-templates"].includes(url.pathname))
      throw Error("无效路径");
    const headers = asAdmin ? {} : accountHeaders();
    const { res, data } = await requestJson(url, { signal, cache: "no-store", headers });
    if (!res.ok || !Array.isArray(data))
      throw Error(data?.error || "作品加载失败，请稍后重试");
    const total = Number(res.headers.get("X-Total-Count")?.trim() || NaN);
    if (url.searchParams.get("count_only") === "1" && (!Number.isSafeInteger(total) || total < data.length))
      throw Error("待审数暂时无法获取");
    return {
      items: data,
      total: Number.isSafeInteger(total) && total >= data.length ? total : data.length,
    };
  }
  const authors = (q) =>
    api(
      "/api/authors/search?" +
        new URLSearchParams({ q: q.slice(0, 80), scope: "public" }),
    );
  let labData = false;
  const sampleIds = new Set();
  const previewId = "00000000-0000-4000-8000-000000000101";
  const href = (open, id = "", section = "") => {
    const back = new URLSearchParams({ v: "5" });
    const plaza = ["/", "/index.html"].includes(location.pathname);
    if (plaza) {
      for (const [key, value] of new URLSearchParams(location.search)) {
        if (["q", "tag", "any", "genre", "audience", "audiences", "only_r18", "exclude_r18", "feed", "sort", "ranking", "from"].includes(key))
          back.append(key, value);
      }
    }
    let hash = plaza ? location.hash : "";
    // 从详情转入审核时，返回原列表。重新打开详情会让审核台再次选卡。
    if ((section === "review" || open === "reviews") && hash.startsWith("#card/")) {
      hash = "#" + (back.get("from") || "home");
      back.delete("from");
    }
    const q = new URLSearchParams({ open, back: "/?" + back + hash });
    if (id) q.set("id", id);
    if (section) q.set("section", section);
    return "/studio.html?" + q;
  };
  const isolated = () => labData;
  const rules = SquareDiscovery.rules();
  // 与后续脚本和页面编译并行。和正常加载共用同一条请求，保留账号与屏蔽条件。
  let firstShelf = !lab && !readPartitions() && globalThis.document?.currentScript?.hasAttribute("data-preload-newest")
    ? shelf("newest").catch(() => null) : null;
  async function catalog(onShelf, partitions = "", signal) {
    const limits = rules.params.size ? "&" + rules.params : "";
    // 访客不看 R18；登录后照原广场按账号显示，封面要先确认年龄才露出。
    const signedIn = !!token();
    const r18 = signedIn ? "" : "&exclude_r18=1";
    if (lab)
      labData = await api("/lab/info")
        .then((r) => r.isolated)
        .catch(() => false);
    const map = new Map();
    if (labData && !partitions) {
      // Revalidate the snapshot so a refreshed sample is never hidden by the cache.
      for (const c of await fetch("/samples/cards.json", {
        cache: "no-cache",
      }).then((r) => r.json())) {
        sampleIds.add(c.id);
        map.set(c.id, { ...c, sample: true });
      }
      // Synthetic and newly approved works come from the real SQLite API.
      const live = await api(
        "/api/cards?view=list&limit=42&sort=newest" + r18 + limits,
      );
      for (const c of live) if (!map.has(c.id)) map.set(c.id, c);
      if (!map.has(previewId)) {
        const sample = new URLSearchParams({ sort: "lookup", view: "list", ids: JSON.stringify([previewId]) });
        const example = (await api("/api/cards?" + sample).catch(() => []))[0];
        if (example) map.set(previewId, example);
      }
    }
    // 每栏各自取，一栏出错只空那一栏（页面上有重试），全部出错才算整页加载失败。
    const failed = [];
    if (!labData || partitions) {
      const keys = Object.keys(sectionNames);
      const newest = partitions ? null : firstShelf;
      firstShelf = null;
      // 首屏两栏各取各的，谁先到谁先显示。下面几栏一次取齐，取不到再一栏一栏地取。
      const order = ["newest", "releases", "daily", "featured", "weekly", "monthly"];
      keys.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const lower = keys.slice(2);
      let together;
      const load = async (key) => {
        if (signal?.aborted) return;
        let list;
        try {
          if (lower.length > 1 && lower.includes(key))
            list = (await (together ||= shelves(lower, partitions, signal).catch(() => null)))?.[key];
          if (!Array.isArray(list))
            list = await (key === "newest" && newest ? newest : shelf(key, partitions, signal));
          if (!Array.isArray(list)) throw Error("作品加载失败");
        } catch {
          failed.push(key);
          onShelf?.(key, null);
          return;
        }
        const rows = onShelf ? new Map() : map;
        prepareCatalog(list.filter(c => publicCard(c, signedIn))).forEach((c, i) => {
          if (!rows.has(c.id)) rows.set(c.id, { ...c, feedRanks: {} });
          const card = rows.get(c.id);
          // Only newest supplies the first publication date. It may arrive last.
          if (key === "newest") card.first_approved_at = c.first_approved_at;
          mergeShelfCopy(card, c, key);
          card.feedRanks[key] = i + 1;
        });
        if (onShelf) onShelf(key, [...rows.values()]);
      };
      // 先让首屏拿到连接。首屏任一栏完成就取下面的，慢请求最多挡 250 毫秒。
      const first = keys.slice(0, 2).map(load);
      if (lower.length && typeof setTimeout !== "undefined") {
        let timer;
        const delay = new Promise(resolve => { timer = setTimeout(resolve, 250); });
        try { await Promise.race([...first, delay]); }
        finally { clearTimeout(timer); }
      }
      await Promise.all([...first, ...lower.map(load)]);
      if (failed.length === keys.length) throw Error("作品加载失败");
    }
    let result = [...map.values()];
    if (labData && !partitions) {
      result = prepareCatalog(result.filter(c => publicCard(c, signedIn)));
      for (const card of result)
        if (card.feedRanks?.releases) mergeShelfCopy(card, card, "releases");
    }
    result.failed = failed;
    return result;
  }
  const publicCard = (c, signedIn) =>
    rules.allows(c, signedIn) &&
    (!c.review_status || c.review_status === "approved");
  // 首页各栏共用的条件：前 42 部，加上屏蔽设置、分区和访客限制。
  function shelfLimits(partitions) {
    return "limit=42" + (token() ? "" : "&exclude_r18=1") +
      (rules.params.size ? "&" + rules.params : "") + (partitions ? "&" + partitions : "");
  }
  // 首页某一栏（最新上架、本周热门……）。
  function shelf(key, partitions = "", signal) {
    const excerpt = key === "releases" ? "&excerpt=expanded" : "";
    const priority = key === "newest" || key === "releases" ? "high" : "low";
    return api("/api/cards?view=list&shelf=1&sort=" + key + excerpt + "&" + shelfLimits(partitions), undefined, "GET", signal, false, priority);
  }
  // 几栏一起取，返回 { 栏目: 作品 }。
  function shelves(keys, partitions, signal) {
    return api("/api/card-shelves?sorts=" + keys.join(",") + "&" + shelfLimits(partitions), undefined, "GET", signal, false, "low");
  }
  // 单独重取一栏：按原顺序给出这一栏的作品。
  async function reloadShelf(key, partitions, signal) {
    const signedIn = !!token();
    const list = (await shelf(key, partitions, signal)).filter((c) => publicCard(c, signedIn));
    return prepareCatalog(list).map((c, i) => ({ card: c, rank: i + 1 }));
  }
  async function getCard(id, signal) {
    const c = await api("/api/cards/" + encodeURIComponent(id), undefined, "GET", signal);
    if (labData && sampleIds.has(id)) {
      try {
        c._display = await api("/lab/public/" + encodeURIComponent(id), undefined, "GET", signal);
      } catch {
        c.previewUnavailable = true;
      }
    }
    const d = c._display || {};
    return {
      ...c,
      _display: d,
      description: d.description || c.description,
      personality: d.personality || "",
      templates: UiTemplatePreview.forCardPreview(d.uiTemplates).map(t => t.name),
      metrics: c,
    };
  }
  const host = Vue.reactive({ origin: null });
  let pending = null;
  window.addEventListener("message", (e) => {
    if (window.parent === window || e.source !== window.parent) return;
    if (
      e.data?.type === "RPHUB_IMPORT_READY" &&
      (host.origin === null || host.origin === e.origin)
    )
      host.origin = e.origin;
    if (
      e.origin === host.origin &&
      e.data?.type === "RPHUB_IMPORT_RESULT" &&
      pending &&
      e.data.requestId === pending.id
    ) {
      if (e.data.error) pending.reject(Error(e.data.error));
      else pending.resolve(e.data.name);
    }
  });
  if (window.parent !== window)
    window.parent.postMessage({ type: "RPH_FORUM_READY" }, "*");
  // charged(receipt)：服务端一记账就回报新的下载次数，之后取文件或导入失败也不会让页面上的次数过期。
  let importingCard = false;
  async function transfer(c, importing, charged, asAdmin = false, progress = () => {}) {
    if (importing && host.origin === null) throw Error("请从 RP-Hub 打开广场");
    if (importingCard) throw Error("上一张卡仍在导入");
    if (!importing) {
      const receipt = await (asAdmin ? adminApi : api)("/api/cards/" + c.id + "/download", { delivery: "browser" });
      charged?.(receipt);
      const url = new URL(receipt.download_url, location.origin);
      if (url.origin !== location.origin || url.pathname !== "/api/cards/" + c.id + "/download/file")
        throw Error("下载地址无效");
      const a = document.createElement("a");
      a.href = url.href;
      a.download = c.name + ".png";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return receipt;
    }
    // 从确认起锁住本次导入，切换作品再点也不会为另一张卡扣次数。
    importingCard = true;
    let timer;
    try {
      checkAccount();
      const headers = asAdmin ? {} : accountHeaders();
      const { receipt, buffer } = await CardImport.receive({
        id: c.id, headers, progress,
        prepare: async signal => {
          const result = await CardImport.request(c.id, headers, signal);
          checkAccount();
          charged?.(result.data);
          return result;
        },
      });
      checkAccount();
      progress({ phase: "saving", loaded: buffer.byteLength });
      receipt.imported_name = await new Promise((resolve, reject) => {
        const id = crypto.randomUUID();
        pending = { id, resolve, reject };
        timer = setTimeout(
          () => reject(Error("导入结果确认超时，请先查看角色库，避免重复导入")),
          60000,
        );
        window.parent.postMessage(
          { type: "RPH_FORUM_IMPORT_CARD", requestId: id, buffer },
          host.origin === "null" ? "*" : host.origin,
          [buffer],
        );
      });
      return receipt;
    } finally {
      importingCard = false;
      pending = null;
      clearTimeout(timer);
    }
  }
  return {
    rules,
    api,
    readCover,
    adminApi,
    page,
    authors,
    token,
    partitionKey, readPartitions, bindViewer,
    logout,
    signIn,
    ensureAccount, trackForm,
    href,
    isolated,
    catalog,
    reloadShelf,
    getCard,
    transfer,
    host,
    previewId,
  };
})();
const spaceForms = Object.freeze({
  settings: "个人设置", covers: "换主页封面", blocks: "屏蔽设置", earnings: "创作收益", tags: "标签库",
  upload: "投稿角色卡", "template-upload": "发布 UI 模板", login: "登录", register: "注册", forgot: "找回密码",
});
// 内嵌表单共用同一个网址，浏览器取一次就能反复用。打开哪个表单、第几次打开写在 # 后面，
// storage 事件的来源地址带着它，仍能分清是哪一个弹窗写的。
const formPage = (name, base) =>
  new URL("/studio.html?form=1#open=" + name + "&dialog=" + base, location.origin).href;
const spaceBlocksChanged = () =>
  String(SquareDiscovery.rules().params) !== String(SquareAPI.rules.params);
const guestHintKey = "wanxiang-guest-hint-v1";
function guestHintSeen() {
  try { return sessionStorage.getItem(guestHintKey) === "1"; } catch { return false; }
}
const hubMixin = {
  data: () => ({
    user: null,
    admin: false,
    adminChecked: false,
    guestHintDismissed: guestHintSeen(),
    lab: false,
    otherSaved: [],
    savedError: false,
    savedRetrying: false,
    remoteSaved: [],
    remoteFollows: [],
    busySync: false,
    spaceForm: null,
    signin: { username: "", password: "", visible: false, busy: false, error: "" },
  }),
  computed: {
    offerGuestLogin() {
      return this.ready && this.adminChecked && !this.guestHintDismissed &&
        !this.user && !this.admin && !SquareAPI.token() &&
        (this.home || this.catalogTab) && !this.drawer && !this.suggest &&
        !this.modal && !this.noticeShown && !(this.home && this.resumeOffer);
    },
    savedIds() {
      return this.user ? this.remoteSaved : this.p.saved;
    },
    followedIds() {
      return this.user ? this.remoteFollows : this.p.follows;
    },
    readerPrefs() {
      return { ...this.p, saved: this.savedIds, follows: this.followedIds };
    },
    previewExample() {
      return this.byId.get(SquareAPI.previewId);
    },
  },
  methods: {
    dismissGuestLogin() {
      this.guestHintDismissed = true;
      try { sessionStorage.setItem(guestHintKey, "1"); } catch {}
    },
    spacePosition() {
      return {
        account: this.user?.id ?? null,
        scrollTop: this.panel.scrollTop || 0,
        more: !!this.panel.querySelector?.(".hub-more")?.open,
      };
    },
    openSpaceAt(position) {
      this.open("我的空间", { returning: true });
      if (!position) return;
      Vue.nextTick(() => {
        if (this.modal !== "我的空间") return;
        const more = this.panel.querySelector?.(".hub-more");
        if (more) more.open = position.more;
        this.panel.scrollTop = position.scrollTop;
      });
    },
    restoreSpace() {
      if (!history.state?.spaceReturn) return;
      // 一次性消费，刷新、切换账号或再次后退时不复活已关掉的菜单。
      const { spaceReturn, ...page } = history.state;
      history.replaceState(page, "");
      if (this.panel?.open || spaceReturn.account !== (this.user?.id ?? null)) return;
      this.openSpaceAt(spaceReturn);
    },
    // 表单复用工作台的同源控件。外层列表、详情、菜单均保持挂载。
    openSpaceForm(name, forward = false) {
      if (!Object.prototype.hasOwnProperty.call(spaceForms, name) || !this.$refs?.spaceDialog) return false;
      if (this.spaceForm) return true;
      if (!forward) {
        if (this.detailOpen) this.rememberDetail();
        else this.rememberView();
        // 标记紧邻的底页。跨多条历史时仍要恢复真正的目标页。
        const page = this.detailOpen ? history.state : this.pageState();
        const spaceBase = Date.now().toString(36) + Math.random().toString(36).slice(2);
        history.replaceState({ ...page, spaceBase }, "");
        const spaceMenu = this.modal === "我的空间" ? this.spacePosition() : null;
        history.pushState({ ...history.state, spaceForm: name, spaceMenu }, "");
      }
      const { spaceBase, spaceMenu, spaceTags } = history.state;
      if (forward && spaceMenu && !this.panel.open && spaceMenu.account === (this.user?.id ?? null))
        this.openSpaceAt(spaceMenu);
      // 不同标签页操作相同时，storage 事件也要能分清来源。
      const src = formPage(name, spaceBase);
      // 登录最常用，由广场自己画，点开就能输入，不用等整个工作台启动。
      const native = name === "login";
      this.spaceForm = { name, src, base: spaceBase, title: spaceForms[name], tagPosition: spaceTags, native, ready: native, failed: false };
      if (native) Object.assign(this.signin, { password: "", visible: false, busy: false, error: "" });
      window.SquareMotion?.hold?.(this.main);
      this.$refs.spaceDialog.showModal();
      if (native) this.prepareSignin();
      else {
        SquareAPI.trackForm(src);
        this.retrySpaceForm();
      }
      return true;
    },
    // 电脑直接把光标放进第一格；手机等用户点，免得键盘突然弹出来盖住说明。
    prepareSignin() {
      Vue.nextTick(() => {
        if (window.innerWidth > 820) this.$refs.signinName?.focus({ preventScroll: true });
      });
      const view = window.visualViewport;
      if (!view || this.signinFit) return;
      // 键盘弹出时把底部的登录框顶上去，按钮始终露在键盘上方。
      this.signinFit = () => {
        const covered = Math.max(0, window.innerHeight - view.height - view.offsetTop);
        this.$refs.spaceDialog?.style.setProperty("--keyboard", Math.round(covered) + "px");
      };
      view.addEventListener("resize", this.signinFit);
    },
    async submitSignin() {
      const form = this.signin;
      if (form.busy) return;
      if (!form.username.trim() || !form.password) {
        form.error = "请输入用户名或邮箱和密码";
        (form.username.trim() ? this.$refs.signinPassword : this.$refs.signinName)?.focus();
        return;
      }
      form.busy = true;
      form.error = "";
      const entry = this.spaceForm;
      const { username, password } = form;
      try {
        const res = await fetch("/api/user/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (this.spaceForm !== entry || entry.result) return;
        if (!res.ok) {
          form.error = data.error || "登录失败，请稍后再试";
          return;
        }
        // 要先换密码或绑定邮箱的账号，交给工作台原来的流程接着走，这次登录不保存。
        if (data.must_change_password || data.user?.requires_email_binding)
          return this.continueInStudio("login", { username, password });
        if (!SquareAPI.signIn(data.token, data.user.id)) {
          form.error = "浏览器没有允许保存登录状态，请检查是否禁用了网站数据";
          return;
        }
        form.password = "";
        this.closeSpaceForm();
      } catch {
        form.error = "网络错误，请检查连接后重试";
      } finally {
        form.busy = false;
      }
    },
    // 注册、找回密码、换密码、绑邮箱仍用工作台的表单，在同一个弹窗里换过去。
    continueInStudio(name, handoff = null) {
      const form = this.spaceForm;
      if (!form) return;
      const src = formPage(name, form.base);
      SquareAPI.trackForm(src);
      Object.assign(form, { name, src, title: spaceForms[name], native: false, ready: false, failed: false });
      history.replaceState({ ...history.state, spaceForm: name }, "");
      this.signin.password = "";
      this.retrySpaceForm();
      Vue.nextTick(() => {
        if (handoff && this.$refs.spaceFrame) this.$refs.spaceFrame.signinHandoff = handoff;
      });
    },
    // 线上光取一次工作台页面就要大半秒。打开「我的空间」后趁空闲先取好，点哪个表单都直接用。
    // 隐藏框不许运行脚本，只是把页面和样式放进浏览器缓存；页面本身半分钟过期，和直接打开一样。
    warmForms() {
      if (!this.user || Date.now() - (this.formsWarmAt || 0) < 25000 || window.navigator?.connection?.saveData) return;
      this.formsWarmAt = Date.now();
      const idle = window.requestIdleCallback || ((run) => setTimeout(run, 500));
      idle(() => {
        if (this.spaceForm) return;
        const frame = document.createElement("iframe");
        frame.hidden = true;
        frame.setAttribute("sandbox", "allow-same-origin");
        frame.setAttribute("aria-hidden", "true");
        frame.onload = frame.onerror = () => frame.remove();
        frame.src = "/studio.html?form=1";
        document.body.append(frame);
        // 整页进创作中心走另一份预取，浏览器认得 ?open= 不影响页面内容（服务器的 No-Vary-Search）。
        if (!HTMLScriptElement.supports?.("speculationrules")) return;
        this.studioRules?.remove();
        const rules = (this.studioRules = document.createElement("script"));
        rules.type = "speculationrules";
        rules.textContent = JSON.stringify({ prefetch: [{ urls: ["/studio.html?open=overview"], eagerness: "immediate", expects_no_vary_search: "params" }] });
        document.head.append(rules);
      }, { timeout: 1500 });
    },
    retrySpaceForm() {
      const form = this.spaceForm;
      form.failed = false;
      clearTimeout(this.spaceTimeout);
      this.spaceTimeout = setTimeout(() => {
        if (this.spaceForm === form && !form.ready) form.failed = true;
      }, 20000);
    },
    sendSpaceTheme() {
      this.$refs.spaceFrame?.contentWindow?.postMessage(
        { type: "RPHUB_THEME", theme: this.p.light ? "light" : "dark" }, location.origin);
    },
    handleSpaceForm(event) {
      if (!this.spaceForm || event.currentTarget !== this.$refs.spaceFrame) return;
      if (event.detail === "ready") {
        clearTimeout(this.spaceTimeout);
        this.spaceForm.ready = true;
        this.sendSpaceTheme();
      } else if (this.spaceForm.name === "tags" && typeof event.detail?.tag === "string" && event.detail.tag.trim()) {
        // 选中标签保留这一层历史，返回可以接着浏览同一页标签。
        const { tag, position } = event.detail;
        history.replaceState({ ...history.state, spaceTags: position }, "");
        if (this.dismissSpaceForm()) this.pick(tag);
      } else if (["close", "saved", "mine", "mytemplates", "templates"].includes(event.detail)) {
        this.closeSpaceForm(event.detail);
      }
    },
    closeSpaceForm(result = "close") {
      if (!this.spaceForm || this.spaceForm.result) return;
      this.spaceForm.result = result;
      if (history.state?.spaceForm) history.back();
      else this.dismissSpaceForm();
    },
    dismissSpaceForm() {
      const { result } = this.spaceForm;
      clearTimeout(this.spaceTimeout);
      if (this.signinFit) {
        window.visualViewport?.removeEventListener("resize", this.signinFit);
        this.$refs.spaceDialog.style.removeProperty("--keyboard");
        this.signinFit = null;
      }
      this.$refs.spaceDialog.close();
      window.SquareMotion?.thaw?.();
      this.spaceForm = null;
      SquareAPI.trackForm("");
      const submitted = ["mine", "mytemplates", "templates"].includes(result);
      // 游客投稿中途登录会刷新账号。让成功消息在刷新之后也只显示一次。
      if (submitted) history.replaceState({ ...history.state, spaceSubmission: result }, "");
      if (!SquareAPI.ensureAccount()) return;
      if (spaceBlocksChanged()) {
        if (this.modal === "我的空间")
          history.replaceState({ ...history.state, spaceReturn: this.spacePosition() }, "");
        return location.reload();
      }
      if (result === "saved") this.refreshSpaceProfile();
      if (submitted) {
        this.loadMyWorks();
        this.showSpaceSubmission();
      }
      return true;
    },
    showSpaceSubmission() {
      if (!history.state?.spaceSubmission) return;
      const { spaceSubmission, ...page } = history.state;
      history.replaceState(page, "");
      const message = this.user ? "投稿已提交，可在「我的作品」查看" : "投稿已提交";
      this.notify(spaceSubmission === "mine" ? message : "UI 模板已提交");
    },
    async refreshSpaceProfile() {
      const data = await SquareAPI.api("/api/user/me").catch(() => null);
      if (!data?.user || data.user.id !== this.user?.id) return;
      this.user = data.user;
      for (const card of this.byId.values()) {
        if (card.uploader_user_id === this.user.id) card.uploader_avatar_at = this.user.avatar_updated_at;
      }
      if (this.ownPage) this.loadWriter();
    },
    studio(open, id, section) {
      if (!id && !section && this.openSpaceForm(open)) return;
      const target = SquareAPI.href(open, id, section);
      if (open === "reviews" || section === "review") {
        const enter = () => {
          // 部分浏览器不发 referrer。只给本标签页刚发起的审核跳转留一次返回标记。
          try {
            sessionStorage.setItem("plaza-review-entry", JSON.stringify({ target, at: Date.now() }));
          } catch {}
          location.assign(target);
        };
        const detail = this.detailOpen && history.state?.detail;
        if (detail) {
          // 和关闭详情一样退到列表，再从列表前往审核。否则系统后退会重开详情、触发审核台。
          if (this.reviewPending) return;
          this.reviewPending = true;
          window.addEventListener("popstate", ({ state }) => {
            this.reviewPending = false;
            if (state?.square && !state.detail) enter();
          }, { once: true });
          history.go(-1 - (detail.depth || 0));
          return;
        }
        if (this.panel?.open) this.panel.close();
        this.drawer = this.suggest = false;
        this.rememberView();
        history.replaceState(this.pageState(), "");
        return enter();
      }
      if (this.detailOpen) this.rememberDetail();
      else {
        // 创作中心、作品列表等整页入口直接回到广场原列表。
        if (this.panel?.open) this.panel.close();
        this.rememberView();
        history.replaceState(this.pageState(), "");
      }
      try {
        const from = location.pathname + location.search + location.hash;
        sessionStorage.setItem("plaza-studio-entry", JSON.stringify({ target, from, at: Date.now() }));
      } catch {}
      location.assign(target);
    },
    async syncAdmin() {
      const request = this.adminRequest = (this.adminRequest || 0) + 1;
      const session = await SquareAPI.adminApi("/api/auth/me").catch(() => null);
      if (this.adminRequest !== request) return;
      this.admin = !!session?.user?.id;
      this.adminChecked = true;
      if (this.moderator && this.ready) this.loadReviewCount();
    },
    async retrySaved() {
      if (this.savedRetrying) return;
      this.savedRetrying = true;
      try { await this.syncAccount(); }
      finally { this.savedRetrying = false; }
    },
    async syncAccount() {
      if (!SquareAPI.token()) {
        this.user = null;
        return;
      }
      try {
        this.user = (await SquareAPI.api("/api/user/me")).user;
        if (SquareAPI.bindViewer(this.user.id)) this.restorePartitions?.();
        this.loadMyWorks();
        this.r18Viewer = SquareR18.viewer();
        const page = await SquareCollections.load(SquareAPI.api, {
          filters: SquareAPI.rules.params,
          r18: true,
        });
        const entries = new Map(this.cards.map((c) => [c.id, c]));
        const added = [];
        for (const c of page.following) {
          if (
            !entries.has(c.id) &&
            SquareAPI.rules.allows(c, true) &&
            c.review_status === "approved"
          ) {
            entries.set(c.id, c);
            added.push(c);
          }
        }
        this.otherSaved = [];
        for (const c of page.favorites) {
          if (
            !c.available ||
            !SquareAPI.rules.allows(c, true) ||
            (c.uploader_user_id == null && !entries.has(c.id) &&
              SquareAPI.rules.params.has("blocked_authors"))
          ) {
            this.otherSaved.push(c);
            continue;
          }
          if (!entries.has(c.id)) {
            entries.set(c.id, c);
            added.push(c);
          }
          entries.get(c.id).has_update = c.has_update;
        }
        if (added.length) this.adopt(added);
        this.remoteSaved = page.savedIds;
        this.remoteFollows = page.followedIds;
        this.savedError = false;
      } catch (e) {
        this.savedError = true;
        this.notify(e.message);
      }
    },
    applyFavorite(id, result) {
      if (typeof result?.favorite !== "boolean") return;
      if (this.remoteSaved.includes(id) !== result.favorite)
        this.toggle(this.remoteSaved, id);
      const card = this.byId.get(id);
      if (!card) return;
      card.has_update = false;
      if (Number.isInteger(result.favorite_count))
        card.favorite_count = result.favorite_count;
    },
    async acknowledge(c) {
      if (!this.user) return;
      const saved = this.savedIds.includes(c.id);
      try {
        const updated = await SquareCollections.markSeen(SquareAPI.api, c);
        // 打开详情时核对其他标签页中的收藏变化，较慢的回执不能盖掉刚点的收藏。
        if (saved === this.savedIds.includes(c.id)) this.applyFavorite(c.id, updated);
      } catch {
        /* A failed acknowledgement leaves the update badge intact. */
      }
    },
    async accountAction(kind, id) {
      const saving = kind === "save";
      const ids = saving ? this.savedIds : this.followedIds;
      const removing = ids.includes(id);
      if (this.busySync || !SquareAPI.ensureAccount()) return;
      try {
        this.busySync = true;
        let result;
        if (this.user) {
          result = await SquareAPI.api(
            saving
              ? "/api/user/favorites/" + id
              : "/api/authors/" + id + "/follow",
            {},
            removing ? "DELETE" : saving ? "PUT" : "POST",
          );
        }
        if (saving && this.user) this.applyFavorite(id, result);
        else if (!saving && typeof result?.following === "boolean") {
          if (ids.includes(id) !== result.following) this.toggle(ids, id);
          if (Number.isInteger(result.follower_count)) {
            for (const work of this.cards || []) {
              if (work.uploader_user_id === id) work.currentFollowerCount = result.follower_count;
            }
          }
        } else this.toggle(ids, id);
        this.notify(
          (this.user ? "" : "本机 · ") +
            (saving
              ? removing
                ? "已取消收藏"
                : "已收藏"
              : removing
                ? "已取消关注"
                : "已关注"),
        );
        return result;
      } catch (e) {
        this.notify(e.message);
      } finally {
        this.busySync = false;
      }
    },
    async routeFromLink() {
      const version = this.navigationVersion;
      const review = new URLSearchParams(location.search).get("review");
      if (
        ["archives", "card-holds", "rejections", "pauses", "preview-timeouts"].includes(
          review,
        )
      ) {
        location.replace("/studio.html?open=" + review);
        return;
      }
      const parts = location.pathname.split("/");
      if (parts[1] === "template" && parts[2]) {
        location.replace(SquareAPI.href("template", parts[2]));
        return;
      }
      if (parts[1] === "events" && parts[2] === "typhon") {
        location.replace("/events/typhon.html" + location.search + location.hash);
        return;
      }
      // 作者页在广场里打开，作品从服务端按作者分页取。
      const authorId = parts[1] === "author" ? parts[2] : location.hash.match(/^#author\/(\d+)$/)?.[1];
      if (authorId) {
        const info = await SquareAPI.api(
          "/api/authors/" + encodeURIComponent(authorId),
        ).catch(() => null);
        if (version !== this.navigationVersion) return;
        if (info?.id) {
          const filters = linkedView(this.partitions, "explore");
          history.replaceState(null, "", "/?v=5");
          this.route("探索", { ...filters, writer: { id: info.id, user: info.username } });
        } else {
          history.replaceState(null, "", "/?v=5#home");
          location.replace(SquareAPI.href("author", authorId));
        }
        return;
      }
      const id =
        parts[1] === "card"
          ? parts[2]
          : location.hash.match(/^#card\/([\w-]+)$/)?.[1];
      if (!id) return;
      const fromResults = window.eventCardEntry === true;
      window.eventCardEntry = false;
      if (!this.byId.has(id)) {
        try {
          const c = await SquareAPI.api("/api/cards/" + encodeURIComponent(id));
          if (version !== this.navigationVersion) return;
          this.adopt([c]);
        } catch {
          if (version !== this.navigationVersion) return;
          if (this.lab && /^[a-f\d-]{36}$/.test(id)) {
            this.externalCard = id;
            this.open("作品未收录");
            return;
          }
          // 访客打开 R18 作品的链接，服务端也答「不存在」，所以两种情况一起说明。
          history.replaceState(null, "", "/?v=5#" + "home");
          this.externalCard = id;
          this.open("作品打不开");
          return;
        }
      }
      if (parts[1] === "card") history.replaceState(null, "", "/?v=5#card/" + id);
      // 工作台会替换当前地址，不能只靠 history.state 找详情底下的作者页。
      const from = new URLSearchParams(location.search).get("from");
      const writerId = from?.match(/^author\/(\d+)$/)?.[1];
      if (writerId && this.tab === "探索") {
        const card = this.byId.get(id);
        if (String(card?.uploader_user_id) === writerId) {
          this.writer = { id: Number(writerId), user: card.user };
        } else {
          // 从作者页又点了其他作者的相似推荐。
          const info = await SquareAPI.api("/api/authors/" + writerId).catch(() => null);
          if (version !== this.navigationVersion) return;
          if (info?.id) this.writer = { id: info.id, user: info.username };
        }
      }
      this.openSharedCard(fromResults);
    },
  },
  mounted() {
    this.syncAdmin();
    // 从工作台恢复时 visibilitychange 和 pageshow 可能连续触发。
    let refreshing;
    const refreshAdmin = () => {
      if (refreshing) return;
      const request = refreshing = this.syncAdmin();
      request.finally(() => { if (refreshing === request) refreshing = null; });
    };
    window.addEventListener("pagehide", () => { refreshing = null; });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && SquareAPI.ensureAccount()) refreshAdmin();
    });
    window.addEventListener("pageshow", (e) => {
      if (e.persisted && SquareAPI.ensureAccount()) {
        if (!this.spaceForm && spaceBlocksChanged()) location.reload();
        else {
          refreshAdmin();
          this.restorePartitions?.();
          this.syncAccount();
          this.restoreSpace();
        }
      }
    });
    window.addEventListener("storage", (e) => {
      if (e.storageArea && e.storageArea !== window.localStorage) return;
      if (e.key === "user_token" || e.key === "plaza-account-change-v1" || e.key === null)
        SquareAPI.ensureAccount(e);
      if (SquareDiscovery.keys.includes(e.key) && (!this.spaceForm || e.url !== this.spaceForm.src) && spaceBlocksChanged())
        location.reload();
      if (e.key && e.key === SquareAPI.partitionKey() && SquareAPI.ensureAccount())
        this.restorePartitions?.();
    });
    window.addEventListener("forum-theme-change", (e) => {
      // 广场默认深色，只听用户在这里选的，或 RP-Hub 传来的。手机到点自动切换深浅色时，
      // 不能记成用户的选择，否则工作台和比赛页会跟着永久变色。
      let chosen = null;
      try { chosen = localStorage.getItem("forum-appearance"); } catch {}
      if (chosen || window.ForumTheme?.followsParent) this.p.light = e.detail === "light";
      if (this.spaceForm?.ready) this.sendSpaceTheme();
    });
    try {
      if (
        window.ForumTheme?.followsParent ||
        localStorage.getItem("forum-appearance")
      )
        this.p.light = document.documentElement.dataset.appTheme === "light";
    } catch {}
  },
};

// 评论区，作品详情和书单共用。书单传 kind="list"：读写书单的接口，不奖励下载次数，也没有精选。
// moderator 只有书单会传：审核员能下架书单，底下的评论也能删。作品评论仍然只有管理员能删别人的。
// first 是第一次读多少楼，不传就是 8。
const SquareDiscussion = {
  props: ["card", "user", "admin", "kind", "moderator", "first"],
  emits: ["studio", "notify", "total", "metrics", "credits", "author"],
  components: {
    DiscussionForm: {
      props: ["modelValue", "replyName", "writing"],
      emits: ["update:modelValue", "post", "cancel"],
      mounted() {
        if (this.replyName) this.$refs.input.focus();
      },
      template: `<form @submit.prevent="$emit('post')">
        <button v-if="replyName" type="button" :disabled="writing" aria-label="取消回复" @click="$emit('cancel')">回复 {{replyName}}<ico n="X"/></button>
        <textarea ref="input" :value="modelValue" @input="$emit('update:modelValue',$event.target.value)" :readonly="writing"
          :placeholder="replyName?'写下你的回复，至少 5 个字':'写下你的评论，至少 5 个字'" :aria-label="replyName?'回复 '+replyName:'写评论'" maxlength="5000"></textarea>
        <div><small>{{modelValue.length}} / 5000</small><button class="primary" :disabled="writing||!modelValue.trim()">发布</button></div>
      </form>`,
    },
  },
  data: () => ({
    list: [],
    total: 0,
    expanded: new Set(),
    next: 0,
    more: true,
    busy: false,
    writing: false,
    reply: null,
    // 写评论和写回复是两个框，各写各的。wrong 是出错的那条回复，空着就是最上面那个框或读取出错。
    text: "",
    answer: "",
    error: "",
    wrong: null,
    deleting: null,
    remote: false,
    request: null,
    version: 0,
  }),
  mounted() {
    this.load();
  },
  beforeUnmount() {
    this.request?.abort();
  },
  watch: {
    text() { this.error = ""; },
    answer() { this.error = ""; },
  },
  computed: {
    // all 是整个评论区的地址，one 后面接一条评论的编号。
    urls() {
      return this.kind === "list"
        ? { all: "/api/card-lists/" + this.card.id + "/comments", one: "/api/card-list-comments/" }
        : { all: "/api/cards/" + this.card.id + "/comments", one: "/api/comments/" };
    },
    byId() {
      return new Map(this.list.map((c) => [c.id, c]));
    },
    threads() {
      // 接口按主评论分页，同一页带齐回复。精选的回复独立置顶，后续回复也跟它走。
      const roots = new Map();
      const replies = new Map();
      for (const c of this.byId.values()) {
        const path = new Set();
        let root = c;
        while (root.reply_to_id && !root.featured_at && !path.has(root.id)) {
          if (roots.has(root.id)) {
            root = roots.get(root.id);
            break;
          }
          const parent = this.byId.get(root.reply_to_id);
          if (!parent) break;
          path.add(root.id);
          root = parent;
        }
        for (const id of path) roots.set(id, root);
        if (root === c) continue;
        if (!replies.has(root.id)) replies.set(root.id, []);
        replies.get(root.id).push(c);
      }
      // 服务端先给新消息。保留主评论顺序，同一楼内按对话顺序读。
      return Array.from(this.byId.values())
        .filter((c) => !roots.has(c.id) || roots.get(c.id) === c)
        .map((root) => ({ root, replies: (replies.get(root.id) || []).reverse() }));
    },
  },
  methods: {
    name(c) {
      return c.author_name || c.nickname || "匿名";
    },
    recipient(c) {
      const parent = this.byId.get(c.reply_to_id);
      return parent ? this.name(parent) : c.reply_to_name;
    },
    owner(c, id) {
      return !!id && id === (c.card_uploader_id ?? this.card.uploader_user_id);
    },
    // 评论的删除权归发言本人和管理员。作品作者的精选权、审核员的审卡权都不包含删评。
    canDelete(c) {
      return !this.remote && !!c?.id && (this.admin === true || this.moderator === true || (!!this.user?.id && this.user.id === c.user_id));
    },
    toggleReplies({ root, replies }) {
      if (!this.expanded.delete(root.id)) this.expanded.add(root.id);
      else if (replies.slice(2).some((c) => c.id === this.reply?.id)) this.reply = null;
    },
    async load(reset = false) {
      if (this.busy && !reset) return;
      const version = ++this.version;
      this.request?.abort();
      this.request = Vue.markRaw(new AbortController());
      // 发完、删完重读时，已经翻开多少就一次读回多少，旧的先留着，读到了再换。页面不会忽短忽长。
      const limit = Math.min(50, Math.max(8, reset ? this.next : this.next ? 0 : this.first || 0));
      if (reset) {
        this.next = 0;
        this.more = true;
        this.deleting = null;
      }
      this.busy = true;
      this.error = "";
      this.wrong = null;
      try {
        const url = this.remote
          ? "/lab/public/" + this.card.id + "/comments?offset="
          : this.urls.all + "?limit=" + limit + "&offset=";
        const data = await SquareAPI.api(
          url + this.next,
          undefined,
          "GET",
          this.request.signal,
        );
        if (version !== this.version) return;
        // 从头读的整份换掉，接着读的续在后面。读一半失败再点重试，也不会留下已经删掉的。
        this.list = this.next ? [...this.list, ...data.comments] : data.comments;
        if (!this.byId.has(this.reply?.id)) this.reply = null;
        this.more = data.has_more;
        this.next = data.next_offset;
        if (!this.remote) this.$emit("total", (this.total = data.total));
      } catch (e) {
        if (e.name !== "AbortError") this.error = e.message;
      } finally {
        if (version === this.version) this.busy = false;
      }
    },
    async action(type, c) {
      if (this.writing || this.remote) return;
      if (type === "delete") {
        if (!this.canDelete(c) || this.deleting !== c.id || this.byId.get(c.id) !== c) return;
      } else if (!this.user) {
        this.$emit("studio", "login");
        return;
      }
      this.deleting = null;
      this.writing = true;
      this.error = "";
      this.wrong = type === "post" && c ? c.id : null;
      try {
        if (type === "post") {
          const content = (c ? this.answer : this.text).trim();
          if (content.length < 5) throw Error("评论至少需要 5 个字");
          const data = await SquareAPI.api(this.urls.all, {
            content,
            reply_to_id: c?.id || null,
          });
          if (c) this.answer = "";
          else this.text = "";
          if (c) this.reply = null;
          if (data.card_metrics) this.$emit("metrics", data.card_metrics);
          if (Number.isInteger(data?.new_credits)) this.$emit("credits", data.new_credits);
          // 和原广场一样告诉读者这条评论有没有换到下载次数。
          this.$emit(
            "notify",
            data?.credits_earned
              ? "评论发布成功！获得 2 次下载机会"
              : this.kind === "list" || this.card.review_status === "unreviewed"
                ? "评论发布成功"
                : "评论发布成功！今日评论获取下载机会已达上限",
          );
          if (data.comment?.reply_to_id && !data.comment_hidden) {
            // 在已展开到的楼层就地显示，不让第二页以后的回复跳回第一页。
            this.list.unshift(data.comment);
            const thread = this.threads.find((t) => t.replies.some((r) => r.id === data.comment.id));
            if (thread) this.expanded.add(thread.root.id);
            this.total = data.card_metrics?.comment_count ?? this.total + 1;
            this.$emit("total", this.total);
          } else await this.load(true);
        } else if (type === "feature") {
          const result = await SquareAPI.api(
            "/api/cards/" + encodeURIComponent(this.card.id) + "/comments/" + encodeURIComponent(c.id) + "/feature",
            { featured: !c.featured_at },
            "PUT",
          );
          this.$emit("notify", result.featured ? "评论已精选置顶" : "已取消精选");
          await this.load(true);
        } else if (type === "like") {
          const result = await SquareAPI.api(this.urls.one + c.id + "/like", {});
          c.user_liked = result.liked;
          c.likes_count = result.likes_count;
        } else if (type === "delete") {
          const remove = this.admin ? SquareAPI.adminApi : SquareAPI.api;
          const data = await remove(this.urls.one + encodeURIComponent(c.id), undefined, "DELETE");
          if (data.card_metrics) this.$emit("metrics", data.card_metrics);
          this.$emit("notify", "评论已删除");
          // 没人回复过的马上拿走。有回复的等读回来再一起换，免得底下的回复先跳出来再消失。
          if (!this.list.some((x) => x.reply_to_id === c.id)) this.list = this.list.filter((x) => x.id !== c.id);
          await this.load(true);
        }
      } catch (e) {
        if (type === "post") this.error = e.message;
        else this.$emit("notify", e.message);
      } finally {
        this.writing = false;
      }
    },
    date(s) {
      return s ? new Date(s).toLocaleDateString("zh-CN") : "";
    },
  },
  template: `<section class="wx-discuss">
    <div v-if="card.sample" class="wx-scope"><button v-for="(name,i) in ['本地讨论','原站评论']" :disabled="writing" :aria-pressed="remote===!!i" @click="remote=!!i;list=[];next=0;reply=null;expanded.clear();load(true)">{{name}}</button></div>
    <p v-if="!remote" class="wx-earn">{{kind==='list'?'书单下的评论不奖励下载次数':card.review_status==='unreviewed'?'无收益区的评论不奖励下载次数':'每条评论（5 字以上）可获得 2 次下载机会，每天最多 3 次'}}</p>
    <discussion-form v-if="!remote&&user" v-model="text" :writing="writing" @post="action('post')"/>
    <button v-else-if="!remote&&!user" class="wx-log" @click="$emit('studio','login')">登录后参与讨论<ico n="ArrowRight"/></button>
    <p v-if="error&&!wrong" role="alert">{{error}}</p>
    <transition-group tag="div" class="wx-threads" name="wx-say"><div class="wx-thread" v-for="thread in threads" :key="thread.root.id">
      <div v-for="c in [thread.root].concat(expanded.has(thread.root.id)?thread.replies:thread.replies.slice(0,2))"
           :key="c.id" class="rd-comment" :class="{sub:c.id!==thread.root.id}">
        <i aria-hidden="true">{{Array.from(name(c))[0]}}</i>
        <div>
          <div class="wx-comment-by">
            <button v-if="c.user_id&&!remote" @click="$emit('author',{uploader_user_id:c.user_id,user:name(c)})">{{name(c)}}</button>
            <b v-else>{{name(c)}}</b>
            <small v-if="owner(c,c.user_id)">{{kind==='list'?'书单作者':'作者'}}</small>
            <small v-if="c.featured_at">作者精选</small>
            <span v-if="c.reply_to_id&&recipient(c)">回复 {{recipient(c)}}</span>
            <time>{{date(c.created_at)}}</time>
          </div>
          <p>{{c.content}}</p>
          <div class="wx-comment-controls" v-if="!remote">
            <button :aria-pressed="!!c.user_liked" :aria-label="'点赞，'+(c.likes_count||0)+' 人'" @click="action('like',c)"><ico n="Heart"/>{{c.likes_count||0}}</button>
            <button :disabled="writing" @click="user?(reply=c,deleting=null):$emit('studio','login')">回复</button>
            <button v-if="kind!=='list'&&owner(c,user?.id)" :disabled="writing" @click="action('feature',c)">{{c.featured_at?'取消精选':'精选'}}</button>
            <template v-if="canDelete(c)">
              <button v-if="deleting!==c.id" :disabled="writing" @click="deleting=c.id">删除</button>
              <template v-else>
                <button @click="deleting=null">取消</button>
                <button class="wx-comment-delete" :disabled="writing" @click="action('delete',c)">确认删除</button>
              </template>
            </template>
          </div>
          <template v-if="!remote&&user&&reply?.id===c.id">
            <discussion-form v-model="answer" :writing="writing" :reply-name="name(c)" @post="action('post',c)" @cancel="reply=null"/>
            <p v-if="error&&wrong===c.id" role="alert">{{error}}</p>
          </template>
        </div>
      </div>
      <button class="wx-thread-toggle" v-if="thread.replies.length>2" :aria-expanded="expanded.has(thread.root.id)" @click="toggleReplies(thread)">
        {{expanded.has(thread.root.id)?'收起回复':'展开更多 '+(thread.replies.length-2)+' 条回复'}}
      </button>
    </div></transition-group>
    <p class="rd-status" v-if="busy">正在读取评论…</p>
    <button v-else-if="more" class="rd-load" @click="load()">{{error?'重试':'加载更多评论'}}</button>
    <p v-else-if="!list.length" class="rd-status">暂无评论</p>
  </section>`,
};
