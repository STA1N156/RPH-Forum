const { createApp, h, nextTick } = Vue;
const key = "wanxiang-preview-1";
function preferences() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(key)) || {};
    delete stored.mate;
  } catch {}
  return {
    mode: "网格",
    cols: 4,
    phone: 2,
    images: true,
    size: 14,
    flow: true,
    light: false,
    saved: [],
    history: [],
    recent: [],
    follows: [],
    presets: [],
    banner: true,
    summary: true,
    ...stored,
  };
}
const keys = {
  收藏最多: "favorite_count",
  浏览最多: "views_count",
  评论最多: "comment_count",
  下载最多: "downloads_count",
};
const setting = (id, values) => ({ id, values });
// 分区偏好跨页面生效，关键词和标签等条件只跟随当前列表。
const audienceNames = { male: "男性向", female: "女性向", general: "全性向" };
const ratingNames = { ordinary: "非 R18", r18: "R18" };
// 老的常用筛选和浏览记录没有分区字段。按固定顺序去重，等价的勾选共用同一条记录。
function selections(names, values) {
  const all = Object.keys(names);
  const selected = all.filter(key => Array.isArray(values) && values.includes(key));
  return selected.length ? selected : all;
}
function matchesPartitions(c, f) {
  return (!f.ratings || f.ratings.includes(c.is_r18 ? "r18" : "ordinary")) &&
    (!f.audiences || f.audiences.includes(c.audience || "general"));
}
function partitionsOf(f) {
  return {
    audiences: selections(audienceNames, f?.audiences),
    ratings: selections(ratingNames, f?.ratings),
  };
}
function partitionQuery(f) {
  const params = new URLSearchParams();
  remoteMixin.addPartitions?.(params, f);
  return params.toString();
}
function savedPartitions() {
  const f = typeof SquareAPI !== "undefined" && SquareAPI.readPartitions?.();
  const scope = partitionsOf(f);
  if (f && !SquareAPI.token()) scope.ratings = Object.keys(ratingNames);
  return scope;
}
// 频道、常用筛选和分享链接可以临时指定分区。旧历史记录不能撤销后来应用的全局选择。
function scopedFilters(view, global) {
  const f = copyFilters(view?.filters || {});
  if (!view?.filters || (view.partitionScope != null && view.partitionScope !== partitionQuery(global)))
    Object.assign(f, partitionsOf(global));
  else {
    if (!view.filters.audiences) f.audiences = [...global.audiences];
    if (!view.filters.ratings) f.ratings = [...global.ratings];
  }
  return f;
}
const blank = () => ({
  audiences: Object.keys(audienceNames),
  ratings: Object.keys(ratingNames),
  tags: [],
  exclude: "",
  // 世界书条数「最少-最多」和有没有变量 UI（"1" 有，"0" 没有），见 square-remote.js 的 content。
  books: "",
  ui: "",
  min: 0,
  any: false,
  hideAuthors: [],
  hideTags: [],
  unseen: false,
});
const contentOf = (f) => remoteMixin.content?.clean(f) || { books: "", ui: "" };
const copyFilters = (f) => ({
  ...blank(),
  ...f,
  ...partitionsOf(f),
  ...contentOf(f),
  tags: [...(f.tags || [])],
  hideAuthors: [...(f.hideAuthors || [])],
  hideTags: [...(f.hideTags || [])],
});
const defaultView = () => ({
  savedSearch: "",
  feed: "",
  query: "",
  genre: "",
  writer: null,
  // 作者主页上看的是哪个区："" 是收益区，"unreviewed" 是无收益区。
  zone: "",
  filters: blank(),
  sort: "综合排序",
  // 书单栏目里看到哪一层，见 square-lists.js 的 at。
  list: "",
});
const paths = {
  广场: "home",
  探索: "explore",
  排行榜: "charts",
  赛事: "events",
  抽卡: "draw",
  书单: "lists",
  无收益区: "free",
  收藏: "saved",
  关注: "following",
  足迹: "history",
};
const plainState = (value) => JSON.parse(JSON.stringify(value));
// 公开链接只带浏览条件。个人屏蔽、未读筛选、滚动位置等仅保存在当前历史条目。
const feeds = ["newest", "releases", "featured"];
const listAt = (hash) => /^lists\/([A-Za-z0-9-]{1,64}(?:\/(?:edit|talk))?)$/.exec(hash || "")?.[1] || "";
const tabAt = (hash) => (listAt(hash) ? "书单" : Object.keys(paths).find((k) => paths[k] === hash));
// 只认当前标签页从工作台发起的这一次导航。分享或直接打开同一个筛选地址仍然回广场。
function fromStudioTags() {
  try {
    const key = "plaza-tag-entry";
    const raw = sessionStorage.getItem(key);
    if (!raw) return false;
    sessionStorage.removeItem(key);
    const { target, from, at } = JSON.parse(raw);
    const source = new URL(from, location.origin);
    const age = Date.now() - at;
    return history.length > 1 && age >= 0 && age < 60000 &&
      source.origin === location.origin && source.pathname === "/studio.html" &&
      location.hash === "#explore" && target === location.pathname + location.search + location.hash;
  } catch {
    return false;
  }
}
function linkedView(global, hash = location.hash.slice(1)) {
  const p = new URLSearchParams(location.search);
  const from = hash.startsWith("card/") ? p.get("from") : "";
  const tab = tabAt(hash) || (/^author\/\d+$/.test(from) ? "探索" : tabAt(from));
  if (tab === "排行榜") return { tab, ranking: charts.includes(p.get("ranking")) ? p.get("ranking") : "daily" };
  if (tab === "书单") return { tab, list: listAt(hash) || listAt(from) };
  if (tab && !remoteMixin.catalogTabs.includes(tab)) return { tab };
  if (!tab && (hash || !["/", "/index.html"].includes(location.pathname))) return { tab: "广场" };
  const sort = remoteMixin.sortFromLink(p.get("sort"));
  const feed = p.get("sort") === "featured" ? "featured" : feeds.includes(p.get("feed")) ? p.get("feed") : "";
  const query = (p.get("q") || "").trim().slice(0, 100);
  const tags = [...new Set(p.getAll("tag").map(t => t.trim().slice(0, 100)).filter(Boolean))];
  const genre = [...(remoteMixin.genres || []), "其他"].includes(p.get("genre")) ? p.get("genre") : "";
  const audiences = selections(audienceNames, (p.get("audiences") || p.get("audience") || "").split(","));
  const ratings = p.get("only_r18") === "1" ? ["r18"] : p.get("exclude_r18") === "1" ? ["ordinary"] : Object.keys(ratingNames);
  const inside = contentOf({ books: p.get("books"), ui: p.get("ui") });
  if (!tab && !sort && !feed && !genre && !query && !tags.length && !inside.books && !inside.ui && audiences.length === 3 && ratings.length === 2) return { tab: "广场" };
  return {
    tab: tab || "探索", query, genre, feed, sort: sort || "综合排序",
    filters: { ...blank(), ...inside, tags, any: p.get("any") === "1",
      audiences: p.has("audiences") || p.has("audience") ? audiences : global.audiences,
      ratings: p.has("only_r18") || p.has("exclude_r18") ? ratings : global.ratings },
  };
}
function viewAddress(view, cardId) {
  const p = new URLSearchParams(location.search);
  for (const key of ["q", "tag", "any", "genre", "audience", "audiences", "only_r18", "exclude_r18", "feed", "sort", "ranking", "from", "books", "ui"]) p.delete(key);
  let hash = paths[view.tab];
  if (remoteMixin.catalogTabs.includes(view.tab)) {
    if (view.writer?.id) hash = "author/" + view.writer.id;
    if (view.query) p.set("q", view.query);
    for (const tag of view.filters.tags) p.append("tag", tag);
    if (view.filters.tags.length && view.filters.any) p.set("any", "1");
    if (view.genre) p.set("genre", view.genre);
    if (!view.partitionScope || view.partitionScope !== partitionQuery(view.filters))
      remoteMixin.addPartitions?.(p, view.filters);
    remoteMixin.content?.put(p, view.filters);
    if (feeds.includes(view.feed)) p.set("feed", view.feed);
    const sort = remoteMixin.sortLink?.(view.sort);
    if (sort) p.set("sort", sort);
  } else if (view.tab === "排行榜" && view.ranking !== "daily") p.set("ranking", view.ranking);
  else if (view.tab === "书单" && view.list) hash += "/" + view.list;
  if (cardId) {
    if (view.tab !== "广场") p.set("from", hash);
    hash = "card/" + cardId;
  }
  // index.html 使用 <base>，只有 hash 的相对地址会丢失当前查询参数。
  const root = location.search || (location.pathname && location.pathname !== "/") ? "/" : "";
  return (p.size ? "/?" + p : root) + "#" + hash;
}
const app = createApp({
  mixins: [readingMixin, sectionsMixin, hubMixin, remoteMixin, noticeMixin],
  data: () => ({
    p: preferences(),
    cards: [],
    ready: false,
    catalogReady: false,
    loadingCatalog: false,
    error: "",
    externalCard: "",
    // 面板里一层层点进去的来处，用来返回上一级。
    panelTrail: [],
    activity: null,
    main: null,
    panel: null,
    nav: {
      广场: "Compass",
      探索: "Telescope",
      排行榜: "ChartNoAxesColumn",
      书单: "BookMarked",
      无收益区: "Gift",
      抽卡: "Dices",
      赛事: "Trophy",
    },
    mine: { 关注: "Users", 收藏: "Bookmark", 足迹: "History" },
    dock: {
      广场: "Compass",
      探索: "Telescope",
      抽卡: "Dices",
      榜单: "ChartNoAxesColumn",
      我的: "UserRound",
    },
    audienceNames, ratingNames,
    genreIcons: {
      现代: "Building2",
      古代: "Landmark",
      西幻: "Castle",
      东幻: "Mountain",
      未来: "Orbit",
      其他: "Boxes",
    },
    modes: { 网格: "LayoutGrid", 瀑布: "Columns3", 列表: "List" },
    // 探索默认是服务端按推荐规则排的随机推荐；另外三个是榜单。
    catalogFeeds: {
      "": "随机推荐",
      newest: "最新上架",
      releases: "最近更新",
      featured: "精选",
    },
    ranking: "daily",
    keys,
    options: {
      浏览布局: setting("mode", { 网格: "网格", 瀑布: "瀑布", 列表: "列表" }),
      电脑每行: setting("cols", { "3 张": 3, "4 张": 4, "5 张": 5 }),
      手机每行: setting("phone", { "1 张": 1, "2 张": 2 }),
      字号: setting("size", { 小: 13, 中: 14, 大: 16 }),
      卡片内容: setting("summary", { 完整: true, 精简: false }),
      封面: setting("images", { 显示: true, 隐藏: false }),
      赛事横幅: setting("banner", { 显示: true, 隐藏: false }),
      加载方式: setting("flow", { 连续滚动: true, 分页: false }),
      外观: setting("light", { 深色: false, 浅色: true }),
    },
    tab: "广场",

    slide: 0,
    touch: null,
    drawer: false,
    mini: true,
    scrolled: false,
    modal: "",
    item: null,
    readerMark: null,
    depth: 0,
    sequence: [],
    origin: "",

    message: "",
    timer: null,
    term: "",
    suggest: false,
    ...defaultView(),
    partitions: savedPartitions(),
    catalogVersion: 0,
    catalogController: null,
    draft: blank(),
    findTag: "",
    findAuthor: "",
    findHideTag: "",
    bookSteps: remoteMixin.content?.steps || [],
    resumeOffer: false,
    guideInvite: false,
    guideList: [],
    heroHold: false,
    // 赛事区: real facts from the event pages only.
    events: [
      {
        id: "typhon",
        name: "提丰杯",
        status: "live",
        label: "第一届角色卡创作赛",
        org: "RP Hub 官方赛事",
        art: "/events/typhon/key-v3.webp",
        pos: "50% 40%",
        stats: [
          ["赛道", "3 条", "Route"],
          ["届次", "第一届", "Flag"],
          ["状态", "进行中", "Activity"],
        ],
        href: "/events/typhon.html",
        tracks: [
          ["心动纯爱", "纯爱、陪伴与双向奔赴"],
          ["万象沙盒", "多角色、多势力的自由探索"],
          ["脑洞大开", "非常规视角与特殊互动规则"],
        ],
        links: [
          ["赛事详情", "/events/typhon.html"],
          ["投稿方式", "/events/typhon.html#entry-title"],
          ["奖池", "/events/typhon.html#prize-title"],
          ["赛程", "/events/typhon.html#schedule-title"],
        ],
      },
      {
        id: "pure-love",
        name: "纯爱杯",
        status: "past",
        label: "成绩已公布",
        org: "往届赛事",
        art: "/events/pure-love/key-v3.webp",
        pos: "50% 72%",
        stats: [
          ["参赛作品", "33 部", "BookOpen"],
          ["已关联广场", "25 部", "Link"],
          ["冠军得分", "91 分", "Crown"],
        ],
        href: "/events/pure-love.html",
        champion: { work: "第17天的长椅", author: "紫临", score: 91 },
        links: [
          ["成绩册", "/events/pure-love.html"],
          ["往届目录", "/events/archive.html"],
        ],
      },
    ],
    evSlide: 0,
    evFilter: "all",
    evView: "list",
    savedViews: {},
    canBack: false,
    navIndex: 0,
    // 只在当前页面内递增。返回再前进时，历史序号可以相同，旧请求却已经过期。
    navigationVersion: 0,
    page: 1,
    end: 1,
    target: 1,
    batch: 24,
    // 手机换页时先只建首屏，还差几步补齐，见 frontFirst。
    brief: 0,
    width: innerWidth,
  }),
  watch: {
    // Each page explains itself once, the first time someone opens it.
    slide() {
      this.heroClock = Date.now();
    },
    evSlide() {
      this.heroClock = Date.now();
    },
    evFilter: "settleEvents",
    evView: "settleEvents",
    heroHold(v) {
      if (!v) this.heroClock = Date.now();
    },
    tab() {
      this.heroClock = Date.now();
    },
    ranking(k) {
      if (!charts.includes(k)) this.ranking = charts[0];
    },
    // 原地切换排序、频道或移除筛选时，同步改地址，刷新不会复活已移除的条件。
    browseAddress(address, previous) {
      if (!address || !previous || history.state?.detail || history.state?.spaceForm) return;
      const current = location.pathname + location.search + location.hash;
      if (address !== current && address !== location.hash) history.replaceState(this.pageState(), "", address);
    },
    "p.light"(light) {
      if (
        window.ForumTheme &&
        !ForumTheme.followsParent &&
        (document.documentElement.dataset.appTheme === "light") !== light
      )
        ForumTheme.toggle();
    },
    p: {
      deep: true,
      handler(v) {
        try {
          localStorage.setItem(key, JSON.stringify(v));
        } catch {
          this.notify("浏览器未允许保存，设置仅本次有效");
        }
      },
    },
  },
  computed: {
    partitionScope() {
      return partitionQuery(this.partitions);
    },
    partitionSummary() {
      const { ratings, audiences } = this.partitions;
      return [ratings.length === 1 && ratingNames[ratings[0]],
        audiences.length < 3 && audiences.map(k => audienceNames[k]).join("、")].filter(Boolean).join(" · ");
    },
    // 无收益区的卡只在那个区、作者主页、收藏和足迹里出现。逛的时候装进来过，也不能混进首页、抽卡、关注和搜索候选。
    mainCards() {
      return this.cards.filter((c) => c.review_status !== "unreviewed");
    },
    partitionCards() {
      return this.partitionScope ? this.mainCards.filter(c => matchesPartitions(c, this.partitions)) : this.mainCards;
    },
    localDraft() {
      const f = this.draft;
      return !!(f.tags.length || f.exclude.trim() || f.books || f.ui || Number(f.min) > 0 ||
        f.hideAuthors.length || f.hideTags.length || f.unseen);
    },
    browseAddress() {
      if (!this.ready || this.detailOpen) return "";
      return viewAddress(this.view());
    },
    activeAudience() {
      return this.tab === "探索" && !this.genre && !this.writer && !this.query &&
        this.filters.audiences?.join() !== this.partitions.audiences.join() &&
        this.filters.audiences?.length === 1 && this.filters.audiences[0] !== "general"
        ? this.filters.audiences[0] : "";
    },
    exploreHeader() {
      return this.width > 820 && this.catalogTab && !this.writer;
    },
    draftReady() {
      return this.draft.audiences.length > 0 && (this.user ? this.draft.ratings.length > 0 : this.draft.ratings.includes("ordinary"));
    },
    genres() {
      // 频道作品数按全站算；服务端数字到之前先用已装好的作品数。
      let tally = this.genreCounts ? { ...this.genreCounts } : {};
      if (!this.genreCounts)
        for (const c of this.mainCards) tally[c.g] = (tally[c.g] || 0) + 1;
      return Object.fromEntries(
        Object.entries(tally).sort((a, b) =>
          a[0] === "其他" ? 1 : b[0] === "其他" ? -1 : b[1] - a[1],
        ),
      );
    },
    tagIndex() {
      const counts = Object.create(null);
      for (const c of this.mainCards)
        for (const t of c.labels) counts[t] = (counts[t] || 0) + 1;
      return Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
    },
    popular() {
      return this.popularTags.slice(0, 18);
    },
    tagPool() {
      return [...new Set([...this.popularTags, ...this.tagIndex])];
    },
    tagSuggestions() {
      const q = this.findTag.trim().toLowerCase();
      if (!q) return this.popular;
      return this.tagPool
        .filter((t) => t.toLowerCase().includes(q))
        .sort(
          (a, b) =>
            Number(b.toLowerCase() === q) - Number(a.toLowerCase() === q),
        )
        .slice(0, 18);
    },
    byId() {
      return new Map(this.cards.map((c) => [c.id, c]));
    },
    activeDock() {
      return this.mine[this.tab]
        ? "我的"
        : this.tab === "排行榜"
          ? "榜单"
          : this.tab;
    },
    // 「综合排序」在各处实际是什么顺序。探索页跟服务端一致：搜索按相关度，
    // 标签、作者页、无收益区按上架时间，其余按推荐规则。
    defaultSortLabel() {
      const explore =
        !this.catalogTab
          ? ""
          : this.query.trim()
            ? "相关度"
            : this.filters.tags.length || this.writer || this.inFreeZone
              ? "默认 · 最新上架"
              : "推荐顺序";
      return (
        { 收藏: "最近收藏", 足迹: "最近浏览", 关注: "最近动态" }[this.tab] ||
        { newest: "首发时间", releases: "更新日期", featured: "精选顺序" }[
          this.feed
        ] ||
        explore ||
        "综合排序"
      );
    },
    headings() {
      return {
        广场: "广场",
        抽卡: "随机抽卡",
        书单: "书单",
        赛事: "赛事",
        排行榜: "排行榜",
        关注: "我的关注",
        探索: "探索作品",
        无收益区: "无收益区",
        收藏: "我的收藏",
        足迹: "浏览足迹",
      };
    },
    home() {
      return this.tab === "广场";
    },
    chips() {
      const f = this.filters;
      return [
        ["query", this.query],
        ["genre", this.genre],
        ["writer", this.writer?.user],
        ["ratings", f.ratings?.length === 1 && ratingNames[f.ratings[0]]],
        ["audiences", f.audiences?.length < 3 && f.audiences.map(key => audienceNames[key]).join("、")],
        ...f.tags.map((t) => ["tag", t]),
        ["exclude", f.exclude && "排除 " + f.exclude],
        ...(f.hideAuthors || []).map((a) => ["hideAuthor", "隐藏 " + a.user]),
        ...(f.hideTags || []).map((t) => ["hideTag", "隐藏 #" + t]),
        ["unseen", f.unseen && "不看已浏览"],
        ["min", f.min && "收藏 ≥ " + f.min],
        ...(remoteMixin.content?.labels(f) || []),
      ].filter(([, v]) => v);
    },
    activePreset() {
      return this.p.presets.findIndex((x) => x.key === this.presetKey);
    },
    presetKey() {
      return JSON.stringify([
        this.tab,
        this.feed,
        this.chips,
        this.filters.any,
      ]);
    },
    authors() {
      return this.followedIds
        .map((id) => this.cards.find((c) => c.uploader_user_id === id))
        .filter(Boolean);
    },
    savedUpdates() {
      return this.savedIds.filter(id => this.byId.get(id)?.has_update).length;
    },
    scope() {
      const ids = { 足迹: this.p.history, 收藏: this.savedIds }[this.tab];
      let rows = ids
        ? ids.map((id) => this.byId.get(id)).filter(Boolean)
        : this.mainCards;
      if (this.tab === "关注")
        rows = rows.filter((c) =>
          this.followedIds.includes(c.uploader_user_id),
        );
      const feed = this.tab === "探索" && this.feed;
      // 收藏搜索不改全站搜索栏，只匹配当前能看见的字段。
      if (this.tab === "收藏" && this.savedSearch.trim()) {
        const terms = this.savedSearch.trim().toLowerCase().split(/\s+/);
        rows = rows.filter(c => {
          const text = [c.name, c.user, ...(c.labels || [])].join(" ").toLowerCase();
          return terms.every(term => text.includes(term));
        });
      }
      const words = this.query.toLowerCase().split(/\s+/);
      return rows.filter(
        (c) =>
          (!feed || c.feedRanks?.[feed]) &&
          (!this.genre || c.g === this.genre) &&
          (!this.writer || c.uploader_user_id === this.writer.id) &&
          words.every((q) => c.hay.includes(q)),
      );
    },
    // 高级筛选按钮上的件数。收藏、足迹、关注在本机数；探索按服务端总数。
    count() {
      if (!this.draftReady) return null;
      return this.mine[this.tab] ? this.match(this.draft).length : this.catalogTab ? this.draftTotal : null;
    },
    sorts() {
      return this.sortChoices;
    },
    authorIndex() {
      const seen = new Map();
      for (const c of this.cards) {
        const k = c.uploader_user_id ?? c.user;
        if (!seen.has(k)) seen.set(k, { id: c.uploader_user_id ?? null, user: c.user, count: 0 });
        seen.get(k).count++;
      }
      return [...seen.values()].sort((a, b) => b.count - a.count);
    },
    // 作者名先在已装好的作品里找，服务端的作者搜索结果到了就用全站的。
    authorSuggestions() {
      const q = this.findAuthor.trim().toLowerCase();
      const hidden = new Set(this.draft.hideAuthors.map((a) => a.user));
      const pool = this.foundAuthors || this.authorIndex;
      return pool
        .filter((a) => !hidden.has(a.user) && a.user.toLowerCase().includes(q))
        .slice(0, 8);
    },
    hideTagSuggestions() {
      const q = this.findHideTag.trim().toLowerCase();
      return this.tagPool
        .filter((t) => !this.draft.hideTags.includes(t) && t.toLowerCase().includes(q))
        .slice(0, 10);
    },
    results() {
      // 探索页的作品由服务端分页给出，顺序就是服务端的顺序。
      if (this.remoteSpec) return this.remote.items;
      const rows = this.match(this.filters);
      if (keys[this.sort]) {
        const order = new Map(this.localOrder?.map((id, i) => [id, i]));
        rows.sort((a, b) =>
          (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size) ||
          b[keys[this.sort]] - a[keys[this.sort]]);
      }
      else if (this.sort === "最新上架" || this.sort === "最近更新") {
        const k =
          this.sort === "最新上架" ? "first_approved_at" : "latest_rank_at";
        rows.sort(
          (a, b) =>
            Date.parse(b[k] || b.created_at) - Date.parse(a[k] || a.created_at),
        );
      } else if (this.tab === "关注")
        rows.sort(
          (a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at),
        );
      else if (this.tab === "探索" && this.feed)
        rows.sort((a, b) => a.feedRanks[this.feed] - b.feedRanks[this.feed]);
      else if (this.tab === "探索" && !this.chips.length)
        rows.sort((a, b) => this.shuffleKey(a) - this.shuffleKey(b));
      else if (this.tab === "探索") rows.sort((a, b) => a.order - b.order);
      return rows;
    },
    matches() {
      const q = this.term.trim().toLowerCase();
      return q
        ? (this.tab === "无收益区" ? this.cards.filter((c) => c.review_status === "unreviewed") : this.mainCards)
            .filter((c) => c.hay.includes(q) && matchesPartitions(c, this.filters))
            .sort(
              (a, b) =>
                Number(b.name.toLowerCase().includes(q)) -
                Number(a.name.toLowerCase().includes(q)),
            )
            .slice(0, 4)
        : [];
    },
    pages() {
      if (this.remoteSpec) return this.remotePages;
      return Math.max(1, Math.ceil(this.results.length / this.batch));
    },
    workLayout() {
      return this.p.mode === "列表" ? "row" : this.p.mode === "瀑布" ? "water" : "poster";
    },
    shelfSort() {
      return this.remoteSpec?.sort || this.feed;
    },
    columns() {
      const n =
        this.workLayout !== "water"
          ? 1
          : this.width <= 700
            ? this.p.phone
            : this.p.cols;
      const cols = Array.from({ length: n }, () => []);
      const levels = cols.map(() => 0);
      const start = this.p.flow ? 0 : (this.page - 1) * this.batch;
      const end = (this.p.flow ? this.end : this.page) * this.batch;
      this.results
        .slice(start, this.brief ? Math.min(end, start + Math.max(8, n * (14 - 3 * this.brief))) : end)
        .forEach((c) => {
          const i = levels.indexOf(Math.min(...levels));
          cols[i].push(c);
          levels[i] +=
            (this.p.images ? Math.min(1.9, 1 / c.ratio) : 0) +
            (this.p.summary || !this.p.images ? (c.list_copy?.intro && !c._r18 ? 1.04 : 0.84) : 0.47);
        });
      return cols;
    },
    detailOpen() {
      return this.modal === "作品详情";
    },
    writerCards() {
      return this.writer
        ? this.cards.filter((c) => c.uploader_user_id === this.writer.id)
        : [];
    },
    index() {
      return this.sequence.indexOf(this.item?.id);
    },
    heroSlides() {
      return [
        { id: "typhon", art: "/events/typhon/key-v3.webp", icon: "Trophy", kicker: "第一届角色卡创作赛", title: "提丰杯", text: "心动纯爱　·　万象沙盒　·　脑洞大开", cta: "查看赛事", href: "/events/typhon.html" },
        { id: "guide", art: "/mascot/r3/welcome-bg.webp?v=1", icon: "Compass", kicker: "新手指南", title: "第一次来广场？", text: "挑一张角色卡，试试开场，再带回 RP-Hub。" },
        { id: "pure-love", art: "/events/pure-love/key-v3.webp", icon: "Trophy", kicker: "往届赛事", title: "纯爱杯", text: "33 部参赛作品 · 25 部已关联广场", cta: "查看成绩册", href: "/events/pure-love.html" },
      ];
    },
    shownEvents() {
      return this.evFilter === "all" ? this.events : this.events.filter((e) => e.status === this.evFilter);
    },
    // Whether long-term blocks from the studio are hiding works on this page.
    blocking() {
      return (window.SquareAPI?.rules?.params?.size || 0) > 0;
    },
    resumeCard() {
      const c = this.byId.get(this.resumeId);
      return c && matchesPartitions(c, this.partitions) ? c : null;
    },
  },
  methods: {
    showAllPartitions() {
      Object.assign(this.filters, partitionsOf());
      this.changePartitions(this.filters);
      this.reset();
    },
    restorePartitions() {
      const saved = savedPartitions();
      if (partitionQuery(saved) === this.partitionScope) return;
      this.changePartitions(saved, false);
      this.reset();
    },
    changePartitions(filters, persist = true) {
      const next = partitionsOf(filters);
      if (partitionQuery(next) === this.partitionScope) return;
      this.partitions = next;
      Object.assign(this.filters, partitionsOf(next));
      if (persist) {
        try {
          const name = SquareAPI.partitionKey();
          if (!name) throw Error();
          if (this.partitionScope) localStorage.setItem(name, JSON.stringify(next));
          else localStorage.removeItem(name);
        } catch { this.notify("分区仅本次生效，暂时无法保存"); }
      }
      // 保留收藏、足迹和已打开的详情，只丢弃旧筛选的排名与翻页位置。
      this.catalogController?.abort();
      this.loadingCatalog = this.catalogReady = false;
      this.retryingShelves = new Set();
      this.editions = { newest: 0, releases: 0, featured: 0 };
      for (const card of this.cards) if (card.feedRanks) delete card.feedRanks;
      this.reading.views.clear();
      this.genreCounts = this.audienceCounts = null;
      this.recHome = { items: [], busy: false, error: "" };
      this.loadCatalog();
    },
    async loadCatalog(onFirstShelf) {
      if (this.loadingCatalog) return false;
      const version = ++this.catalogVersion;
      const controller = this.catalogController = typeof AbortController === "undefined" ? null : new AbortController();
      this.loadingCatalog = true;
      this.error = "";
      this.failedShelves = [];
      this.pendingShelves = Object.keys(this.sectionNames || {});
      const show = () => {
        if (this.catalogReady) return;
        this.catalogReady = true;
        this.lab = SquareAPI.isolated();
        if (typeof onFirstShelf === "function") onFirstShelf(true);
        this.loadSiteFacts();
        this.loadRecHome();
      };
      try {
        const list = await SquareAPI.catalog((key, rows) => {
          if (version !== this.catalogVersion) return;
          this.pendingShelves = this.pendingShelves.filter(k => k !== key);
          if (!rows) {
            this.failedShelves.push(key);
            return;
          }
          this.mergeCatalog(rows);
          show();
        }, this.partitionScope, controller?.signal);
        if (version !== this.catalogVersion) return false;
        if (list.length) this.mergeCatalog(list);
        show();
      } catch {
        if (version !== this.catalogVersion) return false;
        this.catalogReady = false;
        this.error = "作品暂时加载失败";
        return false;
      } finally {
        if (version === this.catalogVersion) {
          this.lab = SquareAPI.isolated();
          this.pendingShelves = [];
          this.loadingCatalog = false;
        }
      }
      return true;
    },
    fmt(n) {
      return n >= 10000 ? (n / 10000).toFixed(1) + "万" : n || 0;
    },
    // Stable per seed, so the random view does not reshuffle while browsing.
    shuffleKey(c) {
      let h = this.seed ^ 2166136261;
      for (const ch of c.id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
      return h >>> 0;
    },
    pickFeed(k) {
      // 再点一次「随机推荐」就换一批（新的种子，先记下这一批看过的）。
      if (k === this.feed && !k && this.sort === "综合排序") {
        this.shuffleExplore();
        return;
      }
      this.feed = k;
      this.sort = "综合排序";
      this.reset();
      this.pageMotion("tab");
    },
    notify(s) {
      clearTimeout(this.timer);
      this.message = s;
      this.timer = setTimeout(() => {
        this.message = "";
      }, 2000);
    },
    match(f) {
      const terms = (f.exclude || "")
        .toLowerCase()
        .split(/[，,、\s]+/)
        .filter(Boolean);
      const authors = f.hideAuthors || [];
      const hiddenTags = f.hideTags || [];
      // In the history list itself, "unseen" would hide everything.
      const unseen = f.unseen && this.tab !== "足迹" ? new Set(this.p.history) : null;
      const fits = remoteMixin.content?.fits(f);
      return this.scope.filter(
        (c) =>
          matchesPartitions(c, f) &&
          (!fits || fits(c)) &&
          (c.favorite_count || 0) >= Number(f.min || 0) &&
          !terms.some((t) => c.hay.includes(t)) &&
          !authors.some((a) =>
            a.id != null ? a.id === c.uploader_user_id : a.user === c.user,
          ) &&
          !hiddenTags.some((t) => c.labels.includes(t)) &&
          !unseen?.has(c.id) &&
          (!f.tags.length ||
            f.tags[f.any ? "some" : "every"]((t) => c.labels.includes(t))),
      );
    },
    // 首页和「我的空间」可主动开始导览，也可直接选章节。
    startGuide(ch = "welcome") {
      if (this.panel?.open) this.panel.close();
      const guide = window.SquareOnboard;
      if (!guide) return;
      if (ch === "welcome") return guide.start(this, { force: true });
      setTimeout(() => guide.tour(this, ch), 320);
    },
    // Offer to resume once per session on the home page.
    offerResume() {
      try {
        if (sessionStorage.getItem("wanxiang-resume-offered")) return;
        sessionStorage.setItem("wanxiang-resume-offered", "1");
      } catch {}
      if (!this.resumeCard || window.SquareOnboard?.seen?.() === false) return;
      setTimeout(() => {
        this.resumeOffer = this.home && !this.panel?.open;
        setTimeout(() => (this.resumeOffer = false), 14000);
      }, 1200);
    },
    resetDraft() {
      this.findTag = this.findAuthor = this.findHideTag = "";
      this.draft = blank();
    },
    // 世界书条数两头各填各的，拼成「最少-最多」。点上面的档位等于把两头一起填好。
    bookEdge(i) {
      return (this.draft.books || "-").split("-")[i];
    },
    setBookEdge(i, raw) {
      const edges = (this.draft.books || "-").split("-");
      edges[i] = String(raw).replace(/\D/g, "").slice(0, 6);
      this.draft.books = edges.some(Boolean) ? edges.join("-") : "";
    },
    hideAuthor(a) {
      this.draft.hideAuthors.push({ id: a.id, user: a.user });
      this.findAuthor = "";
    },
    hideTag(t) {
      this.draft.hideTags.push(t);
      this.findHideTag = "";
    },
    follow(id) {
      return this.accountAction("follow", id);
    },
    savePreset() {
      if (this.activePreset >= 0) {
        this.p.presets.splice(this.activePreset, 1);
        this.notify("已移出常用筛选");
      } else {
        const title = [
          sectionNames[this.feed] || this.tab,
          ...this.chips.map((pair) => pair[1]),
        ].join(" · ");
        this.p.presets.unshift({
          key: this.presetKey,
          title,
          view: this.view(),
        });
        this.notify("已保存，可从搜索框打开");
      }
    },
    usePreset(preset) {
      const next = plainState(preset.view);
      delete next.partitionScope;
      if (next.tab === "广场") next.tab = "探索";
      next.feed =
        legacySections[next.feed] || (sectionNames[next.feed] ? next.feed : "");
      this.route(next.tab, next);
    },
    collapse() {
      if (this.width <= 820) this.drawer = false;
      else this.mini = !this.mini;
    },
    // 面板里点进另一个面板（我的空间 → 消息、推荐规则……）时记下来处，标题栏左边出现返回。
    open(name, { returning = false } = {}) {
      this.navigationVersion++;
      const from = this.panel?.open && !this.detailOpen ? this.modal : "";
      if (!returning) {
        if (from === "我的空间" && from !== name) this.spaceOrigin = this.spacePosition();
        if (from && from !== name && name !== "作品详情") this.panelTrail = [...this.panelTrail, from];
        else if (!from) this.panelTrail = [];
      }
      this.drawer = this.suggest = false;
      this.message = "";
      if (name === "高级筛选") {
        this.findTag = this.findAuthor = this.findHideTag = "";
        this.draft = copyFilters(this.filters);
      }
      this.target = this.page;
      this.dropGhost();
      this.modal = name;
      if (!this.panel.open) {
        window.SquareMotion?.hold?.(this.main);
        this.panel.showModal();
      }
      // 详情页自己管滚动。在这里归零会强制整页先排一次版，正好卡在动画开头。
      if (name !== "作品详情") this.panel.scrollTop = 0;
      if (name === "我的空间") {
        this.guideList = window.SquareOnboard?.chapters() || [];
        this.warmForms?.();
      }
      // 往里走从右边滑进，返回从左边滑进，和换页的方向一致。
      if (from && from !== name)
        nextTick(() => window.SquareMotion?.enter(this.panel.querySelector(".sheet"), returning ? "back" : "forward"));
    },
    panelBack() {
      const trail = this.panelTrail.slice();
      const previous = trail.pop();
      this.panelTrail = trail;
      if (previous === "我的空间") return this.openSpaceAt(this.spaceOrigin);
      if (previous === "消息" && this.openInbox) return this.openInbox({ returning: true });
      if (previous === "推荐规则" && this.openRules) return this.openRules({ returning: true });
      if (previous) this.open(previous, { returning: true });
    },
    apply() {
      if (!this.draftReady) return;
      const filters = {
        ...copyFilters(this.draft),
        min: Math.max(0, Number(this.draft.min) || 0),
      };
      this.changePartitions(filters);
      if (!this.catalogPage) {
        if (this.localDraft) this.route("探索", { filters });
        else {
          this.filters = filters;
          this.panel.close();
          this.reset();
        }
        return;
      }
      this.filters = filters;
      this.reset();
      this.panel.close();
    },
    toggle(a, t) {
      a.includes(t) ? a.splice(a.indexOf(t), 1) : a.unshift(t);
    },
    save(c) {
      return this.accountAction("save", c.id);
    },
    detail(c, source = "") {
      this.readGroup(
        c,
        source === "搜索" ? this.searchHits : this.results,
        source || this.feed,
      );
    },
    // History gets one entry per open detail. Stepping to a neighbour replaces it.
    pageState() {
      return plainState({
        square: true,
        canBack: this.canBack,
        navIndex: this.navIndex,
        view: this.view(),
        anchor: this.reading.views.get(this.tab),
      });
    },
    rememberDetail() {
      if (!history.state?.detail || !this.$refs.reader) return;
      const state = history.state;
      state.detail.mark = this.$refs.reader.bookmark();
      history.replaceState(state, "");
    },
    backToCard() {
      history.back();
    },
    openRelated(card, rows, title) {
      this.rememberDetail();
      this.sequence = rows.map((c) => c.id);
      this.origin = title;
      this.read(card, true);
    },
    openSharedCard(fromResults = false) {
      if (!location.hash.startsWith("#card/")) return;
      const c = this.byId.get(location.hash.slice(6));
      history.replaceState(this.pageState(), "", viewAddress(this.view()));
      if (!c) {
        this.notify("本地样本没有收录这部作品");
        return;
      }
      // 成绩册点作品本身就增加了一条历史记录。复用它，关闭时直接回到赛果和原筛选。
      if (fromResults) {
        this.sequence = [c.id];
        this.origin = "纯爱杯成绩册";
        return this.read(c, false, true);
      }
      const key = ["newest", "releases", "featured"].find(
        (k) => c.feedRanks?.[k],
      );
      this.readGroup(c, key ? this.ordered[key] : [c], key || "作品详情");
    },
    // 面板一关，里面的内容马上就清空，还在淡出的面板会先塌成一小条，看着像闪了一下。
    // 留一份不能点的样子陪它淡出；重新打开时立刻撤掉。
    leaveGhost() {
      const panel = this.panel;
      const sheet = !this.detailOpen && panel.querySelector?.(":scope > :not(.wx-ghost)");
      if (!sheet?.cloneNode || window.SquareMotion?.calm?.matches) return;
      this.dropGhost();
      const ghost = document.createElement("div");
      ghost.className = "wx-ghost";
      ghost.inert = true;
      ghost.setAttribute("aria-hidden", "true");
      for (const child of panel.children) ghost.append(child.cloneNode(true));
      for (const el of ghost.querySelectorAll("iframe,video,audio")) el.remove();
      for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
      panel.append(ghost);
      panel.dataset.leaving = "";
      this.ghostTimer = setTimeout(() => this.dropGhost(), 320);
    },
    dropGhost() {
      if (this.ghostTimer) clearTimeout(this.ghostTimer);
      this.ghostTimer = 0;
      this.panel?.querySelector?.(".wx-ghost")?.remove();
      if (this.panel?.dataset) delete this.panel.dataset.leaving;
    },
    closePanel() {
      if (this.panel.open) return;
      window.SquareMotion?.thaw?.();
      this.leaveGhost();
      this.panelTrail = [];
      const dismiss = this.detailOpen && history.state?.detail;
      this.modal = "";
      if (dismiss) history.go(-1 - (dismiss.depth || 0));
    },
    async restoreDetail(detail) {
      if (!detail?.id || history.state?.detail?.id !== detail.id) return;
      if (!this.byId.has(detail.id)) {
        const version = this.navigationVersion;
        await this.ensureCards([detail.id]);
        if (version !== this.navigationVersion || history.state?.detail?.id !== detail.id) return;
      }
      const card = this.byId.get(detail.id);
      if (!card) {
        history.replaceState(this.pageState(), "", viewAddress(this.view()));
        this.notify("这部作品暂不可用");
        return;
      }
      // 深页刷新时列表仍在加载，暂未到达的相邻卡不能从翻页序列中永久移除。
      this.sequence = detail.sequence;
      this.origin = detail.origin;
      this.depth = detail.depth || 0;
      this.readerMark = detail.mark || null;
      this.item = card;
      this.open("作品详情");
    },
    read(c, related = false, replaceEntry = false) {
      if (!c) return;
      if (this.needsR18(c)) return this.askR18(c, () => this.read(c, related, replaceEntry));
      // 推荐规则里的「兴趣推荐」要知道点开过哪些推荐卡，和原广场共用这份记录。
      if (typeof discoveryHistory !== "undefined") discoveryHistory.open(c);
      const stepping = this.detailOpen && this.panel.open;
      const apply = () => {
        if (!stepping) {
          this.rememberView();
          history.replaceState(this.pageState(), "");
        }
        this.readerMark = null;
        this.depth = related ? this.depth + 1 : stepping ? this.depth : 0;
        const detail = plainState({
          depth: this.depth,
          id: c.id,
          origin: this.origin,
          sequence: this.sequence,
        });
        const state = { ...history.state, detail };
        const href = viewAddress(this.view(), c.id);
        if (replaceEntry || (stepping && !related)) history.replaceState(state, "", href);
        else history.pushState(state, "", href);
        this.item = c;
        if (this.tab !== "足迹" || !this.p.history.includes(c.id))
          this.p.history = [
            c.id,
            ...this.p.history.filter((id) => id !== c.id),
          ].slice(0, 100);
        this.open("作品详情");
        return nextTick();
      };
      // The cover grows out of the card that was pressed; neighbours slide.
      const motion = window.SquareMotion;
      if (!motion) return apply();
      if (!stepping)
        return motion.morph(apply, {
          from: motion.cover(c.id),
          to: ".rd-art",
          kind: "open",
        });
      const before = this.sequence.indexOf(this.item?.id);
      const after = this.sequence.indexOf(c.id);
      return motion.morph(apply, {
        kind: related || after >= before ? "next" : "prev",
      });
    },
    afterModeration(action, id) {
      this.remoteCache?.clear();
      if (action === "feature") return this.retryShelf("featured");
      if (action !== "hold" && action !== "delete") return;
      if (this.item?.id === id && this.detailOpen) this.panel.close();
      this.cards = this.cards.filter(c => c.id !== id);
      this.suggestWorks = this.suggestWorks.filter(c => c.id !== id);
      this.missingIds?.delete(id);
      this.sequence = this.sequence.filter(key => key !== id);
      for (const feed of [this.remote, this.recHome])
        feed.items = feed.items.filter(c => c.id !== id);
      this.loadSiteFacts();
    },
    // Closing returns the cover to its card when that card is on screen.
    closeReader() {
      if (!this.panel?.open) return;
      const motion = window.SquareMotion;
      if (!this.detailOpen || !motion) return this.panel.close();
      const id = this.item?.id;
      motion.morph(
        () => {
          if (this.panel.open) this.panel.close();
          return nextTick();
        },
        { from: ".rd-art", to: () => motion.cover(id), kind: "close" },
      );
    },
    dismiss() {
      if (this.detailOpen) this.closeReader();
      else this.panel.close();
    },
    step(dir) {
      for (let i = this.index + dir; i >= 0 && i < this.sequence.length; i += dir) {
        const card = this.byId.get(this.sequence[i]);
        if (card) return this.read(card);
      }
    },
    clear(keepPartitions = false) {
      const sort = this.sort;
      const temporary = partitionQuery(this.filters) !== this.partitionScope;
      if (!keepPartitions && !temporary && this.partitionScope) this.changePartitions(blank());
      // 作者主页属于探索。退出作者筛选时也要更新地址，否则刷新或登录后会回到作者页。
      if (this.writer && this.tab === "探索") return this.route("探索", { sort });
      Object.assign(this, defaultView(), { term: "", sort });
      Object.assign(this.filters, partitionsOf(this.partitions));
      this.reset();
    },
    remove(k, v) {
      if (k === "tag") this.toggle(this.filters.tags, v);
      else if (k === "hideAuthor")
        this.filters.hideAuthors = this.filters.hideAuthors.filter(
          (a) => "隐藏 " + a.user !== v,
        );
      else if (k === "hideTag")
        this.filters.hideTags = this.filters.hideTags.filter(
          (t) => "隐藏 #" + t !== v,
        );
      else if (k === "query") this.query = this.term = "";
      else if (k === "genre") this.genre = "";
      else if (k === "writer") this.writer = null;
      else if (k === "ratings" || k === "audiences") {
        if (this.filters[k].join() === this.partitions[k].join()) {
          this.filters[k] = blank()[k];
          this.changePartitions({ ...this.partitions, [k]: this.filters[k] });
        } else this.filters[k] = [...this.partitions[k]];
      } else this.filters[k] = blank()[k];
      this.reset();
    },
    rememberLinkedView(event) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.("a[href]");
      if (!link || link.target === "_blank" || link.hasAttribute("download") || link.origin !== location.origin) return;
      this.rememberView();
      history.replaceState(this.pageState(), "");
    },
    resetSavedSearch() {
      this.reset();
      // 搜索只存在当前浏览记录里，清空后刷新不能再恢复上次进详情时的旧关键词。
      history.replaceState(this.pageState(), "");
    },
    clearSavedSearch() {
      this.savedSearch = "";
      this.resetSavedSearch();
    },
    view() {
      return {
        tab: this.tab,
        ...(this.tab === "收藏" ? { savedSearch: this.savedSearch } : {}),
        ...(this.tab === "赛事" ? { evSlide: this.evSlide, evFilter: this.evFilter, evView: this.evView } : {}),
        ...(this.tab === "书单" ? { list: this.list } : {}),
        ...(this.home
          ? {
              editions: { ...this.editions },
              mobileChart: this.mobileChart,
              slide: this.slide,
            }
          : {}),
        ranking: this.ranking,
        feed: this.feed,
        genre: this.genre,
        writer: this.writer,
        zone: this.tab === "无收益区" ? "unreviewed" : this.zone,
        query: this.query,
        sort: this.sort,
        filters: copyFilters(this.filters),
        partitionScope: this.partitionScope,
      };
    },
    route(name, changes = null, back = false) {
      if (!back) this.navigationVersion++;
      this.suggest = this.drawer = false;
      const fromDetail = this.detailOpen && this.panel.open;
      if (fromDetail && !back) this.rememberDetail();
      // 路由已经决定目标。异步 close 事件不能再把离开旧详情当作手动关闭，额外后退一次。
      if (this.detailOpen) this.modal = "";
      if (this.panel.open) this.panel.close();
      this.rememberView();
      const previous = this.view();
      this.savedViews[this.tab] = previous;
      if (!back) {
        if (!fromDetail && !history.state?.spaceForm) history.replaceState(this.pageState(), "");
        this.canBack = true;
      }
      const target = changes || this.savedViews[name];
      const { anchor, partitionScope, ...state } = target || {};
      const stale = partitionScope != null && partitionScope !== this.partitionScope;
      Object.assign(this, defaultView(), { tab: name }, state);
      this.filters = scopedFilters(target, this.partitions);
      if (stale && name === "广场") this.editions = { newest: 0, releases: 0, featured: 0 };
      if (!this.sorts.includes(this.sort)) this.sort = "综合排序";
      this.term = this.query;
      if (!back) {
        const state = plainState({
          square: true,
          canBack: true,
          navIndex: this.navIndex + 1,
          view: this.view(),
          anchor: changes ? anchor : this.reading.views.get(name),
        });
        history.pushState(state, "", viewAddress(state.view));
        this.navIndex = state.navIndex;
      }

      if (back) this.reading.views.set(name, stale ? null : anchor);
      const fromTop = stale || (changes && !back);
      this.frontFirst(fromTop ? null : this.reading.views.get(name));
      if (fromTop) this.reset();
      else this.restoreView();
      // 历史导航由 popstate 判断方向，侧栏、底栏由 go() 刷屏。
      if (back) return;
      if (this.swapping) this.swapping = false;
      else this.pageMotion(changes ? "forward" : "tab");
    },
    // 手机换页：从顶上看起的页面先只建首屏的内容，点下去马上就动；转场放完再分三小步补齐，每步都不卡手。
    // 要回到半路位置的页面一次建好，不然找不回原来的地方。
    frontFirst(mark) {
      const motion = window.SquareMotion;
      const turn = (this.briefTurn = (this.briefTurn || 0) + 1);
      const able = motion?.idle && !motion.calm.matches && this.width <= 820;
      this.brief = able && !(mark?.y > 1) && !(mark?.page > 1) && !document.querySelector(".ob") ? 3 : 0;
      if (!this.brief) return;
      const fill = () => {
        if (turn !== this.briefTurn) return;
        this.brief--;
        if (this.brief) setTimeout(fill, 40);
      };
      motion.idle(1500).then(fill);
    },
    // 书单里换一层。发布、删除之后要顶替当前这一条历史，返回时不会再退回空的编辑页。
    openList(at = "", replace = false) {
      if (!replace) return this.route("书单", { list: at });
      this.navigationVersion++;
      this.list = at;
      history.replaceState(this.pageState(), "", viewAddress(this.view()));
      this.reset();
      this.pageMotion(at ? "forward" : "back");
    },
    // 从消息点进来的书单已经翻到评论了，地址收回成普通的书单地址：返回、刷新、分享都不会再翻一次。
    settleList(id) {
      this.list = id;
      history.replaceState(this.pageState(), "", viewAddress(this.view()));
    },
    pageMotion(dir) {
      nextTick(() => window.SquareMotion?.enter(this.main?.querySelector(".wrap"), dir));
    },
    // 返回上一级：有浏览记录就退一步；直接打开的子页面没有记录，就回到广场。两种都按「后退」的方向刷屏。
    back() {
      if (this.canBack) return history.back();
      const motion = window.SquareMotion;
      if (!motion?.swap || document.querySelector(".ob")) return this.route("广场");
      this.swapping = true;
      motion.swap(
        () => {
          this.route("广场");
          return nextTick();
        },
        { dir: "rtl", main: this.main },
      );
    },
    go(name) {
      if (name === "榜单") name = "排行榜";
      if (name === "我的") return this.open("我的空间");
      this.drawer = this.suggest = false;
      // 从菜单进书单总是回到列表，不停在上次看的那一个。
      if (name === "书单") {
        if (this.tab === name && this.list) return this.openList("");
        delete this.savedViews[name];
        this.reading.views.delete(name);
      }
      if (name === this.tab) {
        this.navigationVersion++;
        if (this.catalogPage) this.clear(true);
        else this.reset();
        return;
      }
      // 大页面之间切换：新页面从左往右刷过旧页面（导览自己换页时不刷，免得晃眼）。
      const motion = window.SquareMotion;
      if (!motion?.swap || document.querySelector(".ob")) return this.route(name);
      this.swapping = true;
      motion.swap(
        () => {
          this.route(name);
          return nextTick();
        },
        // 新页面的作品还在路上时稍等一下再刷开，刷出来的就是有内容的页面。
        { dir: "ltr", main: this.main, ready: () => this.remoteBusy },
      );
    },
    search() {
      const q = this.term.trim();
      if (q)
        this.p.recent = [q, ...this.p.recent.filter((s) => s !== q)].slice(
          0,
          6,
        );
      this.$refs.search.blur();
      this.route(this.nearTab(), { query: q, filters: this.view().filters });
    },
    // 在无收益区里搜索、点标签，结果仍然只看这个区。
    nearTab() {
      return this.tab === "无收益区" ? this.tab : "探索";
    },
    channel(g) {
      this.route("探索", { genre: g });
    },
    audienceChannel(key) {
      this.route("探索", { filters: { audiences: [key] } });
    },
    author(c) {
      this.route("探索", { writer: { id: c.uploader_user_id, user: c.user }, zone: c.review_status === "unreviewed" ? "unreviewed" : "" });
    },
    pick(t) {
      this.route(this.nearTab(), { filters: { tags: [t] } });
    },
    swipe(e) {
      if (!this.touch) return;
      const x = e.changedTouches[0].clientX - this.touch.clientX,
        y = e.changedTouches[0].clientY - this.touch.clientY;
      this.touch = null;
      if (Math.abs(x) < 56 || Math.abs(y) > Math.abs(x) * 0.55) return;
      this.turnHero(x < 0 ? 1 : -1);
    },
    // 赛事头图也能左右划。
    swipeEvents(e) {
      if (!this.touch) return;
      const x = e.changedTouches[0].clientX - this.touch.clientX,
        y = e.changedTouches[0].clientY - this.touch.clientY;
      this.touch = null;
      if (Math.abs(x) < 56 || Math.abs(y) > Math.abs(x) * 0.55) return;
      const n = this.events.length;
      this.evSlide = (this.evSlide + (x < 0 ? 1 : -1) + n) % n;
    },
    // 筛选、换排列时，留下的赛事依次浮现，看得出内容换过。
    settleEvents() {
      nextTick(() => window.SquareMotion?.cascade(this.main?.querySelectorAll(".ev-item") || []));
    },
    turnHero(dir) {
      const n = this.heroSlides.length;
      this.slide = (((this.slide + dir) % n) + n) % n;
    },
    cancelOverlay(e) {
      const reader = this.$refs.reader;
      if (reader?.transferMode) {
        e.preventDefault();
        if (!reader.sending) reader.transferMode = "";
      } else if (reader?.zoom) {
        e.preventDefault();
        reader.unzoom();
      }
    },
    shortcut(e) {
      if (this.spaceForm) return;
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        this.$refs.reader?.zoom ||
        this.$refs.reader?.transferMode ||
        this.$refs.reader?.action ||
        e.defaultPrevented ||
        document.querySelector(".wx-frame-wide[open]")
      )
        return;
      if (e.key === "Escape") {
        // Close the reader here instead of relying on the dialog's own close
        // request, which a nested dialog can leave unanswered.
        if (this.drawer || this.suggest) this.drawer = this.suggest = false;
        else if (this.detailOpen && this.panel?.open) {
          e.preventDefault();
          this.closeReader();
        }
        return;
      }
      if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
      if (
        this.modal === "作品详情" &&
        ["ArrowLeft", "ArrowRight"].includes(e.key)
      ) {
        e.preventDefault();
        this.step(e.key === "ArrowLeft" ? -1 : 1);
      }
      if (e.key === "/" && !this.panel.open) {
        e.preventDefault();
        this.$refs.search.focus();
        this.suggest = true;
      }
    },
  },
  async mounted() {
    this.main = this.$refs.main;
    SquareAPI.api("/api/track/visit", { path: location.pathname }).catch(() => {});
    SquareAPI.api("/api/showcase?activity_only=1").then(({ activity }) => {
      const url = activity?.title && window.ForumLinks.destination(activity.url);
      if (url) this.activity = { ...activity, url: url.href, external: url.origin !== location.origin };
    }).catch(() => {});
    history.scrollRestoration = "manual";
    // 刷新只恢复原来的列表或详情，表单草稿不写入历史。
    if (history.state?.spaceForm) {
      const { spaceForm, spaceMenu, spaceTags, ...base } = history.state;
      history.replaceState(base, "");
    }
    const prior = history.state;
    const initialVersion = this.navigationVersion;
    const link = linkedView(this.partitions);
    const restoring = prior?.square && prior.view && (
      prior.view.tab === link.tab ||
      (prior.detail?.id && location.hash === "#card/" + prior.detail.id) ||
      (prior.view.writer?.id && location.hash === "#author/" + prior.view.writer.id)
    );
    Object.assign(this, link);
    this.filters = scopedFilters(link, this.partitions);
    this.term = this.query;
    const viaTags = fromStudioTags();
    if (restoring) {
      const { partitionScope, ...view } = prior.view;
      Object.assign(this, view);
      this.filters = scopedFilters(prior.view, this.partitions);
      if (!this.sorts.includes(this.sort)) this.sort = "综合排序";
      this.term = this.query;
      this.canBack = prior.canBack;
      if (Number.isSafeInteger(prior.navIndex)) this.navIndex = prior.navIndex;
    } else if (viaTags) {
      this.canBack = true;
      history.replaceState(this.pageState(), "");
    }
    window.addEventListener("popstate", (e) => {
      const state = e.state;
      if (this.spaceForm) {
        const samePage = this.spaceForm.base === state?.spaceBase;
        if (!this.dismissSpaceForm() || samePage) return;
      }
      const reopen = () => {
        if (!state?.spaceForm) return;
        if (this.user && ["login", "register", "forgot"].includes(state.spaceForm)) {
          const { spaceForm, spaceMenu, spaceTags, ...base } = state;
          history.replaceState(base, "");
          return;
        }
        this.openSpaceForm(state.spaceForm, true);
      };
      // 只有从相同底页前进到弹窗时可以跳过路由。标签结果返回、跨多级前进都要先恢复底页。
      if (state?.spaceForm && state.navIndex === this.navIndex && state.view?.tab === this.tab &&
          (state.detail?.id ?? null) === (this.detailOpen ? this.item?.id : null)) return reopen();
      const version = ++this.navigationVersion;
      const previousTab = this.tab;
      const view = state?.view || linkedView(this.partitions);
      const tab = view.tab;
      this.canBack = !!state?.canBack;
      const go = () =>
        this.route(
          tab,
          {
            ...view,
            // 标签、作者、搜索都属于探索。无书签的新页面不能复用上一条探索记录。
            anchor: state?.anchor,
          },
          true,
        );
      // 详情沿用底页序号。换了大页面才刷屏：前进从左往右、后退从右往左，和点侧栏一样是新旧两层一起动；
      // 同页内的开关、相关推荐和导览换页不刷。
      const motion = window.SquareMotion;
      let dir = "";
      if (Number.isSafeInteger(state?.navIndex)) {
        dir = state.navIndex > this.navIndex ? "ltr" : "rtl";
        this.navIndex = state.navIndex;
      }
      const sweep = dir && tab !== previousTab && !document.querySelector(".ob") && motion?.swap;
      const after = () => {
        if (version !== this.navigationVersion) return;
        if (state?.detail) this.restoreDetail(state.detail);
        else if (!state?.square) this.routeFromLink();
        reopen();
      };
      if (!sweep) {
        const list = this.list;
        go();
        if (this.list !== list && tab === previousTab && !document.querySelector(".ob")) this.pageMotion(dir === "rtl" ? "back" : "forward");
        return after();
      }
      motion
        .swap(
          () => {
            if (version !== this.navigationVersion) return;
            go();
            return nextTick();
          },
          { dir, main: this.main, ready: () => this.remoteBusy },
        )
        .then(after);
    });

    this.panel = this.$refs.panel;
    window.addEventListener("resize", () => {
      this.width = innerWidth;
      if (this.width > 820) this.drawer = false;
    });
    window.addEventListener("keydown", this.shortcut);
    // 普通探索和标签结果有独立的分页请求。冷返回时列表一到就定位，
    // 不必再等首页六栏和账号同步。作者、相关作者与个人列表仍需额外资料。
    const earlyList = restoring && prior.anchor && this.tab === "探索" && !this.writer && !this.query;
    const restoreList = () => {
      this.reading.views.set(this.tab, prior.anchor);
      this.restoreView();
    };
    if (earlyList) restoreList();
    try {
      // 作品目录和账号分开：目录取不到时照样登录、显示消息和次数。
      // 读取账号与榜单并行，封面不必等到收藏、关注全部翻页完毕才开始加载。
      // 首页首栏一到就能启用消息和导览。恢复旧列表的定位仍等完整布局。
      let visible;
      const firstShelf = new Promise(resolve => { visible = resolve; });
      const catalog = this.loadCatalog(visible);
      const account = this.syncAccount().catch(() => {});
      const waitForLayout = restoring && (prior.detail || prior.anchor?.y || prior.anchor?.id);
      const catalogOk = waitForLayout ? await catalog : await Promise.race([firstShelf, catalog]);
      await account;
      if (catalogOk && this.home && this.resumeId) await this.ensureCards([this.resumeId]).catch(() => {});
    } finally {
      this.ready = true;
      // 首次加载期间可能已经切到别处，此时不再恢复先前的阅读位置或弹窗。
      const untouched = initialVersion === this.navigationVersion;
      if (untouched && restoring) {
        if (prior.anchor && !earlyList) restoreList();
        if (prior.detail) this.restoreDetail(prior.detail);
        else this.restoreSpace();
      } else if (untouched) await this.routeFromLink();
      this.showSpaceSubmission();
      // 首次来广场只在首页问一次是否导览，老用户可以接着上次的进度浏览。
      window.SquareOnboard?.maybeStart(this);
      // 新公告和消息：导览开着时公告先不弹，等下一轮检查。
      this.startNotices();
      this.offerResume();
      // Banners turn by themselves, except while someone is looking at one,
      // and not at all for people who asked for less motion.
      // The clock restarts whenever a slide changes or the pointer leaves, so the
      // progress bar under the current dot always matches the wait.
      const still = matchMedia("(prefers-reduced-motion: reduce)");
      this.heroClock = Date.now();
      setInterval(() => {
        if (still.matches || this.heroHold || document.hidden || this.panel?.open || document.querySelector(".ob")) return;
        if (Date.now() - this.heroClock < 6500) return;
        if (this.home && this.p.banner) this.turnHero(1);
        else if (this.tab === "赛事") this.evSlide = (this.evSlide + 1) % this.events.length;
        this.heroClock = Date.now();
      }, 400);
    }
  },
});
app.config.globalProperties.$cover = squareCoverBinding;
app.directive("cover", squareCoverDirective(SquareAPI));
app.component("square-draw", SquareDraw);
if (typeof SquareLists !== "undefined") app.component("square-lists", SquareLists);
// 推荐卡进入屏幕时记一次曝光，推荐规则的轮换靠它，和原广场相同。
if (typeof discoveryHistory !== "undefined")
  app.directive("rec", discoveryHistory.directive);
