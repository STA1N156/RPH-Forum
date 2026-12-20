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
  const intent = params.get("open") || "overview";
  // 跨域父页拿不到 frameElement。普通工作台和 RP-Hub 的外层 iframe
  // 都没有广场为本次操作写入的标记，单靠地址参数不能进入弹窗模式。
  const frame = globalThis.window?.frameElement;
  const embedded = frame?.dataset?.spaceAction === intent &&
    ["settings", "blocks", "earnings", "upload", "template-upload", "login", "register", "tags"].includes(intent);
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
    // 待审角色卡、UI 模板各几件：侧栏、分页签和类型切换上都显示，模板队列也不会被漏看。
    reviewCounts: { cards: null, templates: null },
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
      if (!vm?.isReviewQueue || (vm.contentSection === "uitemplates") !== (bucket === "templates"))
        requestReviewCount(bucket);
      const what = kind === "template" ? "这个模板" : "这部作品";
      const head = status === "approved" ? "已通过，" + what + "和大家见面了" : "已退回，作者会看到你写的原因";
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
    modTabs: [
      ["queue", "待审作品", "ClipboardCheck"],
      ["archives", "补档申请", "FilePlus2"],
      ["card-holds", "下架复核", "CirclePause"],
      ["rejections", "今日退回", "History"],
      ["preview-timeouts", "开场白超时", "Timer"],
    ],
    modShow(name) {
      if (!vm?.isReviewQueue) return;
      if (name === "queue") studio.modTab = name;
      else return vm.openReviewInbox(name);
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
          "card-holds",
          "preview-timeouts",
        ].includes(name) &&
        !vm.canModerate
      ) {
        vm.showAdminLogin = true;
        return;
      }
      if (
        ["archives", "rejections", "card-holds", "preview-timeouts"].includes(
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
        studio.page = name;
        vm.searchQuery = "";
        vm.selectedTag = "";
        if (name === "reviews") studio.modTab = "queue";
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
  async function requestReviewCount(kind) {
    if (embedded || !vm?.canModerate) return;
    cancelReviewCount(kind);
    const controller = new AbortController();
    reviewRequests.set(kind, controller);
    studio.reviewCounts[kind] = null;
    studio.reviewCountFailed[kind] = false;
    const path = kind === "cards"
      ? "/api/cards?mine=1&zone=reviewed&view=list&limit=1&count_only=1"
      : "/api/ui-templates?mine=1&limit=1&count_only=1";
    const timeout = setTimeout(() => controller.abort(), 15000);
    let total = null;
    try {
      const response = await fetch(path, {
        headers: vm.isAdmin ? {} : vm.userAuthHeaders(), cache: "no-store",
        credentials: "same-origin", priority: "low", signal: controller.signal,
      });
      if (response.ok) total = response.headers.get("X-Total-Count");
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
      if ((key === kind && force) || needsCount(key))
        requestReviewCount(key);
    }
    if (!filtered) return header => recordReviewCount(kind, header);
  }
  function bind(instance) {
    vm = instance;
    // 只监听本次入口。关闭子层（如设置里的换绑邮箱）不影响外层。
    const field = entryPanels[intent];
    if (field) vm.$watch(() => vm[field], (open, wasOpen) => {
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
        : card?.review_status === "approved" && card?.pending_revision?.status === "rejected" ? "rejected"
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
    vm.$watch(
      () => [vm.currentUser?.id, vm.isAdmin],
      () => (studio.reviewedToday = readReviewed()),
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
        studio.reviewCounts = { cards: null, templates: null };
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
    ];
    const activePanel = () => {
      const layer = layers.find(([key]) => vm[key]);
      if (layer)
        return document.querySelector(layer[1])?.closest('[role="dialog"]');
      if (studio.drawer) return document.querySelector(".st-rail.shown");
    };
    let previousFocus;
    vm.$watch(
      () =>
        layers.find(([key]) => vm[key])?.[0] || (studio.drawer ? "drawer" : ""),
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
      if (vm.isLoggedIn) finishEntry();
      else studio.go(intent);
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
  return { studio, icon, bind, start, path, url, beginReviewList, requestReviewCount, clearTagPosition,
    followMessage, closeFavorites, finishEmbedded };
})();
