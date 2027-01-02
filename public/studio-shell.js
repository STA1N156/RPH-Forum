// Account and publishing workspace. All mutations use the forum's original handlers.
const StudioShell = (() => {
  // 完整目录并进了广场的探索页：作品搜索和标签都在那里看，访客看不到 R18。
  const toExplore = (query = "", tags = [], legacy = false, fromLibrary = false) => {
    const p = new URLSearchParams({ v: "5" });
    const q = (query || "").trim().slice(0, 100);
    if (q) p.set("q", q);
    for (const raw of tags) {
      const tag = (raw || "").trim().slice(0, 100);
      if (tag && !p.getAll("tag").includes(tag)) p.append("tag", tag);
    }
    if (legacy) {
      for (const key of ["sort", "feed", "genre"]) {
        const value = params.get(key)?.trim();
        if (value) p.set(key, value.slice(0, 40));
      }
      // 旧目录只负责转跳，后退不应再次命中转跳页。
      location.replace("/?" + p + "#explore");
    } else {
      const target = "/?" + p + "#explore";
      if (fromLibrary) {
        try {
          sessionStorage.setItem("plaza-tag-entry", JSON.stringify({ target, from: here(), at: Date.now() }));
        } catch { /* 禁用存储时仍能通过浏览器后退回到工作台。 */ }
      }
      location.assign(target);
    }
  };
  // A first visit to the square defaults to dark. Both pages share ForumTheme
  // thereafter. An RP-Hub host always has the final say.
  try {
    if (
      !localStorage.getItem("forum-appearance") &&
      !ForumTheme.followsParent
    ) {
      const prefs =
        JSON.parse(localStorage.getItem("wanxiang-preview-1") || "{}") || {};
      if (
        Boolean(prefs.light) !==
        (document.documentElement.dataset.appTheme === "light")
      )
        ForumTheme.toggle();
    }
  } catch {
    /* Local storage can be disabled. */
  }
  const params = new URLSearchParams(location.search);
  // 广场内嵌的表单共用一个网址，要打开哪个写在 # 后面。
  if (params.has("form"))
    for (const [key, value] of new URLSearchParams((location.hash || "").slice(1))) params.set(key, value);
  const intent = params.get("open") || "overview";
  // 跨域父页拿不到 frameElement。普通工作台和 RP-Hub 的外层 iframe
  // 都没有广场为本次操作写入的标记，单靠地址参数不能进入弹窗模式。
  const frame = globalThis.window?.frameElement;
  const embedded = frame?.dataset?.spaceAction === intent &&
    ["settings", "covers", "blocks", "earnings", "upload", "template-upload", "login", "register", "forgot", "tags"].includes(intent);
  if (embedded && document.documentElement?.dataset)
    document.documentElement.dataset.spaceForm = intent;
  let formReady = false, formDone = false;
  function notifyForm(detail) {
    if (!embedded || formDone || frame.dataset.spaceAction !== intent) return;
    if (detail === "ready") {
      if (formReady) return;
      formReady = true;
    } else {
      formDone = true;
    }
    frame.dispatchEvent(new CustomEvent("space-action", { detail }));
  }
  function finishEmbedded(detail = "close") {
    // 成功回调和 Vue 的关窗监听可能在同一帧触发，只发送一次最终结果。
    entryAction = "";
    if (vm.isLoggedIn && !studio.loginStored) {
      studio.storageWarning = true;
      return;
    }
    notifyForm(detail);
  }
  const section = params.get("section");
  const id = params.get("id");
  const itemKinds = ["card", "template", "author"];
  const protectedViews = [
    "mine",
    "covers",
    "settings",
    "messages",
    "earnings",
    "favorites",
    "mytemplates",
    "email",
  ];
  const validId = (value) => /^[a-z0-9_-]{1,96}$/i.test(value || "");
  let vm;
  let retry = null;
  const authEntry = ["login", "register", "forgot"].includes(intent);
  // 只处理从地址栏打开的那一次操作，工作台内再次打开同名弹窗时留在当前页。
  let entryAction = "";
  const entryPanels = {
    settings: "showUserSettingsModal", earnings: "showNewApiModal",
    tags: "showTagLibrary", messages: "showNotifications", email: "showEmailBindModal",
    upload: "showUploadModal", "template-upload": "showUploadModal",
    announcement: "showAnnouncementModal",
  };
  const fromReviewButton = (() => {
    if (intent !== "reviews" && !(intent === "card" && section === "review")) return false;
    try {
      const entry = JSON.parse(sessionStorage.getItem("plaza-review-entry"));
      sessionStorage.removeItem("plaza-review-entry");
      return entry?.target === location.pathname + location.search &&
        Date.now() - entry.at < 60000;
    } catch { return false; }
  })();
  const localBack = (() => {
    const fallback = "/?v=5";
    const text = params.get("back") || fallback;
    if (!/^\/(?!\/)/.test(text)) return fallback;
    try {
      const url = new URL(text, location.origin);
      if (
        url.origin !== location.origin ||
        !["/", "/index.html"].includes(url.pathname)
      )
        return fallback;
      if (!url.searchParams.has("v")) url.searchParams.set("v", "5");
      return url.pathname + url.search + url.hash;
    } catch {
      return fallback;
    }
  })();
  const here = () => location.pathname + location.search + (location.hash || "");
  // back 只是回退地址。只有本标签页刚写入的跳转记录或确实匹配的来源
  // 才能说明上一页就是广场。把证据留在这条历史记录上，不能传给详情子页。
  function matchesSquare(source) {
    if (typeof source !== "string" || !source) return false;
    try {
      const from = new URL(source, location.origin);
      const back = new URL(localBack, location.origin);
      if (from.origin !== location.origin || !["/", "/index.html"].includes(from.pathname)) return false;
      if (!params.has("back")) return true;
      const raw = params.get("back");
      if (!/^\/(?!\/)/.test(raw)) return false;
      const original = new URL(raw, location.origin);
      if (original.origin !== location.origin || !["/", "/index.html"].includes(original.pathname)) return false;
      const browse = url => {
        const p = new URLSearchParams();
        for (const [key, value] of url.searchParams)
          if (["q", "tag", "any", "genre", "audience", "audiences", "only_r18", "exclude_r18", "feed", "sort", "ranking", "from"].includes(key))
            p.append(key, value);
        p.sort();
        return p.toString();
      };
      return from.hash === back.hash && browse(from) === browse(back);
    } catch { return false; }
  }
  function rememberSquareEntry() {
    let entry;
    try {
      const raw = sessionStorage.getItem("plaza-studio-entry");
      if (raw) {
        sessionStorage.removeItem("plaza-studio-entry");
        entry = JSON.parse(raw);
      }
    } catch {}
    if (typeof history === "undefined" || history.state?.rphFrom || history.length < 2) return;
    const age = Date.now() - entry?.at;
    if ((entry?.target === here() && age >= 0 && age < 60000 &&
        /^\/(?!\/)/.test(entry.from) && matchesSquare(entry.from)) ||
        (typeof document !== "undefined" && matchesSquare(document.referrer))) {
      history.replaceState({ ...history.state, studioSource: localBack }, "");
    }
  }
  if (!embedded) rememberSquareEntry();
  function replacePage(target) {
    if (embedded) return;
    const source = history.state?.studioSource;
    const state = source && !history.state?.rphFrom ? { studioSource: source } : {};
    const position = savedTagPosition();
    if (position) state.studioTags = { from: target, position };
    history.replaceState(Object.keys(state).length ? state : null, "", target);
  }
  function fromSquare() {
    return history.length > 1 && !history.state?.rphFrom && history.state?.studioSource === localBack;
  }
  function finishEntry({ signedIn = false, stay = false } = {}) {
    if (!entryAction || vm.showUserAuthModal || vm.showEmailBindModal) return;
    if (embedded) return finishEmbedded();
    entryAction = "";
    if (path() !== "/" || history.state?.rphFrom) return;
    // 登录若没能持久化，切换文档会立即丢失刚登录的身份。
    const canLeave = !stay && (!vm.isLoggedIn || studio.loginStored);
    const returnToSquare = canLeave && fromSquare();
    // 旧登录链接显式指定的作品地址仍有效，但没有来源记录时不能直接后退。
    const backHash = signedIn && new URL(localBack, location.origin).hash;
    if (canLeave && !returnToSquare && backHash && backHash !== "#home") return studio.leave();
    // 即使下一步就要离开，前进或刷新也不应重开已关掉的弹窗。
    replacePage(address(studio.page));
    if (returnToSquare) studio.leave();
  }
  // 前进后仍能再次退回同一次浏览。只有手动关掉标签库才清除这一条记录。
  function savedTagPosition() {
    if (typeof history === "undefined" || !history.state?.studioTags) return null;
    const { studioTags } = history.state;
    return studioTags.from === here() ? studioTags.position : null;
  }
  function clearTagPosition() {
    if (!history.state?.studioTags) return;
    const { studioTags, ...rest } = history.state;
    history.replaceState(rest, "");
  }
  // Keep the native forum navigation between author, card and template while
  // ensuring a reload always opens the same workspace, even from inside RP-Hub.
  function path() {
    const q = new URLSearchParams(location.search);
    const type = q.get("open");
    return itemKinds.includes(type) && validId(q.get("id"))
      ? "/" + type + "/" + q.get("id")
      : "/";
  }
  function address(open, value) {
    const next = new URLSearchParams({ open });
    if (value) next.set("id", value);
    if (params.has("back")) next.set("back", localBack);
    return "/studio.html?" + next;
  }
  function url(target) {
    const [, kind, value] = target.split("/");
    if (target === "/events/typhon") return "/events/typhon.html";
    if (itemKinds.includes(kind)) return address(kind, value);
    return address(studio.page);
  }
  const icon = {
    props: ["name"],
    render() {
      const data = lucide.icons[this.name] || lucide.icons.Circle;
      return Vue.h(
        "svg",
        {
          class: "st-icon",
          fill: "none",
          viewBox: "0 0 24 24",
          "aria-hidden": "true",
          stroke: "currentColor",
          "stroke-width": 1.8,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        },
        data[2].map(([tag, attributes]) => Vue.h(tag, attributes)),
      );
    },
  };
  // 换栏目：按导航里的前后顺序从对应一侧滑进来，和广场换页是同一种手感。
  const stops = ["overview", "mine", "mytemplates", "reviews", "templates"];
  const calm = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");
  function slideTo(name, from) {
    if (embedded || name === from || calm?.matches) return;
    const main = globalThis.document?.querySelector?.("main.site-main");
    if (!main?.animate) return;
    const side = stops.indexOf(name) < stops.indexOf(from) ? -16 : 16;
    Vue.nextTick(() =>
      main.animate(
        [{ opacity: 0, transform: "translateX(" + side + "px)" }, { opacity: 1, transform: "none" }],
        { duration: 220, easing: "cubic-bezier(.2,.8,.25,1)" },
      ),
    );
  }
  // 第一张放在最上面，也就是最后画。turn、turn3 是摆五张、三张时离中间几张，左负右正。
  const handOf = ids => {
    const last = ids.length - 1;
    return [...ids].reverse().map((id, n) => ({
      id, src: "/api/cards/" + encodeURIComponent(id) + "/thumbnail?w=240",
      lean: { "--turn": n - last / 2, "--turn3": n - last + Math.min(2, last) / 2 },
    }));
  };
  const studio = Vue.reactive({
    page: "overview",
    embedded,
    storageWarning: false,
    ready: false,
    drawer: false,
    passwordVisible: false,
    sending: false,
    loginStored: true,
    intent,
    section,
    localBack,
    // Review console: one tab per queue instead of a stack of folding panels.
    modTab: "queue",
    // 待审作品分两队：revenue 是收益区，照常审；free 是无收益区，只看安全。
    reviewZone: "revenue",
    get modKey() {
      return this.modTab === "queue" && this.reviewZone === "free" ? "free" : this.modTab;
    },
    // 待审角色卡、UI 模板各几件：侧栏、分页签和类型切换上都显示，模板队列也不会被漏看。
    // free 是无收益区那一队，revised 是下架后作者改好、等复核的，都随待审的响应一起带回来，不单独请求。
    // revised 不算进待审总数，只写在「下架管理」标签上。
    reviewCounts: { cards: null, templates: null, free: null, revised: null },
    // 创作中心资料卡上的数字。没取到时显示横杠，位置先占好。
    stats: null,
    get statList() {
      const { followers, heat, cards, public_cards: shown } = this.stats || {};
      const text = n => n == null ? "—" : n < 100000 ? n.toLocaleString("en-US") : (n / 10000).toFixed(1) + "万";
      return [
        ["关注者", text(followers), ""],
        ["总热度", text(heat), ""],
        ["角色卡", text(cards), shown < cards ? "公开 " + shown : ""],
      ];
    },
    // 资料卡右边像手牌一样摆开的封面（样式在 cover-hand.css）。取不到图的撤掉。发牌动画只在刚进来时放一次。
    dealt: false,
    get hand() { return handOf(this.stats?.covers || []); },
    dropCover(id) {
      if (this.stats) this.stats.covers = this.stats.covers.filter(card => card !== id);
    },
    // 换主页封面。只列自己公开的全年龄作品，点的顺序就是摆放顺序，第一张在最上面。
    covers: { open: false, state: "", error: "", max: 5, cards: [], chosen: [], saved: "" },
    get coverPreview() {
      const { chosen, cards, max } = this.covers;
      return handOf(chosen.length ? chosen : cards.slice(0, max).map(card => card.id));
    },
    async openCovers() {
      const box = this.covers;
      Object.assign(box, { open: true, state: "loading", error: "" });
      try {
        const response = await fetch("/api/user/cover-cards", { headers: vm.userAuthHeaders(), cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        Object.assign(box, { state: "", max: data.max, cards: data.cards, chosen: data.chosen, saved: data.chosen.join() });
      } catch {
        Object.assign(box, { state: "failed", error: "作品没有读取成功，请重试。" });
      }
    },
    closeCovers() {
      if (this.covers.state !== "saving") this.covers.open = false;
    },
    toggleCover(id) {
      const box = this.covers, at = box.chosen.indexOf(id);
      box.error = "";
      if (at >= 0) box.chosen.splice(at, 1);
      else if (box.chosen.length < box.max) box.chosen.push(id);
      else box.error = "最多摆 " + box.max + " 张，先取消一张再选。";
    },
    async saveCovers() {
      const box = this.covers;
      if (box.state) return;
      Object.assign(box, { state: "saving", error: "" });
      try {
        const response = await fetch("/api/user/cover-cards", {
          method: "PUT", headers: { ...vm.userAuthHeaders(), "Content-Type": "application/json" }, body: JSON.stringify({ ids: box.chosen }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "没有保存成功，请重试。");
        if (this.stats) this.stats.covers = data.covers;
        box.state = "";
        if (embedded) return finishEmbedded("saved");
        box.open = false;
      } catch (error) {
        Object.assign(box, { state: "", error: error instanceof TypeError ? "网络不通，请重试。" : error.message });
      }
    },
    reviewCountFailed: { cards: false, templates: false },
    retryReviewCounts() {
      for (const kind of ["cards", "templates"])
        if (studio.reviewCountFailed[kind]) requestReviewCount(kind);
    },
    // 在作品详情里刚审完的那一件：详情底部换成「回到队列 / 审下一件」，不用自己关窗口再找。
    lastReviewed: null,
    // 审核员今天在这台设备上审了几件（北京时间算一天），审完一件提示里带上，队列顶上也写着。
    reviewedToday: 0,
    reviewed(status, kind = "card") {
      const n = readReviewed() + 1;
      try {
        localStorage.setItem(reviewKey(), JSON.stringify({ day: reviewDay(), n }));
      } catch {}
      studio.reviewedToday = n;
      // 详情直达或审核过程中切换队列时，没有对应的列表请求可以更新计数。
      const bucket = kind === "template" ? "templates" : "cards";
      if (!vm?.isReviewQueue || (vm.contentSection === "uitemplates") !== (bucket === "templates") || (kind === "free") !== (studio.reviewZone === "free"))
        requestReviewCount(bucket);
      const what = kind === "template" ? "这个模板" : "这部作品";
      const head = status !== "approved" ? "已退回，作者会看到你写的原因"
        : kind === "free" ? "已通过，放进无收益区了" : "已通过，" + what + "和大家见面了";
      return [10, 20, 30, 50, 80, 100].includes(n)
        ? head + "。今天已经审了 " + n + " 件，辛苦啦！"
        : head + " · 今天第 " + n + " 件";
    },
    // 送审到现在多久了，排队久的一眼能看出来。
    since(card) {
      const t = Date.parse(card?.updated_at || card?.created_at || "");
      if (!Number.isFinite(t)) return "";
      const m = Math.max(0, Math.floor((Date.now() - t) / 60000));
      if (m < 1) return "刚刚";
      if (m < 60) return m + " 分钟前";
      const h = Math.floor(m / 60);
      return h < 24 ? h + " 小时前" : Math.floor(h / 24) + " 天前";
    },
    nextReview(currentId) {
      if (!vm) return null;
      return (
        (vm.pagedCards || []).find(
          (c) =>
            c.id !== currentId &&
            (c.review_status === "pending" || c.pending_revision?.status === "pending") &&
            !c.moderation_state &&
            c.uploader_user_id !== vm.currentUser?.id,
        ) || null
      );
    },
    get reviewTotal() {
      const { cards, templates } = this.reviewCounts;
      return cards == null || templates == null ? null : cards + templates;
    },
    get reviewAll() {
      return this.reviewTotal == null ? null : this.reviewTotal + (this.reviewCounts.free || 0);
    },
    // 当前这一队还有几件。
    get reviewHere() {
      return this.reviewZone === "free" ? this.reviewCounts.free : this.reviewTotal;
    },
    modTabs: [
      ["queue", "收益区待审", "ClipboardCheck"],
      ["free", "无收益区快审", "Gift"],
      ["archives", "补档申请", "FilePlus2"],
      ["card-holds", "下架管理", "CirclePause"],
      ["rejections", "今日退回", "History"],
      ["pauses", "冷静期", "Hourglass"],
      ["preview-timeouts", "开场白超时", "Timer"],
    ],
    modShow(name) {
      if (!vm?.isReviewQueue || name === studio.modKey) return;
      // 分页签往右点，内容从右边进；往左点就从左边进。
      const keys = studio.modTabs.map(([key]) => key), dir = keys.indexOf(name) < keys.indexOf(studio.modKey) ? "back" : "forward";
      Vue.nextTick?.(() => {
        for (const el of document.querySelectorAll?.(".catalog-navigation, #catalog-filters, .mod-list") || []) if (el.offsetParent) glide(el, dir);
      });
      if (name !== "queue" && name !== "free") return vm.openReviewInbox(name);
      const zone = name === "free" ? "free" : "revenue", moved = studio.reviewZone !== zone;
      studio.reviewZone = zone;
      if (moved) {
        vm.searchQuery = "";
        vm.selectedTag = "";
        vm.contentSection = "all";
      }
      studio.modTab = "queue";
      if (moved) return vm.loadCatalog();
    },
    // 一张卡的脚本检查。没查过的由服务器当场查完并存下。
    async readScan(id) {
      const response = await fetch("/api/moderation/cards/" + encodeURIComponent(id) + "/scan", {
        headers: vm.isAdmin ? {} : vm.userAuthHeaders(), cache: "no-store", credentials: "same-origin",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "检查结果没有取到");
      return data;
    },
    // 手机底栏：一步换栏目，不用每次去开左上角的菜单。中间是最常用的投稿。
    get dock() {
      if (!vm) return [];
      const templates = vm.currentTab === "all" && vm.contentSection === "uitemplates";
      return [
        ["overview", "创作中心", "LayoutDashboard", this.overview],
        ["mine", "作品", "LibraryBig", !!vm.viewingOwnCards],
        [templates || (vm.viewingOwnCards && vm.contentSection === "uitemplates") ? "template-upload" : "upload", "投稿", "Upload", false],
        vm.canModerate ? ["reviews", "审核", "ShieldCheck", !!vm.isReviewQueue] : ["earnings", "收益", "Wallet", false],
        ["templates", "模板", "PanelsTopLeft", templates],
      ];
    },
    tools: [
      ["upload", "投稿角色卡", "FileUp", "阅读须知、作者认证与投稿"],
      [
        "template-upload",
        "发布 UI 模板",
        "PanelsTopLeft",
        "提交模板文件与预览",
      ],
      ["mine", "我的作品", "LibraryBig", "查看进度、编辑或管理可见性"],
      ["earnings", "创作收益", "Wallet", "热度收益、打赏与提现"],
    ],
    more: [
      ["messages", "消息通知", "Bell", "审核、关注和评论动态"],
      ["favorites", "我的收藏", "Bookmark", "查看已收藏作品和版本更新"],
      ["blocks", "屏蔽设置", "EyeOff", "标签、作品标题和作者"],
    ],
    async submit() {
      if (studio.sending) return;
      studio.sending = true;
      try {
        await vm.handleUserAuth();
      } finally {
        studio.sending = false;
      }
    },
    fromAuthorTemplates() {
      return intent === "author" && section === "templates" &&
        vm.currentTab === "author" && String(vm.viewingAuthor?.id) === id &&
        path() === "/author/" + id &&
        new URLSearchParams(location.search).get("section") === "templates";
    },
    openTag(tag) {
      if (embedded) {
        if (intent === "tags") notifyForm({ tag, position: vm.tagPosition?.(tag) });
        return;
      }
      // 标签库来自全站，不能把它套在模板、待审或个人作品列表上。
      // 无收益区的标签来自单独的分区，只在本人的列表内筛选。
      if (vm.contentSection === "unreviewed") {
        vm.showTagLibrary = false;
        vm.searchQuery = "";
        vm.selectedTag = tag;
        return;
      }
      const position = vm.tagPosition?.(tag);
      vm.showTagLibrary = false;
      if (position) {
        history.replaceState({ ...history.state, studioTags: { from: here(), position } }, "");
      }
      toExplore("", [tag], false, true);
    },
    showCards() {
      if (embedded) return;
      if (vm.currentTab === "all" && vm.contentSection === "uitemplates")
        return toExplore();
      vm.contentSection = "all";
    },
    searchWorks(query, tag) {
      if (embedded) return true;
      if (vm.currentTab === "all" && vm.contentSection === "all") {
        toExplore(query, [tag]);
        return true;
      }
      // 搜索审核作品时，不能让结果留在补档、下架或超时记录的背后。
      if (vm.isReviewQueue) studio.modTab = "queue";
      return false;
    },
    leave() {
      if (embedded) return notifyForm("close");
      if (fromReviewButton && history.length > 1 && !history.state?.rphFrom &&
          (path() === "/" || (section === "review" && path() === "/card/" + id))) {
        history.back();
        return;
      }
      if (fromSquare()) return history.back();
      // A dedicated return action must not send Back straight to a dismissed dialog.
      if (studio.fromAuthorTemplates() && !params.has("back") && /^\d+$/.test(id))
        return location.replace("/author/" + id);
      if (params.has("back")) location.replace(localBack);
      else location.assign(localBack);
    },
    go(name) {
      if (embedded && name !== intent) return;
      if (name !== "messages") followMessage();
      studio.drawer = false;
      vm.showUserMenu = false;
      vm.showNotifications = false;
      if (vm.showEmailBindModal) return;
      // 完整目录已经并进广场的探索页（服务端分页，能翻遍全站），这里只做转跳。
      if (name === "catalog") return toExplore(vm.searchQuery, [vm.selectedTag]);
      if (
        (protectedViews.includes(name) ||
          (name === "template-upload" && !vm.isAdmin)) &&
        !vm.isLoggedIn
      ) {
        retry = name;
        vm.userAuthMode = "login";
        vm.showUserAuthModal = true;
        return;
      }
      retry = null;
      if (["login", "register", "forgot"].includes(name)) {
        if (vm.isLoggedIn) return studio.go("settings");
        vm.userAuthMode = name;
        vm.showUserAuthModal = true;
        return;
      }
      if (
        [
          "reviews",
          "archives",
          "rejections",
          "pauses",
          "card-holds",
          "preview-timeouts",
        ].includes(name) &&
        !vm.canModerate
      ) {
        vm.showAdminLogin = true;
        return;
      }
      if (
        ["archives", "rejections", "pauses", "card-holds", "preview-timeouts"].includes(
          name,
        )
      ) {
        vm.openReviewInbox(name);
        return;
      }
      const pages = [
        "overview",
        "mine",
        "reviews",
        "templates",
        "mytemplates",
      ];
      if (pages.includes(name)) {
        entryAction = "";
        slideTo(name, studio.page);
        studio.page = name;
        vm.searchQuery = "";
        vm.selectedTag = "";
        if (name === "reviews") Object.assign(studio, { modTab: "queue", reviewZone: "revenue" });
        if (name === "mine" || name === "reviews" || name === "mytemplates")
          vm.openMine(name !== "reviews");
        else vm.currentTab = "all";
        vm.contentSection = ["templates", "mytemplates"].includes(name)
          ? "uitemplates"
          : "all";
        if (path() === "/") replacePage(address(name));
        window.scrollTo({ top: 0, behavior: "instant" });
        return;
      }
      const actions = {
        upload: () => vm.handleUploadClick(null, "all"),
        "template-upload": () => vm.handleUploadClick(null, "uitemplates"),
        favorites: () => vm.openFavorites(),
        settings: () => vm.openUserSettingsModal(),
        covers: () => studio.openCovers(),
        email: () => vm.openEmailChange(),
        earnings: () => vm.openNewApiModal(),
        messages: () => Vue.nextTick(() => vm.toggleNotifications()),
        blocks: () => vm.openBlockSettings(),
        tags: () => vm.handleLogoClick(),
        search: () => vm.openSearch(),
        rules: () => vm.openRecommendationRules(),
        announcement: () => {
          vm.showAnnouncementModal = true;
        },
        admin: () => {
          if (vm.isAdmin) studio.go("reviews");
          else vm.showAdminLogin = true;
        },
        cup: () => {
          window.rememberEventLink?.("/events/typhon.html");
          location.assign("/events/typhon.html");
        },
      };
      actions[name]?.();
    },
    get overview() {
      return (
        this.page === "overview" &&
        (!this.ready ||
          !vm ||
          (vm.currentTab === "all" &&
            vm.contentSection === "all" &&
            !vm.searchQuery &&
            !vm.selectedTag))
      );
    },
  });
  const reviewDay = () =>
    new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const reviewKey = () => "rph-reviewed-" + (vm?.currentUser?.id || (vm?.isAdmin ? "admin" : "guest"));
  function readReviewed() {
    try {
      const saved = JSON.parse(localStorage.getItem(reviewKey()));
      return saved?.day === reviewDay() && Number.isInteger(saved.n) ? saved.n : 0;
    } catch {
      return 0;
    }
  }
  // 审核员带 mine=1 取列表，服务端给的就是待审队列；总数在 X-Total-Count。管理员靠登录 cookie。
  const reviewRequests = new Map();
  const reviewReadAt = { cards: 0, templates: 0 };
  const needsCount = key => !reviewRequests.has(key) &&
    (studio.reviewCounts[key] === null || Date.now() - reviewReadAt[key] > 30000);
  function cancelReviewCount(kind) {
    reviewRequests.get(kind)?.abort();
    reviewRequests.delete(kind);
  }
  function recordReviewCount(kind, header) {
    const count = /^\d+$/.test(header) ? Number(header) : NaN;
    studio.reviewCounts[kind] = Number.isSafeInteger(count) ? count : null;
    studio.reviewCountFailed[kind] = studio.reviewCounts[kind] === null;
    reviewReadAt[kind] = Date.now();
  }
  // 和广场换页同一组参数：往前从右边进，往回从左边进。系统要求减少动态效果时不动。
  function glide(el, dir = "forward") {
    if (!el?.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    el.animate([{ opacity: 0, transform: dir === "back" ? "translateX(-18px)" : "translateX(18px)" }, { opacity: 1, transform: "none" }],
      { duration: 280, easing: "cubic-bezier(.2,.8,.2,1)" });
  }
  function recordSideCounts(headers) {
    if (!vm?.canModerate) return;
    for (const [key, name] of [["free", "X-Free-Queue-Count"], ["revised", "X-Revised-Hold-Count"]]) {
      const count = headers.get(name);
      if (/^\d+$/.test(count)) studio.reviewCounts[key] = Number(count);
    }
  }
  async function requestReviewCount(kind) {
    if (embedded || !vm?.canModerate) return;
    cancelReviewCount(kind);
    const controller = new AbortController();
    reviewRequests.set(kind, controller);
    studio.reviewCounts[kind] = null;
    studio.reviewCountFailed[kind] = false;
    const path = kind === "cards"
      ? "/api/cards?mine=1&zone=reviewed&view=list&limit=1&count_only=1&queue=revenue"
      : "/api/ui-templates?mine=1&limit=1&count_only=1";
    const timeout = setTimeout(() => controller.abort(), 15000);
    let total = null;
    try {
      const response = await fetch(path, {
        headers: vm.isAdmin ? {} : vm.userAuthHeaders(), cache: "no-store",
        credentials: "same-origin", priority: "low", signal: controller.signal,
      });
      if (response.ok) {
        total = response.headers.get("X-Total-Count");
        if (kind === "cards" && reviewRequests.get(kind) === controller) recordSideCounts(response.headers);
      }
    } catch {
      // 未收到总数时保留未知状态，允许单独重试。
    } finally {
      clearTimeout(timeout);
      if (reviewRequests.get(kind) === controller) {
        reviewRequests.delete(kind);
        if (vm.canModerate) recordReviewCount(kind, total);
      }
    }
  }
  // 以前投的卡没存检查结果。进了队列就一张张补查，不一次全发出去。
  let scanRun = 0;
  async function fillScans(cards) {
    const run = ++scanRun;
    for (const card of cards) {
      if (card.scan !== null) continue;
      if (run !== scanRun || !vm.isReviewQueue) return;
      try {
        const { kind, alerts } = await studio.readScan(card.id);
        card.scan = { kind, alerts };
      } catch {
        card.scan = { failed: true };
      }
    }
  }
  // 正在读取的无筛选队列直接复用总数，另一栏只补一次。搜索结果数不能当作待审总数。
  function beginReviewList(kind, filtered, force) {
    if (!vm?.isReviewQueue) return;
    if (!filtered) {
      cancelReviewCount(kind);
      studio.reviewCounts[kind] = null;
      studio.reviewCountFailed[kind] = false;
    }
    for (const key of ["cards", "templates"]) {
      if (key === kind && !filtered) continue;
      // 无收益区那一队的数随收益区一起带回来。
      const own = key === (kind === "free" ? "cards" : kind);
      if ((own && filtered && force) || needsCount(key))
        requestReviewCount(key);
    }
    if (!filtered) return header => recordReviewCount(kind, header);
  }
  // 每次回到创作中心都重新取，新数字到之前留着旧的。换了账号，旧请求的结果不能写进来。
  let statsRequest = 0;
  async function loadStats() {
    const id = vm.currentUser.id, request = ++statsRequest;
    let data = null;
    try {
      const response = await fetch("/api/user/creator-stats", { headers: vm.userAuthHeaders(), cache: "no-store" });
      if (response.ok) data = await response.json();
    } catch {
      // 没取到就保持原样，下次回到创作中心再取。
    }
    if (!data || request !== statsRequest || vm.currentUser?.id !== id) return;
    studio.stats = data;
    if (!studio.dealt) setTimeout(() => (studio.dealt = true), 900);
  }
  function bind(instance) {
    vm = instance;
    // 只监听本次入口。关闭子层（如设置里的换绑邮箱）不影响外层。
    const field = entryPanels[intent];
    if (field || intent === "covers") vm.$watch(() => field ? vm[field] : studio.covers.open, (open, wasOpen) => {
      if (open || !wasOpen || !entryAction) return;
      // 标签库跳探索会暂时关闭，位置已经写进历史，回到本页时还要恢复。
      if (intent === "tags" && savedTagPosition()) return;
      finishEntry();
    });
    const nativeDialog = { blocks: vm.blockDialog, rules: vm.rulesDialog }[intent];
    nativeDialog?.addEventListener?.("close", () => {
      if (!nativeDialog.open) finishEntry();
    });
    globalThis.addEventListener?.("pageshow", (event) => {
      if (!event.persisted) return;
      const saved = savedTagPosition();
      if (saved && !vm.showTagLibrary) vm.restoreTagLibrary(saved);
    });
    // 详情里的作品从待审变成通过或退回，记下来，底部换成下一步的按钮。
    // 新卡看审核状态，已公开作品的新版看新版的状态（通过后新版没了，退回后变成 rejected）。
    const reviewState = (card) =>
      card?.pending_revision?.status === "pending" ? "pending"
        : ["approved", "unreviewed"].includes(card?.review_status)
          ? card.pending_revision?.status === "rejected" ? "rejected" : "approved"
          : card?.review_status;
    vm.$watch(
      () => [vm.selectedCard?.id, reviewState(vm.selectedCard)],
      ([id, status], before) => {
        if (!id) return (studio.lastReviewed = null);
        const [oldId, oldStatus] = before || [];
        if (vm.canModerate && id === oldId && oldStatus === "pending" && ["approved", "rejected"].includes(status))
          studio.lastReviewed = { id, status };
        else if (id !== oldId) studio.lastReviewed = null;
      },
    );
    vm.$watch(() => (vm.isReviewQueue && vm.contentSection === "all" ? vm.pagedCards : null), (cards) => cards && fillScans(cards));
    vm.$watch(
      () => [vm.currentUser?.id, vm.isAdmin],
      () => (studio.reviewedToday = readReviewed()),
      { immediate: true },
    );
    // 登录、回到创作中心、投完稿关掉弹窗，都更新一次资料卡上的数字。
    vm.$watch(
      () => [vm.currentUser?.id, !embedded && studio.page === "overview" && (studio.ready || intent === "overview"), !!vm.showUploadModal],
      ([id, open, uploading], [before] = []) => {
        if (id !== before) studio.stats = null;
        if (id && open && !uploading) loadStats();
      },
      { immediate: true },
    );
    // 换身份立即作废旧请求。列表翻页和搜索不需要重复取两个总数。
    vm.$watch(
      () => [vm.canModerate, vm.isAdmin, vm.currentUser?.id],
      (next, previous) => {
        // 刷新下载余额会替换整个用户对象，同一账号和权限下保留正在加载的队列。
        if (previous && next.every((value, i) => value === previous[i])) return;
        vm.setReviewVisibility?.(false, false);
        for (const kind of ["cards", "templates"]) cancelReviewCount(kind);
        studio.reviewCounts = { cards: null, templates: null, free: null, revised: null };
        studio.reviewCountFailed = { cards: false, templates: false };
      },
      { flush: "sync" },
    );
    vm.$watch(
      () => [vm.isReviewQueue, studio.modTab],
      ([active, tab], [wasActive, previous]) => {
        const resumed = vm.setReviewVisibility?.(active, tab === "queue");
        if (!active || tab !== "queue") {
          for (const kind of ["cards", "templates"]) cancelReviewCount(kind);
        } else if (wasActive && previous !== "queue" && !resumed && !vm.loading) {
          for (const kind of ["cards", "templates"])
            if (needsCount(kind)) requestReviewCount(kind);
        }
      },
      { flush: "sync" },
    );
    vm.$watch(
      () => [studio.ready, vm.canModerate, vm.isAdmin, vm.currentUser?.id, vm.isReviewQueue],
      () => {
        if (!studio.ready || !vm.canModerate || vm.isReviewQueue) return;
        for (const kind of ["cards", "templates"])
          if (needsCount(kind)) requestReviewCount(kind);
      },
    );
    vm.$watch(
      () => [vm.showUserAuthModal, vm.showEmailBindModal, vm.isLoggedIn],
      ([auth, bind, logged]) => {
        if (auth && entryAction === "blocks") retry = "blocks";
        if (auth || bind) return;
        const target = retry;
        retry = null;
        if (!logged) return finishEntry();
        // 先完成原来的操作。投稿须知跳登录的续办由原投稿流程负责。
        if (target === "blocks") return Vue.nextTick(() => vm.openBlockSettings("mail"));
        if (target) return Vue.nextTick(() => studio.go(target));
        if (authEntry) finishEntry({ signedIn: true });
      },
    );
    vm.$watch(
      () => [vm.userAuthMode, vm.showUserAuthModal],
      () => {
        studio.passwordVisible = false;
      },
    );
    vm.$watch(
      () => vm.contentSection,
      (section) => {
        if (!studio.ready || !["all", "uitemplates"].includes(section)) return;
        if (vm.currentTab === "all" && studio.page !== "overview")
          studio.page = section === "uitemplates" ? "templates" : "catalog";
        else if (vm.currentTab === "mine" && !vm.isReviewQueue)
          studio.page = section === "uitemplates" ? "mytemplates" : "mine";
        else return;
        if (path() === "/" && !vm.showUploadModal)
          replacePage(address(studio.page));
      },
    );
    vm.$watch(
      () => vm.currentTab,
      (tab) => {
        if (tab === "mine")
          studio.page = vm.isReviewQueue
            ? "reviews"
            : vm.contentSection === "uitemplates"
              ? "mytemplates"
              : "mine";
        else if (
          tab === "all" &&
          ["mine", "reviews", "mytemplates"].includes(studio.page)
        )
          studio.page = "overview";
      },
    );
    // Native <dialog> elements already provide their own focus containment.
    // Keep stacked non-native forms (settings > email, reader > edit) accessible too.
    const layers = [
      ["showEmailBindModal", "#st-email-title"],
      ["showUserAuthModal", "#st-auth-title"],
      ["showAdminLogin", "#st-admin-title"],
      ["showTemplateEditModal", ".st-edit"],
      ["showEditModal", ".st-edit"],
      ["showUserSettingsModal", ".st-settings"],
      ["covers", ".st-covers"],
    ];
    const shown = key => key === "covers" ? studio.covers.open : vm[key];
    const activePanel = () => {
      const layer = layers.find(([key]) => shown(key));
      if (layer)
        return document.querySelector(layer[1])?.closest('[role="dialog"]');
      if (studio.drawer) return document.querySelector(".st-rail.shown");
    };
    let previousFocus;
    vm.$watch(
      () =>
        layers.find(([key]) => shown(key))?.[0] || (studio.drawer ? "drawer" : ""),
      async (key, prior) => {
        if (!prior) previousFocus = document.activeElement;
        await Vue.nextTick();
        if (document.querySelector("dialog[open]")) return;
        const panel = activePanel();
        if (!panel) {
          if (previousFocus?.isConnected)
            previousFocus.focus({ preventScroll: true });
          return;
        }
        const first = panel.querySelector("input:not([type=file],[disabled])");
        const target = vm.windowWidth > 820 && first ? first : panel;
        if (target === panel) panel.tabIndex = -1;
        target.focus({ preventScroll: true });
      },
    );
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]"))
        return;
      if (event.key === "Tab") {
        const panel = activePanel();
        if (!panel) return;
        const controls = Array.from(
          panel.querySelectorAll(
            'a[href],button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),iframe,[tabindex="0"]',
          ),
        ).filter((el) => el.getClientRects().length);
        if (!controls.length) return;
        const first = controls[0],
          last = controls[controls.length - 1],
          active = document.activeElement;
        if (
          !panel.contains(active) ||
          (event.shiftKey
            ? active === first || active === panel
            : active === last)
        ) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
        return;
      }
      if (event.key !== "Escape") return;
      if (studio.storageWarning) return studio.leave();
      if (vm.showEmailBindModal) {
        if (vm.emailChangeMode) vm.showEmailBindModal = false;
        return;
      }
      if (vm.showAnnouncementModal) {
        vm.closeAnnouncement();
        return;
      }
      if (vm.showUserAuthModal) {
        if (!studio.sending) vm.showUserAuthModal = false;
        return;
      }
      if (vm.showAdminLogin) {
        vm.showAdminLogin = false;
        return;
      }
      if (studio.covers.open) {
        studio.closeCovers();
        return;
      }
      if (vm.showR18Modal) {
        vm.showR18Modal = false;
        return;
      }
      if (vm.showHeatEditModal) {
        vm.showHeatEditModal = false;
        return;
      }
      if (vm.showSearchModal) {
        vm.closeSearch();
        return;
      }
      if (vm.showTagLibrary) {
        vm.showTagLibrary = false;
        return;
      }
      if (vm.showEditModal) {
        if (!vm.isEditUploading) vm.showEditModal = false;
        return;
      }
      if (vm.showTemplateEditModal) {
        if (!vm.isTemplateEditSaving) vm.showTemplateEditModal = false;
        return;
      }
      if (vm.showUserSettingsModal && !vm.userSettingsSaving) {
        vm.showUserSettingsModal = false;
        return;
      }
      if (
        vm.showNewApiModal &&
        !vm.newApiSaving &&
        !vm.newApiUnbinding &&
        !vm.newApiRedeeming
      ) {
        vm.showNewApiModal = false;
        return;
      }
      if (vm.showTipModal && !vm.tipSubmitting) {
        vm.showTipModal = false;
        return;
      }
      vm.showUserMenu = false;
      vm.showNotifications = false;
      studio.drawer = false;
    });
  }
  async function start() {
    if (!embedded) return openEntry();
    try {
      await openEntry();
      await Vue.nextTick();
      notifyForm("ready");
    } catch (error) {
      console.error("打开广场弹窗失败", error);
      notifyForm("close");
    }
  }
  async function openEntry() {
    // 旧工作台赛事链接只做一次替换，避免后退时再次进入转跳页。
    if (intent === "cup") {
      const track = params.get("track");
      const query = track ? "?" + new URLSearchParams({ track }) : "";
      return location.replace("/events/typhon.html" + query + (location.hash || ""));
    }
    studio.ready = true;
    if (vm.showEmailBindModal) {
      const done = vm.$watch(
        () => vm.showEmailBindModal,
        (open) => {
          if (!open) {
            done();
            if (vm.isLoggedIn) start();
            else if (embedded || fromSquare()) studio.leave();
            else studio.go("overview");
          }
        },
      );
      return;
    }
    if (authEntry || entryPanels[intent] || protectedViews.includes(intent) || ["blocks", "rules"].includes(intent))
      entryAction = intent;
    const savedTags = embedded
      ? intent === "tags" && frame.dataset.tagPosition && JSON.parse(frame.dataset.tagPosition)
      : savedTagPosition();
    if (savedTags) {
      // 从工作台的其他页面打开标签库时，先还原底层页面，别重新弹出原入口的表单。
      if (["mine", "mytemplates", "templates", "reviews"].includes(intent)) studio.go(intent);
      else if (studio.fromAuthorTemplates() || intent === "template") vm.contentSection = "uitemplates";
      await Vue.nextTick();
      if (!vm.showUserAuthModal && !vm.showAdminLogin) await vm.restoreTagLibrary(savedTags);
      return;
    }
    if (authEntry) {
      if (vm.isLoggedIn) return finishEntry();
      studio.go(intent);
      // 广场的登录框已经验过密码，发现还要换密码或绑邮箱才转过来，这里直接接着走。
      const handoff = embedded && frame.signinHandoff;
      if (handoff) {
        delete frame.signinHandoff;
        Object.assign(vm.userAuthForm, handoff);
        await studio.submit();
      }
      return;
    }
    if (!itemKinds.includes(intent)) {
      if (embedded || !params.has("review")) {
        if (intent === "catalog") return toExplore(params.get("q"), params.getAll("tag"), true);
        studio.go(intent);
        if (intent === "search" && params.has("q"))
          vm.searchDraft = params.get("q").trim().slice(0, 100);
      }
      return;
    }
    if (!validId(id)) return;
    if (studio.fromAuthorTemplates()) {
      vm.contentSection = "uitemplates";
    }
    if (intent === "template") {
      studio.page = "templates";
      vm.contentSection = "uitemplates";
    }
    await Vue.nextTick();
    if (section === "comments" && (vm.selectedCard || vm.selectedTemplate))
      vm.scrollToComments();
    else if (section === "edit" && vm.selectedCard)
      vm.startEditCard(vm.selectedCard);
    else if (section === "edit" && vm.selectedTemplate)
      vm.startEditTemplate(vm.selectedTemplate);
    else if (section === "tip" && vm.selectedCard?.uploader_user_id) {
      const authorId = vm.selectedCard.uploader_user_id;
      await vm.openAuthor(authorId);
      const ready = () =>
        vm.currentTab === "author" &&
        vm.viewingAuthor?.id === authorId &&
        Boolean(vm.viewingAuthor?.username);
      if (ready()) {
        if (vm.canTipAuthor) vm.openTipModal();
        return;
      }
      const done = vm.$watch(ready, (visible) => {
        if (!visible) return;
        done();
        if (vm.canTipAuthor) vm.openTipModal();
      });
      setTimeout(done, 10000);
    } else if (["download", "import"].includes(section)) {
      const button = document.querySelector(
        '[data-transfer="' + section + '"]:not([disabled])',
      );
      button?.focus({ preventScroll: true });
    }
  }
  function followMessage() {
    if (entryAction === "messages") finishEntry({ stay: true });
  }
  function closeFavorites() {
    if (entryAction === "favorites") finishEntry();
  }
  return { studio, icon, bind, start, path, url, beginReviewList, requestReviewCount, recordSideCounts, glide, clearTagPosition,
    followMessage, closeFavorites, finishEmbedded };
})();