else app.directive("rec", {});
app.component("square-reader", SquareReader);
app.component("square-discussion", SquareDiscussion);
app.component("square-frame", window.SquareFrame);
// 访客提示不接管焦点。鼠标或键盘操作时保留，离开后再计时。
app.component("square-login-hint", {
  props: ["anchor"],
  emits: ["dismiss", "login"],
  methods: {
    pause() { clearTimeout(this.timer); },
    schedule() {
      this.pause();
      this.timer = setTimeout(() => {
        if (!this.$el.matches(":focus-within, :hover")) this.$emit("dismiss");
      }, 12000);
    },
    align() {
      const rect = this.anchor?.getBoundingClientRect();
      if (rect?.height) this.$el.style.setProperty("--guest-y", (rect.top + rect.height / 2) + "px");
    },
  },
  mounted() {
    this.align();
    this.schedule();
    if (this.anchor && typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(this.align);
      this.observer.observe(this.anchor);
    }
    window.addEventListener("resize", this.align);
  },
  beforeUnmount() {
    this.pause();
    this.observer?.disconnect();
    window.removeEventListener("resize", this.align);
  },
  template: `<div class="wx-login-hint" role="group" aria-label="游客登录提示"
    @mouseenter="pause" @mouseleave="schedule" @focusin="pause" @focusout="schedule"
    @keydown.esc.stop="$emit('dismiss')">
    <button type="button" class="wx-login-action" @click="$emit('login')">
      <span>当前为游客模式</span>
      <strong>登录查看更多作品<ico n="ArrowRight"/></strong>
    </button>
    <button type="button" aria-label="关闭登录提示" @click="$emit('dismiss')"><ico n="X"/></button>
  </div>`,
});

