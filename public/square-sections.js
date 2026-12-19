// Each feed keeps its own server order, including when a title appears on several shelves.
const sectionNames = {
  newest: "最新上架",
  releases: "最近更新",
  daily: "今日热门",
  weekly: "本周热门",
  monthly: "本月热门",
  featured: "精选",
};
// 首页只展示三个周期榜。总榜、收藏榜在进入对应榜单时才请求。
const homeCharts = ["daily", "weekly", "monthly"];
const charts = [...homeCharts, "hot", "favorites"];
const chartNames = { daily: "今日", weekly: "本周", monthly: "本月", hot: "总榜", favorites: "收藏最多" };
const legacySections = {
  新作: "newest",
  更新: "releases",
  精选: "featured",
  热门: "weekly",
  hot: "weekly",
};
const sectionDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
});
const sectionsMixin = {
  data: () => ({
    sectionNames,
    homeCharts,
    charts,
    chartNames,
    shortcuts: {
      newest: "CalendarPlus",
      releases: "Clock3",
      featured: "Gem",
      tags: "Tags",
      daily: "Sun",
      weekly: "Flame",
      monthly: "CalendarDays",
      events: "Trophy",
      draw: "Dices",
    },
    shortcutNames: { ...sectionNames, tags: "标签找卡", events: "广场赛事", draw: "随机抽卡" },
    editions: { newest: 0, releases: 0, featured: 0 },
    // 首页哪几栏没取到（接口出错），这些栏显示重试，不影响别的栏。
    failedShelves: [],
    pendingShelves: Object.keys(sectionNames),
    retryingShelves: new Set(),
    mobileChart: "daily",
    // The window each chart counts, shown under its name on the home page.
    chartWindows: { daily: "近 24 小时", weekly: "近 7 天", monthly: "近 30 天" },
  }),
  computed: {
    catalogPage() {
      return !["广场", "抽卡", "赛事", "排行榜"].includes(this.tab);
    },
    pagedRanking() {
      return this.tab === "排行榜" && (this.ranking === "hot" || this.ranking === "favorites");
    },
    pagedList() {
      return this.pagedRanking || (this.catalogPage && (!this.writer?.id || (this.writerIsAuthor && !this.writerTemplatesOnly)));
    },
    ordered() {
      return Object.fromEntries(
        Object.keys(sectionNames).map((k) => [
          k,
          this.cards
            .filter((c) => c.feedRanks?.[k])
            .sort((a, b) => a.feedRanks[k] - b.feedRanks[k]),
        ]),
      );
    },
    newCount() {
      return this.width <= 620
        ? 6
        : this.width < 880
          ? 5
          : this.width < 1200
            ? 6
            : this.width < 1520
              ? 7
              : 8;
    },
    shelfPools() {
      const { newest, releases, featured } = this.ordered;
      // Each shelf retains its API order even if a work qualifies for two shelves.
      return { newest, releases, featured };
    },
    shelfSizes() {
      return {
        newest: this.newCount,
        releases: this.width <= 730 ? 4 : 6,
        featured: this.width <= 730 ? 4 : 5,
      };
    },
    highlights() {
      const rows = {};
      for (const [key, pool] of Object.entries(this.shelfPools)) {
        const size = this.shelfSizes[key];
        const start = (this.batchNo(key) - 1) * size;
        rows[key] = pool.slice(start, start + size);
      }
      return rows;
    },
    boardOffset() {
      return this.pagedRanking && !this.p.flow ? (this.page - 1) * this.batch : 0;
    },
    boardRows() {
      if (!this.pagedRanking)
        return this.ordered[homeCharts.includes(this.ranking) ? this.ranking : homeCharts[0]];
      return this.remote.items.slice(this.boardOffset, (this.p.flow ? this.end : this.page) * this.batch);
    },
  },
  methods: {
    shelfDate(c, k) {
      const stamp =
        k === "newest"
          ? c.first_approved_at || c.created_at
          : k === "releases"
            ? c.latest_rank_at
            : c.updated_at;
      return stamp ? sectionDate.format(new Date(stamp)) : "";
    },
    // Only the click after the last (possibly short) batch wraps to the beginning.
    rotateShelf(k) {
      const next = this.batchNo(k) % this.batchCount(k);
      this.editions[k] = next * this.shelfSizes[k];
      if (typeof window !== "undefined" && this.$nextTick) {
        this.$nextTick(() => {
          const shelf = document.getElementById(k);
          if (!shelf) return;
          const strip = shelf.querySelector(".arrival-grid");
          if (strip) strip.scrollLeft = 0;
          window.SquareMotion?.cascade(shelf.querySelectorAll("[data-id]"));
        });
      }
    },
    batchNo(k) {
      // History stores a card offset. On resize, show the batch containing that card.
      const saved = this.editions[k];
      const anchor = Number.isSafeInteger(saved) && saved >= 0 ? saved : 0;
      return Math.min(this.batchCount(k), Math.floor(anchor / this.shelfSizes[k]) + 1);
    },
    batchCount(k) {
      return Math.max(1, Math.ceil(this.shelfPools[k].length / this.shelfSizes[k]));
    },
    browse(k) {
      if (k === "events") this.go("赛事");
      else if (k === "draw") this.go("抽卡");
      else if (k === "tags") this.open("高级筛选");
      else if (charts.includes(k)) this.route("排行榜", { ranking: k });
      else this.route("探索", { feed: k });
    },
    selectChart(k) {
      if (!charts.includes(k)) return;
      this.navigationVersion++;
      this.ranking = k;
      this.reset();
      // 首页与账号尚在加载时，地址监听还没启动，切榜也要同步当前历史项。
      if (!this.ready) history.replaceState(this.pageState(), "", viewAddress(this.view()));
    },
    readGroup(c, rows, source = "") {
      this.sequence = rows.map((x) => x.id);
      this.origin = source;
      this.read(c);
    },
    async retryShelf(k) {
      if (this.retryingShelves.has(k)) return;
      const version = this.catalogVersion;
      this.retryingShelves.add(k);
      try {
        const rows = await SquareAPI.reloadShelf(k, this.partitionScope, this.catalogController?.signal);
        if (version !== this.catalogVersion) return;
        for (const card of this.cards) {
          if (card.feedRanks) delete card.feedRanks[k];
        }
        for (const { card, rank } of rows) {
          const old = this.byId.get(card.id);
          if (old) {
            old.feedRanks = { ...(old.feedRanks || {}), [k]: rank };
            if (k === "newest") old.first_approved_at = card.first_approved_at;
          }
          else this.mergeCatalog([{ ...card, feedRanks: { [k]: rank } }]);
        }
        this.failedShelves = this.failedShelves.filter((x) => x !== k);
      } catch {
        if (version === this.catalogVersion) this.notify?.("这一栏还是没取到，稍后再试");
      } finally {
        if (version === this.catalogVersion) this.retryingShelves.delete(k);
      }
    },
    rankLabel(k) {
      if (k === "hot") return "热度总榜";
      if (k === "favorites") return chartNames.favorites;
      return sectionNames[k] || sectionNames[charts[0]];
    },
  },
};
