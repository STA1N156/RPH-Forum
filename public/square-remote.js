// 探索、搜索、标签、频道和作者页直接向服务端分页取作品，和原广场的目录一样能翻遍全站。
// 首页榜单仍然一次装好。取到的作品都登记进 cards：阅读器前后翻页、足迹、收藏都靠它。
// 首页和探索用推荐排序。抽卡只按范围筛选，由抽卡页洗牌。
const remoteMixin = (() => {
  const GENRES = ["现代", "古代", "西幻", "东幻", "未来"];
  // 服务端能排的顺序。浏览、评论、下载最多只在收藏、足迹、关注这些本机列表里用。
  // 这两个栏目都向服务端分页取作品，搜索、标签、筛选、排序共用一套。
  const CATALOG_TABS = ["探索", "无收益区"];
  const SERVER_SORTS = {
    最新上架: "newest",
    最近更新: "releases",
    最新过审: "latest",
    最近编辑: "updated",
    热度总榜: "hot",
    收藏最多: "favorites",
    今日热门: "daily",
    本周热门: "weekly",
    本月热门: "monthly",
  };
  const STEP = 48; // 每次请求的作品数
  const SCAN = 6; // 本地条件筛掉很多时，一次最多连着翻几页
  const validCount = (n) => Number.isSafeInteger(n) && n >= 0;
  const canon = (t) =>
    String(t)
      .toLowerCase()
      .replace(/^[#＃]+/, "")
      .trim();
  const hasTag = (c, t) =>
    c.g === t ||
    (c.labels || []).includes(t) ||
    (c.tags || c.list_copy?.tags || []).some((x) => canon(x) === canon(t));
  const blankFeed = () => ({
    key: "",
    items: [],
    updates: new Map(),
    total: 0,
    dropped: 0,
    offset: 0,
    done: false,
    busy: false,
    error: "",
    exact: true,
    paused: false,
  });
  const newSeed = () => 1 + Math.floor(Math.random() * 2147483646);
  // 详情更新了足迹。沿用原分页游标，只从已取到的结果中去掉这次看过的作品。
  function refreshUnseen(feed, spec) {
    const kept = feed.items.filter(spec.keep);
    if (kept.length === feed.items.length) return;
    feed.dropped += feed.items.length - kept.length;
    feed.items = kept;
  }
  const history = () =>
    typeof discoveryHistory === "undefined" ? null : discoveryHistory;
  // 同一个标签页里种子和浏览记录快照不变，刷新或从工作台回来还是同一份推荐，能接着读。
  const sessionKey = "wanxiang-recommend-1";
  // 首页「随机推荐」和探索页的随机推荐各用一套种子和记录：两边开头不会是同一批，
  // 换哪边就只换哪边。
  function readSession() {
    try {
      const s = JSON.parse(sessionStorage.getItem(sessionKey));
      if (
        Number.isSafeInteger(s?.seed) && s.seed > 0 && s.snapshot &&
        Number.isSafeInteger(s?.exploreSeed) && s.exploreSeed > 0 && s.exploreSnapshot
      )
        return s;
    } catch {}
    return null;
  }
  function writeSession(state) {
    try {
      sessionStorage.setItem(sessionKey, JSON.stringify(state));
    } catch {}
  }
  function mergeList(params, name, extra) {
    if (!extra.length) return;
    let base = [];
    try {
      base = JSON.parse(params.get(name) || "[]");
    } catch {}
    params.set(name, JSON.stringify([...new Set([...base, ...extra])]));
  }
  // 访客一律不看 R18，服务端也会挡。登录后照原广场按账号显示。
  function baseParams() {
    const p = new URLSearchParams(SquareAPI.rules.params);
    p.set("view", "list");
    if (!SquareAPI.token()) p.set("exclude_r18", "1");
    return p;
  }

  // 列表、预估件数和可分享链接使用同一套分区参数。全选时沿用原查询。
  function addPartitions(p, f) {
    if (f?.audiences?.length && f.audiences.length < 3)
      p.set("audiences", f.audiences.join(","));
    if (f?.ratings?.length === 1)
      p.set(f.ratings[0] === "r18" ? "only_r18" : "exclude_r18", "1");
  }

  // 按卡里的内容筛：世界书条数、有没有变量 UI。条数写成「最少-最多」，和服务端的 books 参数一样。
  const content = {
    steps: [["", "不限"], ["-49", "50 以下"], ["50-199", "50–199"], ["200-999", "200–999"], ["1000-", "1000 以上"]],
    // 填反了换过来，等于没填的算不限。以前「只看带 UI 模板」是开关，存过的 true 当作「有」。
    clean(f) {
      const m = /^(\d{0,6})-(\d{0,6})$/.exec(String(f?.books ?? ""));
      let min = Number(m?.[1] || 0), max = m?.[2] ? Number(m[2]) : null;
      if (max !== null && min > max) [min, max] = [max, min];
      const ui = f?.ui === true ? "1" : String(f?.ui ?? "");
      return { books: min || max !== null ? (min || "") + "-" + (max ?? "") : "", ui: ui === "1" || ui === "0" ? ui : "" };
    },
    put(p, f) {
      const { books, ui } = content.clean(f);
      if (books) p.set("books", books);
      if (ui) p.set("ui", ui);
    },
    // 收藏、关注、足迹在本机筛，用同一套条件。
    fits(f) {
      const { books, ui } = content.clean(f);
      const [min, max] = books.split("-");
      return (c) => {
        const n = c.worldbook_entry_count || 0;
        return n >= Number(min || 0) && (!max || n <= Number(max)) && (!ui || !!c.has_ui_templates === (ui === "1"));
      };
    },
    labels(f) {
      const { books, ui } = content.clean(f);
      const [min, max] = books.split("-");
      const size = !max ? min + " 条以上" : min ? min + "–" + max + " 条" : max === "49" ? "50 条以下" : max + " 条以内";
      return [["books", books && "世界书 " + size], ["ui", ui && (ui === "1" ? "有变量 UI" : "没有变量 UI")]];
    },
  };

  // 把当前视图换成一次服务端查询，再加上服务端做不到、要在本机补筛的条件。
  function buildSpec(v, env) {
    const f = v.filters || {};
    const p = baseParams();
    addPartitions(p, f);
    const checks = [];
    let narrow = false;
    const unreviewed = v.zone === "unreviewed";
    if (unreviewed) p.set("zone", "unreviewed");
    // 已登录时部分排序会带上自己待审的作品，广场里只放公开的。
    checks.push(
      (c) =>
        !c.review_status ||
        c.review_status === (unreviewed ? "unreviewed" : "approved"),
    );
    const genre = v.genre || "";
    const tags = f.tags || [];
    // 频道是分类器的结果；标签库里的同名标签只查作者实际填写的标签。
    if (tags.length === 1) p.set("tag", tags[0]);
    else if (tags.length) {
      if (!f.any) p.set("tag", tags[0]);
      checks.push((c) => tags[f.any ? "some" : "every"]((t) => hasTag(c, t)));
      narrow = true;
    }
    if (GENRES.includes(genre)) p.set("genre", genre);
    else if (genre) {
      checks.push((c) => c.g === genre);
      narrow = true;
    }
    const q = (v.query || "").trim().slice(0, 100);
    if (q) {
      p.set("q", q);
      p.set("search_scope", "work");
    }
    if (v.writer?.id) p.set("author", String(v.writer.id));
    else if (v.writer) {
      checks.push((c) => c.user === v.writer.user);
      narrow = true;
    }
    const terms = (f.exclude || "")
      .toLowerCase()
      .split(/[，,、\s]+/)
      .filter(Boolean);
    if (terms.length) {
      mergeList(p, "blocked_titles", terms);
      checks.push((c) => !terms.some((t) => c.hay.includes(t)));
      narrow = true;
    }
    const hidden = f.hideAuthors || [];
    mergeList(
      p,
      "blocked_authors",
      hidden.map((a) => a.id).filter((n) => Number.isSafeInteger(n) && n > 0),
    );
    const names = hidden.filter((a) => a.id == null).map((a) => a.user);
    if (names.length) {
      checks.push((c) => !names.includes(c.user));
      narrow = true;
    }
    const hideTags = f.hideTags || [];
    if (hideTags.length) {
      mergeList(
        p,
        "blocked",
        hideTags.filter((t) => !GENRES.includes(t)),
      );
      checks.push((c) => !hideTags.some((t) => hasTag(c, t)));
      if (hideTags.some((t) => GENRES.includes(t))) narrow = true;
    }
    if (f.unseen) {
      const seen = new Set(env.history || []);
      checks.push((c) => !seen.has(c.id));
      narrow = true;
    }
    const min = Number(f.min) || 0;
    if (min > 0) {
      checks.push((c) => (c.favorite_count || 0) >= min);
      narrow = true;
    }
    content.put(p, f);
    let sort = SERVER_SORTS[v.sort];
    if (!sort)
      sort =
        v.feed ||
        (q || tags.length || v.writer || unreviewed ? "newest" : "random");
    p.set("sort", sort);
    if (sort === "releases") p.set("excerpt", "expanded");
    if (sort === "random") {
      p.set("seed", String(env.seed));
      for (const [k, value] of Object.entries(env.snapshot || {}))
        p.set(k, value);
    }
    const params = p.toString();
    return {
      key:
        params +
        "|" +
        // 只在本机补筛的条件（「其他」频道、没有 id 的作者等）也要算进去，不然会和别的列表混成一个。
        JSON.stringify([genre, v.writer?.user || "", tags, !!f.any, terms, names, hideTags, !!f.unseen, min]),
      params,
      sort,
      exact: !narrow,
      keep: (c) => checks.every((check) => check(c)),
    };
  }

  const mixin = {
    data() {
      const saved = readSession();
      const fresh = history()?.snapshot() || {};
      const state = saved || { seed: newSeed(), snapshot: fresh, exploreSeed: newSeed(), exploreSnapshot: fresh };
      if (!saved) writeSession(state);
      return {
        remote: blankFeed(),
        seed: state.seed,
        recSnapshot: state.snapshot,
        exploreSeed: state.exploreSeed,
        exploreSnapshot: state.exploreSnapshot,
        exploreLinked: !!state.linked,
        foundAuthors: null,
        recHome: { items: [], busy: false, error: "" },
        siteTags: [],
        genreCounts: null,
        audienceCounts: null,
        writerInfo: null,
        bioDraft: null,
        bioSaving: false,
        writerError: false,
        writerRequest: 0,
        suggestWorks: [],
        suggestAuthors: [],
        suggestFor: "",
        draftTotal: null,
        zone: "",
        ownTips: null,
        tipsEnabled: false,
        myWorks: null,
        myWorksError: false,
        myWorksRequest: 0,
        // 自己作品的审核情况：新卡待审或新版待审算「审核中」，被退回的（含新版被退回）算「被退回」。
        myReview: { waiting: 0, returned: 0 },
        tip: { cookies: "66", message: "", busy: false, error: "" },
      };
    },
    computed: {
      catalogTab() {
        return CATALOG_TABS.includes(this.tab);
      },
      inFreeZone() {
        return this.tab === "无收益区" || this.zone === "unreviewed";
      },
      remoteSpec() {
        if (this.pagedRanking) {
          // 榜单继承全局分区，不带探索关键词、作者、无收益区等条件。
          const p = baseParams();
          addPartitions(p, this.partitions);
          p.set("zone", "reviewed");
          p.set("ranking", "1");
          p.set("sort", this.ranking);
          const params = p.toString();
          return { key: params, params, sort: this.ranking, exact: true,
            keep: c => c.review_status === "approved" };
        }
        if (!this.catalogTab) return null;
        return buildSpec(this.view(), {
          seed: this.exploreSeed,
          snapshot: this.exploreSnapshot,
          history: this.filters.unseen ? this.p.history : null,
        });
      },
      remoteKey() {
        return this.remoteSpec?.key || "";
      },
      // 连续滚动时多取一批，滚到底之前就装好。
      needRows() {
        return ((this.p.flow ? this.end : this.page) + 1) * this.batch;
      },
      remotePages() {
        const r = this.remote;
        const known = Math.ceil(r.items.length / this.batch);
        if (r.done) return Math.max(1, known);
        if (r.exact && r.total)
          return Math.max(1, known, Math.ceil((r.total - r.dropped) / this.batch));
        return Math.max(1, known + 1);
      },
      // 列表上方的件数。条件要在本机补筛时，翻完之前只能说找到了多少。
      countLabel() {
        if (!this.remoteSpec) return "共 " + this.results.length + " 部";
        const r = this.remote;
        if (r.done) return "共 " + r.items.length + " 部";
        if (r.exact && r.total) return "共 " + Math.max(r.items.length, r.total - r.dropped) + " 部";
        return r.items.length ? "已找到 " + r.items.length + " 部" : "正在查找";
      },
      sortChoices() {
        // 无收益区没有榜单，只留几种和名次无关的排法。
        if (this.tab === "无收益区") return ["综合排序", "最近更新", "收藏最多"];
        return this.catalogTab
          ? ["综合排序", ...Object.keys(SERVER_SORTS)]
          : ["综合排序", "最新上架", "最近更新", ...Object.keys(this.keys)];
      },
      popularTags() {
        const adult = /^r-?18$|nsfw|肉卡|色情/i;
        const fromSite = this.siteTags
          .map((t) => t.tag)
          .filter((t) => t && t.length <= 12 && !adult.test(t) && !GENRES.includes(t));
        return fromSite.length ? fromSite : this.tagIndex;
      },
      suggestionKey() {
        const q = this.term.trim();
        if (!q) return "";
        const params = new URLSearchParams({ q });
        if (this.tab === "无收益区") params.set("zone", "unreviewed");
        addPartitions(params, this.filters);
        return params.toString();
      },
      // 搜索框的作品候选：服务端结果到之前先用已装好的作品顶上。
      searchHits() {
        return this.suggestFor === this.term.trim() && this.suggestWorks.length
          ? this.suggestWorks
          : this.matches;
      },
      writerTotal() {
        const info = this.writerInfo;
        if (info && info.id === this.writer?.id)
          return this.zone === "unreviewed" ? info.unreviewed_count : info.card_count;
        return this.remote.done ? this.remote.items.length : null;
      },
      // 搜索结果上方的「相关作者」，和搜索框里的作者候选是同一份。
      queryAuthors() {
        const q = this.query.trim();
        return q && this.suggestFor === q ? this.suggestAuthors : [];
      },
      ownPage() {
        return !!this.user && !!this.writer && this.writer.id === this.user.id;
      },
      // 身份：访客＝没登录；玩家＝登录了但一张作品都没有；作者＝有角色卡（待审、退回、无收益都算）
      // 或已公开的 UI 模板。数到之前是 unknown，界面先只放大家都有的入口。
      role() {
        if (!this.user) return "guest";
        if (this.myWorks == null) return "unknown";
        return this.myWorks > 0 ? "author" : "player";
      },
      // 详情里的公开作品和关注状态都与当前访客有关，换账号时重新读取。
      writerKey() {
        return this.writer?.id ? this.writer.id + "/" + (this.user?.id || 0) : "";
      },
      writerRole() {
        const info = this.writerInfo;
        if (!info || info.id !== this.writer?.id) return "unknown";
        if (this.ownPage) return this.role;
        return info.card_count + info.template_count + (info.unreviewed_count || 0) > 0 ? "author" : "player";
      },
      writerIsAuthor() {
        return this.writerRole === "author";
      },
      writerTemplatesOnly() {
        const info = this.writerInfo;
        return this.writerIsAuthor && info.template_count > 0 && !info.card_count && !info.unreviewed_count;
      },
      writerLoadFailed() {
        return this.writerError || (this.ownPage && this.myWorksError);
      },
      // 打赏记录：自己的主页看全部最近 50 次（含金额），别人的主页看公开的最近 30 次。
      // 作者摆在主页上的封面。没取到的、被自己屏蔽的不摆。
      writerCovers() {
        if (this.writerInfo?.id !== this.writer?.id || !this.p.images) return [];
        return (this.writerInfo?.covers || []).map(id => this.byId.get(id)).filter(card => card && !card._r18);
      },
      writerTips() {
        if (this.ownPage && this.ownTips) return this.ownTips;
        return this.writerInfo?.id === this.writer?.id ? this.writerInfo?.recent_tips || [] : [];
      },
      tipLimit() {
        return this.ownPage && this.ownTips ? 50 : 30;
      },
      tipTotal() {
        const sum = this.writerTips.reduce((n, t) => n + (Number(t.cookies) || 0), 0);
        return Math.round(sum * 100) / 100;
      },
      // 和工作台的规则一样：打赏功能开着、不是自己、对方在收益区有公开作品或模板才能打赏。
      // 只发过无收益区作品的，主页上没有这个按钮。
      canTip() {
        return this.tipsEnabled && !this.ownPage && this.writerIsAuthor && this.writerInfo.card_count + this.writerInfo.template_count > 0;
      },
      ownTipsKey() {
        return this.ownPage && this.writerIsAuthor ? this.user.id : 0;
      },
    },
    watch: {
      remoteKey: {
        immediate: true,
        handler() {
          this.remoteReset();
        },
      },
      needRows(n) {
        if (this.remoteSpec && !this.remote.paused) this.remoteLoad(n);
      },
      // route() 总会把 term 设成 query，所以搜索后「相关作者」也从这里取。
      suggestionKey() {
        clearTimeout(this.suggestTimer);
        const term = this.term.trim();
        this.suggestWorks = [];
        if (!term) {
          this.suggestAuthors = [];
          this.suggestFor = "";
          return;
        }
        this.suggestTimer = setTimeout(() => this.loadSuggestions(term), 220);
      },
      writerKey: {
        immediate: true,
        handler() {
          this.writerBusy = this.loadWriter();
        },
      },
      // 账号同步会整批替换关注列表，只有模板的作者不在关注卡片列表里。
      remoteFollows() {
        this.syncWriterFollow();
      },
      ownTipsKey(id) {
        this.ownTips = null;
        if (!id) return;
        SquareAPI.api("/api/user/tips")
          .then((r) => {
            if (this.ownTipsKey === id) this.ownTips = r.items || [];
          })
          .catch(() => {});
      },
      draft: {
        deep: true,
        handler() {
          this.countDraft();
        },
      },
      findAuthor(q) {
        clearTimeout(this.findAuthorTimer);
        this.foundAuthors = null;
        const term = q.trim();
        if (term)
          this.findAuthorTimer = setTimeout(async () => {
            const list = await SquareAPI.authors(term).catch(() => null);
            if (list && this.findAuthor.trim() === term)
              this.foundAuthors = list.map((a) => ({ id: a.id, user: a.username }));
          }, 220);
      },
      tab(t) {
        this.collectionBusy = null;
        if (t === "足迹") this.collectionBusy = this.ensureCards(this.p.history);
        else if (t === "收藏" && !this.user) this.collectionBusy = this.ensureCards(this.p.saved);
        else if (t === "关注" && !this.user) this.collectionBusy = this.ensureFollowing();
      },
    },
    methods: {
      // 服务端来的作品登记进 cards，同一部作品只留一个对象。返回登记后的对象。
      adopt(list, fromRanking = false) {
        const known = this.byId;
        const fresh = [];
        for (const raw of list || []) {
          if (!raw?.id) continue;
          const c = known.get(raw.id);
          if (!c) {
            if (!fresh.some((x) => x.id === raw.id)) fresh.push(raw);
            continue;
          }
          // 作品可能已从其他列表进入卡池。null 表示作者已删头像，旧响应没带字段时保留现值。
          if (raw.uploader_avatar_at !== undefined) c.uploader_avatar_at = raw.uploader_avatar_at;
          // 旧收藏或分享链接可能只带标签。保留卡对象和阅读位置，补上缺失的摘要。
          if (raw.list_copy?.excerpt && !c.list_copy?.excerpt) {
            const [row] = prepareCatalog([raw]);
            copyShortSummary(c, row);
            c.labels = row.labels;
            c.hints = row.hints;
          }
          // 首页面板或旧列表可能持有旧收藏数。名次和显示数要取自同一份榜单。
          if (fromRanking && Number.isInteger(raw.favorite_count)) c.favorite_count = raw.favorite_count;
          // 同一张卡可能先从首页或收藏加入，后续列表带回的精选状态也要生效。
          if (raw.is_featured != null) {
            c.is_featured = raw.is_featured;
            if (raw.review_status) c.review_status = raw.review_status;
            c.featured = isFeaturedCard(c);
          }
          if (raw.recommendation_version)
            Object.assign(c, {
              recommendation_reason: raw.recommendation_reason,
              recommendation_index: raw.recommendation_index,
              recommendation_version: raw.recommendation_version,
              recommendation_receipt: raw.recommendation_receipt,
            });
          // 分级以服务端这次给的为准（本地样本或早先装好的那份可能是旧的）。
          if (raw.audience) c.audience = raw.audience;
          if (typeof raw.is_r18 === "boolean" && raw.is_r18 !== !!c.is_r18) {
            SquareR18.unlock(c);
            c.is_r18 = raw.is_r18;
            if (c.is_r18 && !this.r18ok) SquareR18.lock(c);
          }
        }
        if (fresh.length) {
          const prepared = prepareCatalog(fresh);
          if (!this.r18ok) prepared.forEach(SquareR18.lock);
          this.cards.push(...prepared);
        }
        const map = this.byId;
        return (list || []).map((raw) => map.get(raw?.id)).filter(Boolean);
      },
      // 首页榜单装好时，探索页可能已经先取到其中几部；榜单名次、本地样本封面以榜单这份为准。
      mergeCatalog(list) {
        const known = this.byId;
        const fresh = [];
        for (const c of list) {
          const old = known.get(c.id);
          if (!old) {
            if (!this.r18ok) SquareR18.lock(c);
            if (c.feedRanks?.releases && !("releaseUpdate" in c)) mergeShelfCopy(c, c, "releases");
            fresh.push(c);
            continue;
          }
          if (old.feedRanks && c.feedRanks) {
            for (const key of Object.keys(c.feedRanks)) mergeShelfCopy(old, c, key, this.r18ok);
            // 同一作品的更新说明也可能变动，即使返回首页时排位没有变。
            old.feedRanks = { ...old.feedRanks, ...c.feedRanks };
            if (c.feedRanks.newest) old.first_approved_at = c.first_approved_at;
            continue;
          }
          SquareR18.unlock(old);
          const rankedCount = this.pagedRanking && this.remote.items.includes(old) ? old.favorite_count : null;
          // 已从探索或其他分区拿到短简介时，保留它，避免用更新栏的长摘要替换。
          if (c.feedRanks?.releases) {
            mergeShelfCopy(old, c, "releases");
            if (!c.sample && !old.list_copy?.update) copyShortSummary(c, old);
          }
          Object.assign(old, c);
          if (Number.isInteger(rankedCount)) old.favorite_count = rankedCount;
          if (!this.r18ok) SquareR18.lock(old);
        }
        if (fresh.length) this.cards.push(...fresh);
      },
      async ensureCards(ids) {
        this.missingIds ||= new Set();
        const want = [...new Set(ids || [])].filter(
          (id) => typeof id === "string" && !this.byId.has(id) && !this.missingIds.has(id),
        );
        if (!want.length) return;
        // 足迹、继续浏览只需要卡面。审核助手把单卡详情请求视为主动选卡。
        for (let i = 0; i < want.length; i += 50) {
          const batch = want.slice(i, i + 50);
          const p = baseParams();
          p.set("sort", "lookup");
          p.set("ids", JSON.stringify(batch));
          p.set("limit", String(batch.length));
          const page = await SquareAPI.page("/api/cards?" + p).catch(() => null);
          if (!page) continue;
          const found = new Set(page.items.map(c => c.id));
          for (const id of batch) if (!found.has(id)) this.missingIds.add(id);
          this.adopt(page.items.filter(c => batch.includes(c.id) && SquareAPI.rules.allows(c, !!this.user)));
        }
      },
      // 访客的关注存在本机，按作者各取一页作品。
      async ensureFollowing() {
        const ids = this.followedIds.slice(0, 30);
        this.followLoaded ||= new Set();
        const todo = ids.filter((id) => !this.followLoaded.has(id));
        for (let i = 0; i < todo.length; i += 6) {
          const lists = await Promise.all(
            todo.slice(i, i + 6).map((id) => {
              this.followLoaded.add(id);
              const p = baseParams();
              p.set("author", String(id));
              p.set("sort", "newest");
              p.set("limit", "30");
              return SquareAPI.page("/api/cards?" + p).then((r) => r.items).catch(() => []);
            }),
          );
          this.adopt(lists.flat().filter((c) => c.review_status === "approved"));
        }
      },
      remoteReset(force = false) {
        const spec = this.remoteSpec;
        const r = this.remote;
        if (!force && spec && r.key === spec.key) {
          if (this.filters.unseen) refreshUnseen(r, spec);
          return;
        }
        this.remoteCtl?.abort();
        this.remoteCache ||= new Map();
        if (r.key && r.items.length && !force)
          this.remoteCache.set(r.key, { ...r, busy: false, error: "" });
        if (!spec) {
          Object.assign(r, blankFeed());
          return;
        }
        const saved = !force && this.remoteCache.get(spec.key);
        if (saved) {
          this.remoteCache.delete(spec.key);
          Object.assign(r, saved);
          if (this.filters.unseen) refreshUnseen(r, spec);
        } else Object.assign(r, blankFeed(), { key: spec.key, exact: spec.exact });
        while (this.remoteCache.size > 8)
          this.remoteCache.delete(this.remoteCache.keys().next().value);
        this.remoteLoad(this.needRows);
      },
      // 取到至少 need 部（或翻完）为止。本机补筛的条件一次最多连翻 SCAN 页，剩下的等用户点「继续查找」。
      remoteLoad(need, more = false) {
        const r = this.remote;
        const spec = this.remoteSpec;
        if (!spec) return Promise.resolve();
        // 视图刚换、换页的监听先到时，先换成新的列表再取。
        if (spec.key !== r.key) {
          this.remoteReset();
          return this.remoteBusy || Promise.resolve();
        }
        if (r.done || r.error) return Promise.resolve();
        if (r.busy) return this.remoteBusy;
        if (r.items.length >= need) return Promise.resolve();
        r.busy = true;
        r.paused = false;
        const key = r.key;
        const ctl = (this.remoteCtl = new AbortController());
        this.remoteBusy = (async () => {
          let scans = 0;
          try {
            while (!r.done && r.items.length < need) {
              if (scans >= SCAN && !more) {
                r.paused = true;
                break;
              }
              scans++;
              const p = new URLSearchParams(spec.params);
              p.set("limit", String(STEP));
              p.set("offset", String(r.offset));
              const page = await SquareAPI.page("/api/cards?" + p, ctl.signal);
              if (ctl.signal.aborted || this.remoteSpec?.key !== key) return;
              r.total = page.total;
              r.offset += page.items.length;
              const seen = new Set(r.items.map((c) => c.id));
              // 更新文案只属于本次分页结果，不能替换其它列表共用的短简介。
              if (spec.sort === "releases") {
                for (const row of page.items) {
                  if (row.list_copy?.update) r.updates.set(row.id, row.list_copy.update);
                }
              }
              const adopted = this.adopt(page.items, this.pagedRanking);
              const kept = adopted.filter((c) => this.remoteSpec.keep(c) && !seen.has(c.id));
              r.dropped += adopted.length - kept.length;
              if (kept.length) r.items.push(...kept);
              if (page.items.length < STEP || r.offset >= page.total) r.done = true;
            }
          } catch (e) {
            if (!ctl.signal.aborted && e.name !== "AbortError" && this.remote.key === key)
              r.error = e.message || "作品加载失败";
          } finally {
            if (!ctl.signal.aborted && this.remote.key === key) r.busy = false;
          }
        })();
        return this.remoteBusy;
      },
      // 停在首页、手头没事时，先把探索的第一页取好，点过去直接就是内容，不用对着骨架等。
      // 条件和真正进探索时完全一样，存进同一份按条件区分的缓存；用户换了分区或登录身份就对不上，自然不用。
      async warmExplore() {
        if (this.exploreWarm || this.tab !== "广场" || this.savedViews?.["探索"] || window.navigator?.connection?.saveData) return;
        this.exploreWarm = true;
        await new Promise((done) => (window.requestIdleCallback ? window.requestIdleCallback(done, { timeout: 4000 }) : setTimeout(done, 1500)));
        if (this.tab !== "广场" || document.hidden) return (this.exploreWarm = false);
        const spec = buildSpec(
          { ...defaultView(), tab: "探索", filters: scopedFilters(undefined, this.partitions) },
          { seed: this.exploreSeed, snapshot: this.exploreSnapshot, history: null },
        );
        if (this.remoteCache?.has(spec.key)) return;
        const p = new URLSearchParams(spec.params);
        p.set("limit", String(STEP));
        p.set("offset", "0");
        const page = await SquareAPI.page("/api/cards?" + p).catch(() => null);
        // 等的时候用户已经自己进了探索，就不插手。
        if (!page?.items.length || this.remote.key === spec.key || this.remoteCache?.has(spec.key)) return;
        const adopted = this.adopt(page.items);
        const items = adopted.filter((c) => spec.keep(c));
        this.remoteCache ||= new Map();
        this.remoteCache.set(spec.key, Object.assign(blankFeed(), {
          key: spec.key, exact: spec.exact, items, total: page.total, offset: page.items.length,
          dropped: adopted.length - items.length, done: page.items.length < STEP || page.items.length >= page.total,
        }));
      },
      // 翻页、恢复阅读位置之前先把前面的作品取够。
      async remoteEnsure(need) {
        if (!this.remoteSpec) return;
        this.remoteReset();
        let guard = 0;
        while (
          this.remoteSpec &&
          !this.remote.done &&
          !this.remote.error &&
          this.remote.items.length < need &&
          guard++ < 60
        ) {
          const key = this.remote.key;
          await this.remoteLoad(need, true);
          if (this.remote.key !== key) return;
        }
      },
      remoteRetry() {
        this.remote.error = "";
        this.remoteLoad(this.needRows, true);
      },
      remoteMore() {
        this.remoteLoad(this.remote.items.length + this.batch, true);
      },
      async loadSuggestions(term) {
        const key = this.suggestionKey;
        const p = baseParams();
        const free = this.tab === "无收益区";
        if (free) p.set("zone", "unreviewed");
        addPartitions(p, this.filters);
        p.set("q", term);
        p.set("search_scope", "work");
        p.set("sort", "newest");
        p.set("limit", "5");
        const [works, authors] = await Promise.all([
          SquareAPI.page("/api/cards?" + p)
            .then((r) => r.items.filter((c) => c.review_status === (free ? "unreviewed" : "approved")))
            .catch(() => null),
          SquareAPI.authors(term).catch(() => null),
        ]);
        if (this.term.trim() !== term || key !== this.suggestionKey) return;
        this.suggestFor = term;
        this.suggestWorks = works ? this.adopt(works).slice(0, 4) : [];
        this.suggestAuthors = (authors || [])
            .slice(0, 4)
            .map((a) => ({ id: a.id, user: a.username }));
      },
      // 写书单时找卡：不填词就给最近上架的。按屏蔽设置过滤，只要公开的。
      async findCards(term) {
        const p = baseParams();
        if (term) {
          p.set("q", term);
          p.set("search_scope", "work");
        }
        p.set("sort", "newest");
        p.set("limit", "24");
        const page = await SquareAPI.page("/api/cards?" + p);
        return this.adopt(page.items.filter((c) => c.review_status === "approved"));
      },
      openAuthor(a) {
        this.suggest = false;
        this.$refs.search?.blur();
        this.route("探索", { writer: { id: a.id, user: a.user } });
      },
      // 排序换成别的，榜单（最新上架/最近更新/精选）就让位给全站作品按这个顺序排。
      sortChanged() {
        if (this.tab === "探索" && this.sort !== "综合排序" && this.feed) this.feed = "";
        this.reset();
      },
      // 只取本人作品统计。两个分区的卡（含待审、退回）加已公开的 UI 模板。
      async loadMyWorks() {
        const request = ++this.myWorksRequest;
        this.myWorks = null;
        this.myWorksError = false;
        if (!this.user) return;
        const id = this.user.id;
        const info = await SquareAPI.api("/api/user/work-summary").catch(() => null);
        if (request !== this.myWorksRequest || this.user?.id !== id) return;
        if (info?.id !== id || ![info.card_count, info.template_count, info.waiting, info.returned].every(validCount)) {
          this.myWorksError = true;
          return;
        }
        this.myWorks = info.card_count + info.template_count;
        this.myReview = { waiting: info.waiting, returned: info.returned };
      },
      async saveBio() {
        if (!this.ownPage || !this.writerInfo || this.bioDraft == null || this.bioSaving) return;
        const info = this.writerInfo;
        this.bioSaving = true;
        try {
          const result = await SquareAPI.api("/api/user/bio", { bio: this.bioDraft }, "PUT");
          if (info !== this.writerInfo) return;
          this.writerInfo.bio = result.bio;
          this.bioDraft = null;
          this.notify("简介已保存");
        } catch (e) {
          this.notify(e.message);
        } finally {
          this.bioSaving = false;
        }
      },
      async loadWriter() {
        this.bioDraft = null;
        const request = ++this.writerRequest;
        const key = this.writerKey;
        this.writerInfo = null;
        this.writerError = false;
        if (!key) {
          this.zone = "";
          return;
        }
        const info = await SquareAPI.api("/api/authors/" + this.writer.id).catch(() => null);
        if (request !== this.writerRequest || key !== this.writerKey) return;
        if (info?.id !== this.writer.id || ![info.card_count, info.template_count].every(validCount) || (this.ownPage && !validCount(info.unreviewed_count))) {
          this.writerError = true;
          return;
        }
        this.writerInfo = info;
        // 只在无收益区发过作品的作者，进主页直接看那个区。
        if (!info.card_count && info.unreviewed_count) this.setZone("unreviewed");
        this.syncWriterFollow();
        this.ensureCards?.(info.covers);
      },
      retryWriter() {
        if (this.ownPage && this.myWorksError) this.loadMyWorks();
        if (this.writerError) this.loadWriter();
      },
      syncWriterFollow() {
        const info = this.writerInfo;
        if (!this.user || this.ownPage || !this.writerIsAuthor || typeof info.following !== "boolean") return;
        if (this.remoteFollows.includes(info.id) !== info.following) this.toggle(this.remoteFollows, info.id);
      },
      // 关注或取消后，作者主页上的关注人数跟着变（本机关注不计入服务端人数）。
      async followWriter() {
        if (!this.writerIsAuthor || this.ownPage || this.busySync) return;
        const key = this.writerKey;
        const result = await this.follow(this.writer.id);
        if (!this.user || this.writerKey !== key || !this.writerInfo || typeof result?.following !== "boolean") return;
        this.writerInfo.following = result.following;
        if (validCount(result.follower_count)) this.writerInfo.follower_count = result.follower_count;
        this.syncWriterFollow();
      },
      // 封禁和解封只在管理后台做，从作者主页过去就直接列出这个账号。
      manageWriter() {
        location.assign("/admin?user=" + encodeURIComponent(this.writerInfo.username) + "#users");
      },
      openTip() {
        if (!this.user) return this.studio("login");
        Object.assign(this.tip, { cookies: "66", message: "", busy: false, error: "" });
        this.$refs.tip?.showModal();
      },
      async sendTip() {
        const t = this.tip;
        if (t.busy || !this.writer?.id) return;
        if (!/^\d+(\.\d{1,2})?$/.test(t.cookies) || Number(t.cookies) < 10 || Number(t.cookies) > 10000) {
          t.error = "打赏数量在 10～10000🍪 之间，最多两位小数";
          return;
        }
        t.busy = true;
        t.error = "";
        try {
          const data = await SquareAPI.api("/api/authors/" + this.writer.id + "/tip", {
            cookies: t.cookies,
            message: t.message.trim(),
          });
          this.$refs.tip?.close();
          this.notify("已打赏 " + data.cookies + "🍪，谢谢你的支持");
          if (this.writerInfo?.id === this.writer.id)
            this.writerInfo.recent_tips = [
              { tipper_name: this.user?.username, cookies: data.cookies, message: data.message },
              ...(this.writerInfo.recent_tips || []),
            ].slice(0, 30);
        } catch (e) {
          t.error = e.message || "打赏失败";
        } finally {
          t.busy = false;
        }
      },
      uploadHere() {
        try { sessionStorage.setItem("upload-zone", "free"); } catch {}
        this.studio("upload");
      },
      setZone(z) {
        if (this.zone === z) return;
        this.zone = z;
        this.reset();
        // 作品从对应的方向滑进来。等新的一批到了再动，不然滑进来的是空的。
        this.$nextTick?.().then(() => this.remoteBusy).then(() => this.$nextTick())
          .then(() => this.zone === z && window.SquareMotion?.enter(this.main?.querySelector(".shelf"), z ? "forward" : "back"));
      },
      // 高级筛选里「查看 N 部」：探索页按服务端总数；要在本机补筛时只说「查看作品」。
      countDraft() {
        clearTimeout(this.draftTimer);
        const request = this.draftRequest = (this.draftRequest || 0) + 1;
        this.draftTotal = null;
        if (!this.catalogTab || this.modal !== "高级筛选" || !this.draftReady) return;
        this.draftTimer = setTimeout(async () => {
          if (this.modal !== "高级筛选" || !this.panel?.open) return;
          const spec = buildSpec(
            { ...this.view(), filters: this.draft },
            { seed: this.exploreSeed, snapshot: this.exploreSnapshot, history: this.p.history },
          );
          if (!spec.exact) return (this.draftTotal = null);
          const p = new URLSearchParams(spec.params);
          p.set("limit", "1");
          const page = await SquareAPI.page("/api/cards?" + p).catch(() => null);
          if (request === this.draftRequest) this.draftTotal = page ? page.total : null;
        }, 250);
      },
      // 仅加载候选 ID。抽中后一次取齐卡面，服务端会再次检查下架、屏蔽和分级。
      drawParams(range) {
        const p = baseParams();
        addPartitions(p, this.partitions);
        p.set("sort", "draw");
        if (range.genre) p.set("genre", range.genre);
        mergeList(p, "blocked", range.exclude);
        if (range.include.length) p.set("draw_tags", JSON.stringify(range.include));
        if (range.matchAll) p.set("draw_all", "1");
        return p;
      },
      async drawPool(range, signal) {
        const p = this.drawParams(range);
        p.set("ids_only", "1");
        const { items } = await SquareAPI.page("/api/cards?" + p, signal);
        return items;
      },
      async drawFetch(range, ids, signal) {
        const p = this.drawParams(range);
        p.set("draw_ids", JSON.stringify(ids));
        p.set("limit", String(ids.length));
        const { items } = await SquareAPI.page("/api/cards?" + p, signal);
        if (signal.aborted) return [];
        return this.adopt(items.filter(c => c.review_status === "approved" && ids.includes(c.id)));
      },
      // 首页「随机推荐」：服务端按推荐规则每次挑 12 张。
      async loadRecHome() {
        const home = this.recHome;
        home.busy = true;
        home.error = "";
        const p = baseParams();
        addPartitions(p, this.partitions);
        p.set("sort", "random");
        p.set("seed", String(this.seed));
        for (const [k, value] of Object.entries(this.recSnapshot)) p.set(k, value);
        p.set("limit", "12");
        const seed = this.seed;
        try {
          const page = await SquareAPI.page("/api/cards?" + p, this.catalogController?.signal);
          if (seed !== this.seed || home !== this.recHome) return;
          home.items = this.adopt(page.items.filter((c) => c.review_status === "approved"));
          // 这个标签页第一次装好首页推荐时，探索页的随机推荐记下这 12 张，开头就不再重复它们。
          if (!this.exploreLinked && this.tab !== "探索") {
            this.exploreLinked = true;
            this.exploreSnapshot = history()?.snapshot(home.items) || this.exploreSnapshot;
            this.saveSession();
          }
        } catch (e) {
          if (seed === this.seed && home === this.recHome) home.error = e.message || "推荐加载失败";
        } finally {
          if (seed === this.seed) home.busy = false;
          this.warmExplore?.();
        }
      },
      // 换一批：和原广场一样，先记下这一批看过的，再换种子。首页和探索页各换各的。
      reshuffle(where = "home") {
        if (where === "explore") {
          this.exploreSnapshot = history()?.snapshot(this.remote.items.slice(0, 24)) || {};
          this.exploreSeed = (this.exploreSeed + 1 + newSeed()) % 2147483647 || 1;
        } else {
          this.recSnapshot = history()?.snapshot(this.recHome.items) || {};
          this.seed = (this.seed + 1 + newSeed()) % 2147483647 || 1;
          this.loadRecHome();
        }
        this.saveSession();
      },
      saveSession() {
        writeSession({
          seed: this.seed,
          snapshot: this.recSnapshot,
          exploreSeed: this.exploreSeed,
          exploreSnapshot: this.exploreSnapshot,
          linked: this.exploreLinked,
        });
      },
      // 探索页的「换一批」：回到顶部，新的一批从头排。
      shuffleExplore() {
        this.reshuffle("explore");
        this.reset();
        this.pageMotion("tab");
      },
      // 题材随全局分区更新。受众频道是切换入口，各自统计当前分级内可见的作品。
      async loadSiteFacts() {
        const version = this.catalogVersion;
        const signal = this.catalogController?.signal;
        const tags = this.siteTags.length ? null : SquareAPI.api("/api/cards/tags?limit=200&scope=public")
          .then((rows) => {
            if (Array.isArray(rows)) this.siteTags = rows;
          })
          .catch(() => {});
        const p = baseParams();
        addPartitions(p, this.partitions);
        p.set("sort", "newest");
        p.set("group", "genre");
        const fetchCounts = params => SquareAPI.api("/api/cards/counts?" + params, undefined, "GET", signal);
        const filtered = fetchCounts(p);
        const byRating = new URLSearchParams(p);
        byRating.delete("audiences");
        const channels = (p.has("audiences") ? fetchCounts(byRating) : filtered).then(({ audiences }) => {
          if (version === this.catalogVersion) this.audienceCounts = audiences || null;
        }).catch(() => {});
        const counts = filtered.then(({ counts }) => {
          if (version !== this.catalogVersion) return;
          if (!Array.isArray(counts)) return;
          const map = Object.fromEntries([...GENRES, "其他"].map(g => [g, 0]));
          for (const { genre, count } of counts) map[GENRES.includes(genre) ? genre : "其他"] += count;
          this.genreCounts = map;
        }).catch(() => {});
        await Promise.all([tags, counts, channels]);
      },
    },
  };
  mixin.hasTag = hasTag;
  mixin.addPartitions = addPartitions;
  mixin.content = content;
  mixin.buildSpec = buildSpec;
  mixin.catalogTabs = CATALOG_TABS;
  mixin.sortFromLink = key => Object.keys(SERVER_SORTS).find(label => SERVER_SORTS[label] === key);
  mixin.sortLink = label => SERVER_SORTS[label];
  mixin.genres = GENRES;
  mixin.baseParams = baseParams;
  mixin.mergeList = mergeList;
  mixin.newSeed = newSeed;
  return mixin;
})();