// 各栏共用一套标签和卡面文案。备注与简介共用进卡入口，沿用所在栏的顺序与返回位置。
app.component("square-tags", {
  props: ["card"],
  emits: ["channel", "tag"],
  template: `<div v-if="!card._r18 && (card.labels.length || card.hints?.length)" class="labels">
    <span v-for="hint in card.hints?.slice(0,3)" :key="hint" title="从作品文案提取的关键词">{{hint}}</span>
    <button v-for="tag in card.labels.slice(0,3)" :key="tag" type="button"
      @click.stop="$emit(tag===card.g?'channel':'tag',tag)">{{tag}}</button>
  </div>`,
});
app.component("square-note", {
  props: ["card", "release", "change"],
  emits: ["detail"],
  computed: {
    caption() {
      const c = this.card;
      if (c._r18) return { intro: c.text };
      const copy = c.list_copy;
      const change = this.release && (this.change === undefined ? c.releaseUpdate : this.change);
      const note = change?.text || (copy?.has_note ? copy.excerpt : "");
      const intro = copy?.has_note ? copy.intro : c.text;
      return { note, version: change && (change.version || "更新"), intro: intro === note ? "" : intro };
    },
  },
  template: `<button v-if="caption.note || caption.intro" type="button" class="wx-caption"
      @click.stop="$emit('detail',card)" :aria-label="'打开《'+card.name+'》作品详情'">
    <span v-if="caption.note" class="from-author">
      <strong v-if="caption.version">{{caption.version}}</strong><ico v-else n="PenLine"/>{{caption.note}}
    </span>
    <span v-if="caption.intro" class="wx-intro">{{caption.intro}}</span>
  </button>`,
});
app.component("square-stats", {
  props: ["card"],
  computed: {
    entries() {
      return cardStats(this.card).filter(([, , n]) => Number.isFinite(n));
    },
  },
  methods: { format(n) { return formatCardMetric(n); } },
  template: `
    <span v-if="entries.length" class="wx-card-stats">
      <span v-for="[icon,label,n] in entries" :key="icon" :class="{'wx-heat':icon==='Flame','wx-favorite':icon==='Bookmark'}" :title="label+' '+n" :aria-label="label+' '+n">
        <ico :n="icon"/>{{format(n)}}
      </span>
    </span>`,
});

// 同一张卡可以同时出现在多个栏位。布局、更新说明和推荐理由由入口决定，不写回作品。
app.component("square-avatar", {
  props: { uid: [Number, String], at: String, name: String, eager: Boolean },
  data: () => ({ failed: "" }),
  computed: {
    src() {
      const id = Number(this.uid);
      return this.at && Number.isSafeInteger(id) && id > 0
        ? "/api/users/" + id + "/avatar?v=" + encodeURIComponent(this.at)
        : "";
    },
  },
  template: `<i class="wx-avatar" aria-hidden="true">
    <img v-if="src && failed!==src" :key="src" :src="src" alt="" decoding="async"
      :loading="eager?'eager':'lazy'" :fetchpriority="eager?'auto':'low'" @error="failed=$event.target.getAttribute('src')">
    <template v-else>{{Array.from(name||'我')[0]}}</template>
  </i>`,
});

app.component("square-counts", {
  props: ["card"],
  methods: { format: formatCardMetric },
  template: `<span v-if="!card._r18 && (card.worldbook_entry_count || card.ui_template_variable_count)" class="wx-scale" aria-hidden="true">
    <b v-if="card.worldbook_entry_count">{{format(card.worldbook_entry_count)}}<small>世界书</small></b>
    <b v-if="card.ui_template_variable_count">{{format(card.ui_template_variable_count)}}<small>变量</small></b>
  </span>`,
});
app.component("square-work", {
  props: {
    card: { type: Object, required: true },
    layout: { type: String, default: "poster" },
    images: Boolean,
    summary: Boolean,
    eager: Boolean,
    thumb: { type: Number, default: 480 },
    date: String,
    reason: [String, Array],
    release: Boolean,
    change: Object,
    saved: { type: Boolean, default: null },
  },
  emits: ["detail", "save", "channel", "tag", "author"],
  computed: {
    reasonText() {
      if (this.card._r18) return "";
      if (!Array.isArray(this.reason)) return this.reason;
      const visible = this.summary || !this.images ? cardTopics(this.card).slice(0, 3) : [];
      return this.reason.filter(t => !visible.includes(t)).join(" · ");
    },
  },
  template: `<article class="wx-work" :data-id="card.id" :class="['wx-work--'+layout,{'no-art':!images}]">
    <slot v-if="images && $slots.art" name="art"/>
    <button v-else-if="images" class="wx-art" type="button" @click="$emit('detail',card)" :aria-label="card.name"
      :aria-description="card.featured&&!card._r18?'精选':null">
      <img v-cover="$cover(card,thumb)" alt="" decoding="async" :loading="eager?'eager':'lazy'"
        :fetchpriority="eager?'high':'auto'" :style="{aspectRatio:layout==='water'?card.ratio:null}">
      <span v-if="card.featured&&!card._r18" class="wx-featured on-cover">精选</span>
      <square-counts :card="card"/>
    </button>
    <div class="wx-work-copy">
      <div class="wx-work-heading">
        <button type="button" class="wx-work-name" @click="$emit('detail',card)" :title="card.name">
          <span v-if="!images&&card.featured&&!card._r18" class="wx-featured">精选</span><small v-if="card.has_update" class="wx-fresh">有更新</small>{{card.name}}
        </button>
        <button v-if="saved!==null" type="button" class="wx-work-save" :class="{saved}" :aria-pressed="saved"
          :aria-label="saved?'取消收藏':'收藏'" :title="saved?'取消收藏':'加入收藏'" @click="$emit('save',card)">
          <ico n="Bookmark"/>
        </button>
      </div>
      <div class="wx-work-by">
        <button type="button" :title="card.user" @click="$emit('author',card)">
          <square-avatar :uid="card.uploader_user_id" :at="card.uploader_avatar_at" :name="card.user" :style="{background:card.color}"/>
          <span>{{card.user}}</span>
        </button>
        <time v-if="date||card.date" :datetime="release?card.latest_rank_at:undefined">{{date||card.date}}{{release?' 更新':''}}</time>
      </div>
      <small v-if="reasonText" class="wx-work-reason">{{reasonText}}</small>
      <square-tags v-if="summary||!images" :card="card" @channel="$emit('channel',$event)" @tag="$emit('tag',$event)"/>
      <square-note v-if="summary||!images" :card="card" :release="release" :change="change" @detail="$emit('detail',card)"/>
      <square-stats :card="card"/>
    </div>
    <slot v-if="$slots.actions" name="actions"/>
  </article>`,
});
app.component("ico", {
  props: ["n"],
  render() {
    return h(
      "svg",
      {
        viewBox: "0 0 24 24",
        width: 20,
        height: 20,
        fill: "none",
        stroke: "currentColor",
        "stroke-width": 1.8,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": true,
      },
      (lucide.icons[this.n] || lucide.icons.Circle)[2].map(([tag, attrs]) =>
        h(tag, attrs),
      ),
    );
  },
});
app.mount("#root");
