// Multiple visits while a request is pending share that request. Drop it on completion.
const inFlight = new Map();
// Short-lived navigation state only. Body text and comments never go into
// browser history, localStorage or a disk cache.
const pausedReaders = new Map();
const readerCountKeys = ["views_count", "downloads_count", "comment_count", "comment_heat_count"];
// 普通简介和设定在正文中排版。带前端的简介与开场白一样单独放在沙箱里。
function readerProse(source) {
  const text = String(source || "");
  try {
    const fragment = DOMPurify.sanitize(marked.parse(text, { breaks: true }), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: ["p", "br", "em", "i", "b", "strong", "del", "s", "u", "a", "ol", "ul", "li",
        "hr", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "code", "blockquote", "details", "summary",
        "table", "thead", "tbody", "tr", "td", "th", "img", "span", "div"],
      ALLOWED_ATTR: ["href", "src", "alt", "title", "open"],
      ALLOW_DATA_ATTR: false,
    });
    fragment.querySelectorAll("a[href]").forEach(window.ForumLinks.prepare);
    for (const img of fragment.querySelectorAll("img")) {
      img.referrerPolicy = "no-referrer";
      img.loading = "lazy";
    }
    const container = document.createElement("div");
    container.append(fragment);
    return container.innerHTML;
  } catch {
    const fallback = document.createElement("p");
    fallback.innerText = text;
    return fallback.outerHTML;
  }
}
// 标签、表格、表单等区域自己接管横向动作。即使已滑到边缘也不翻到另一张卡。
function ownsHorizontalInput(event) {
  const target = event.target;
  if (target?.isContentEditable || target?.closest?.(
    ".rd-keywords, .rd-tabs, .rd-strip, .wx-frame, a, input, select, textarea, summary, button:not(.rd-art), [role=slider], [role=textbox]",
  )) return true;
  for (let el = target; el && el !== event.currentTarget; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowX))
      return true;
  }
  return false;
}
let bookmarkId = 0;
// 共用在途请求，最后一个读者离开时才中止。旧请求的回调不能清除新请求。
function fetchDetail(id) {
  let entry = inFlight.get(id);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller, readers: 0 };
    entry.promise = SquareAPI.getCard(id, controller.signal).finally(() => {
      if (inFlight.get(id) === entry) inFlight.delete(id);
    });
    inFlight.set(id, entry);
  }
  entry.readers++;
  return {
    promise: entry.promise,
    release() {
      if (--entry.readers === 0 && inFlight.get(id) === entry) {
        inFlight.delete(id);
        entry.controller.abort();
      }
    },
  };
}
// 详情开着、正一张张翻的时候，提前取下一张。只留最近一张、最多十秒，点了别的卡就中止。
// 列表里不能提前取：审核插件看到页面请求了哪张卡的详情，就当作打开了那张卡，
// 鼠标只是经过也会弹出来；滚动时卡片从鼠标下面过也算，一分钟能多出几十个请求。
let hinted = null;
function hintDetail(id) {
  if (!id || hinted?.id === id || inFlight.has(id) || window.navigator?.connection?.saveData) return;
  dropHint();
  const lease = fetchDetail(id);
  const entry = (hinted = { id, lease, timer: setTimeout(() => hinted === entry && dropHint(), 10000) });
  lease.promise.catch(() => { if (hinted === entry) hinted = null; });
}
function dropHint() {
  if (!hinted) return;
  clearTimeout(hinted.timer);
  hinted.lease.release();
  hinted = null;
}
// 打开时先看有没有提前取好的这一张，没有再照常请求。
function openDetail(id) {
  if (hinted?.id !== id) {
    dropHint();
    return fetchDetail(id);
  }
  const { lease, timer } = hinted;
  clearTimeout(timer);
  hinted = null;
  return lease;
}
// 用户正在一张张翻的时候才提前取下一张。
let lastMove = { dir: 0, at: 0 };
// 同一组作者操作。电脑放在标签下，手机留在原顶栏。
const readerByline = `<button class="rd-author" :disabled="!card.uploader_user_id&&!data?.uploader_user_id" title="进入作者主页" @click="$emit('author',card.uploader_user_id?card:{...card,uploader_user_id:data?.uploader_user_id})">
        <square-avatar :uid="card.uploader_user_id||data?.uploader_user_id" :name="card.user"
          :at="data?.uploader_avatar_at===undefined?card.uploader_avatar_at:data.uploader_avatar_at" :style="{background:card.color}" eager/>
        <span class="rd-by-name">
          <b>{{card.user}}</b>
          <small v-if="desktop&&Number.isInteger(followerCount)">{{followerCount}} 位关注者</small>
          <small v-else-if="desktop&&pending" aria-hidden="true" class="rd-follower-wait">&nbsp;</small>
        </span>
        <ico n="ChevronRight"/>
      </button>
      <button v-if="(card.uploader_user_id||data?.uploader_user_id)&&!(user&&user.id===(card.uploader_user_id||data?.uploader_user_id))" class="rd-follow" :title="user?'关注作者':'本机关注'" :class="{chosen:following}" @click="$emit('follow',card.uploader_user_id||data?.uploader_user_id)">
        <ico :n="following?'Check':'Plus'"/>{{following?'已关注':'关注'}}
      </button>
      <button v-if="(admin||mine)&&!card.sample" class="rd-edit" title="编辑作品或更新文件" aria-label="编辑作品" @click="$emit('studio','card',card.id,'edit')"><ico n="PenLine"/><span>编辑作品</span></button>
      <button v-else-if="user?.is_moderator&&!card.sample" class="rd-edit" title="在工作台审核作品" aria-label="在工作台审核作品" @click="$emit('studio','card',card.id,'review')"><ico n="ShieldCheck"/><span>审核作品</span></button>`;
const SquareReader = {
  components: { CardTransferProgress: globalThis.CardImport?.meter },
  props: [
    "user",
    "admin",
    "card",
    "rows",
    "cards",
    "source",
    "prefs",
    "transferCredits",
    "transferNotice",
    "restore",
    "depth",
  ],
  emits: [
    "studio",
    "moderated",
    "credits",
    "seen",
    "dismiss",
    "previous",
    "change",
    "more",
    "author",
    "tag",
    "channel",
    "save",
    "follow",
    "notify",
    "example",
  ],
  data: () => ({
    desktop: window.innerWidth > 820,
    view: "简介",
    expanded: false,
    zoom: false,
    large: false,
    drag: null,
    data: null,
    failed: false,
    pending: false,
    detached: false,
    // 打开动画放完才装前端预览。几份完整网页同时启动，会把动画卡住。
    settled: false,
    used: {},
    transferMode: "",
    importProgress: null,
    action: "",
    modBusy: false,
    modError: "",
    reason: "",
    heatForm: {},
    sending: false,
    summaryOpen: false,
    notesOpen: false,
    coverLoaded: false,
    settingOpen: false,
    host: SquareAPI.host,
  }),
  computed: {
    // 一整页往下读，目录只是跳转：简介、开场白、设定、模板、评论。没有的部分不列。
    sections() {
      return [
        "简介",
        ...(this.hasOpening ? ["开场白"] : []),
        "设定",
        ...(this.hasTemplates ? ["模板"] : []),
        "评论",
      ];
    },
    // 还没读到详情时先当作有开场白，读到以后按实际内容。
    hasOpening() {
      if (!this.data) return true;
      if (this.data.previewUnavailable) return false;
      return !!this.data._display?.first_mes?.trim();
    },
    hasTemplates() {
      if (this.data?.previewUnavailable) return false;
      return !!(this.data?.templates?.length ?? this.card.ui_template_count);
    },
    interactiveOpening() {
      return /<(?:div|button|input|select|style|script|svg|canvas|details|form)\b/i.test(
        this.data?._display?.first_mes || "",
      );
    },
    introBlocks() {
      return this.data?.description ? window.SquareFrame.descriptionBlocks(this.data.description) : null;
    },
    summaryHtml() { return readerProse(this.summary); },
    settingHtml() { return readerProse(this.data?.personality); },
    longSetting() {
      const text = this.data?.personality || "";
      return text.length > 300 || text.split(/\n+/).filter(Boolean).length > 8;
    },
    longSummary() {
      const text = this.summary || "";
      return text.length > 150 || text.split(/\n+/).filter(Boolean).length > 4;
    },

    position() {
      return this.rows.findIndex((r) => r.id === this.card.id);
    },
    // 自己的作品：详情里能直接去编辑，也能看到新版审到哪了。
    mine() {
      const owner = this.card.uploader_user_id ?? this.data?.uploader_user_id;
      return !!this.user && owner != null && owner === this.user.id;
    },
    moderationActions() {
      if (this.card.sample || !(this.admin || Number(this.user?.is_moderator) === 1)) return {};
      const work = this.data || this.card;
      const actions = {};
      if (this.admin) {
        if (work.review_status === "approved" && !work.moderation_state && !work.author_hidden)
          actions.feature = this.featured ? "取消精选" : "添加精选";
        actions.heat = "调整热度";
      }
      if (!this.mine && ["approved", "unreviewed"].includes(work.review_status) && !work.moderation_state)
        actions.hold = "下架";
      actions.delete = "删卡";
      return actions;
    },
    strip() {
      const first = Math.max(
        0,
        Math.min(this.position - 2, this.rows.length - 5),
      );
      return this.rows.slice(first, first + 5);
    },
    saved() {
      return this.prefs.saved.includes(this.card.id);
    },
    followerCount() {
      return this.card.currentFollowerCount ?? this.data?.uploader_follower_count;
    },
    following() {
      return this.prefs.follows.includes(
        this.card.uploader_user_id || this.data?.uploader_user_id,
      );
    },
    // Similar works by shared themes; the author's own works live on the author page.
    // 在最底下，等打开动画放完再从全部作品里挑，不占开场那一下。
    similar() {
      return this.settled && typeof similarWorks === "function"
        ? similarWorks(this.card, this.cards, 6)
        : [];
    },
    // Size of the world book and of the UI state, placed among the plaza's works.
    scaleStats() {
      const rank = (key) => {
        const v = this.card[key] || 0;
        if (!v || this.cards.length < 5) return null;
        return this.cards.filter((c) => (c[key] || 0) < v).length / this.cards.length;
      };
      return [
        ["世界书条目", this.card.worldbook_entry_count || 0, rank("worldbook_entry_count")],
        ["模板变量", this.card.ui_template_variable_count || 0, rank("ui_template_variable_count")],
        ["UI 模板", this.data?.templates?.length ?? this.card.ui_template_count ?? 0, null],
      ].map(([label, value, share]) => ({ label, value, share }));
    },
    featured() {
      return isFeaturedCard(this.metrics);
    },
    metrics() {
      return this.data?.metrics || this.card;
    },
    stats() {
      return [
        ...cardStats(this.metrics, this.card.favorite_count),
        ["Eye", "浏览", this.metrics.views_count],
        ["Download", "下载", this.metrics.downloads_count],
      ];
    },
    visibleStats() {
      return this.stats.filter(([, , n]) => Number.isFinite(n));
    },
    dateLabel() {
      const c = this.card;
      if (c.feedRanks?.releases && c.latest_rank_at)
        return this.date(c.latest_rank_at) + " 更新";
      if (c.first_approved_at) return this.date(c.first_approved_at) + " 上架";
      return this.date(c.created_at) + " 创建";
    },
    // 列表文案是备注摘录，不能当成尚未收到的作品简介。
    summary() {
      return this.data?.description || "";
    },
    detailLabels() {
      if (this.card._r18) return [];
      // 待审稿只在有权限的详情中显示。普通卡面继续使用公开标签。
      if (!this.data?.pending_revision || !("creator_notes" in this.data)) return this.card.labels;
      const { tags } = CardListCopy.detailNotes(this.data);
      return catalogLabels(this.card.g, tags, this.data.name, new Set([this.card.user.toLowerCase()]));
    },
    authorNote() {
      if (!this.data?.creator_notes || this.card._r18) return null;
      const note = CardListCopy.authorNotes(this.data.creator_notes, this.data.name || this.card.name);
      const comparable = text => text.replace(/\s+/g, "");
      if (!note.text || comparable(note.text) === comparable(this.summary)) return null;
      return note;
    },
    longNote() {
      const text = this.authorNote?.text || "";
      return text.length > 72 || text.split("\n").length > 2;
    },
  },
  watch: {
    transferMode(mode) {
      this.$nextTick(() => {
        if (mode) this.$refs.transferPanel?.focus({ preventScroll: true });
        else {
          this.transferTrigger?.focus({ preventScroll: true });
          this.transferTrigger = null;
        }
      });
    },
    sections() {
      this.$nextTick(() => {
        this.watchSections();
        this.measureInk(false);
      });
    },
  },
  mounted() {
    this.onResize = () => {
      this.desktop = window.innerWidth > 820;
      this.$nextTick(() => this.measureInk(false));
    };
    addEventListener("resize", this.onResize);
    // 目录下划线先用样式里的那一条，动画放完再量位置，不在开场时强制排版。
    const ink = () => {
      if (!this.disposed) this.measureInk();
    };
    if (window.SquareMotion?.idle) window.SquareMotion.idle().then(ink);
    else this.$nextTick(ink);
    const saved = this.restore;
    if (saved) {
      this.expanded = !!saved.expanded;
      this.summaryOpen = !!saved.summaryOpen;
      this.notesOpen = !!saved.notesOpen;
      this.settingOpen = !!saved.settingOpen;
      this.view = saved.view || "简介";
    }
    const paused = pausedReaders.get(saved?.token);
    if (paused?.cardId === this.card.id) {
      pausedReaders.delete(saved.token);
      Object.assign(this, paused.state);
    }
    // 点击后直接开始读，在同一次封面过渡期间并行加载。
    if (!this.data) this.load();
    // 从别处返回时要立刻回到原来的位置，不等动画。
    if (saved || !window.SquareMotion?.idle) this.settled = true;
    else window.SquareMotion.idle().then(() => (this.settled = true));
    const surface = this.$refs.poster;
    if (surface) {
      const source = window.SquareMotion?.cover?.(this.card.id);
      // 复用用户刚点到的像素，不把临时授权地址带到下一张卡，也不再发一次缩略图请求。
      if (source?.complete && source.naturalWidth && !source.hasAttribute("data-cover-error") && !this.card._r18) {
        surface.width = source.naturalWidth;
        surface.height = source.naturalHeight;
        surface.getContext("2d")?.drawImage(source, 0, 0);
      }
    }
    // 开场白一打开就显示；模板和评论滑近了再载入（离屏幕还有一屏多就开始）。
    this.used = { ...this.used, 开场白: true, [this.view]: true };
    this.$nextTick(() => {
      if (this.$refs.scroll) this.$refs.scroll.scrollTop = saved?.top || 0;
      this.watchSections();
    });
  },
  beforeUnmount() {
    clearTimeout(this.jumpTimer);
    clearTimeout(this.doneTimer);
    this.detailRequest?.release();
    removeEventListener("resize", this.onResize);
    this.nearby?.disconnect();
    cancelAnimationFrame(this.spyFrame);
    this.disposed = true;
  },
  methods: {
    async openAction(action) {
      if (!this.moderationActions[action] || this.action || !this.data || this.pending || this.failed) return;
      this.action = action;
      this.modError = this.reason = "";
      this.heatForm = {
        views_count: this.metrics.views_count ?? 0,
        comment_heat_count: this.metrics.comment_heat_count ?? this.metrics.comment_count ?? 0,
        downloads_count: this.metrics.downloads_count ?? 0,
      };
      await this.$nextTick();
      this.$refs.modDialog?.showModal();
    },
    async confirmAction() {
      const action = this.action;
      if (!this.moderationActions[action] || this.modBusy || !this.data || this.disposed) return;
      const reason = this.reason.trim();
      if (action === "hold" && (!reason || Array.from(reason).length > 2000)) {
        this.modError = "请填写下架原因，最多 2000 字";
        return;
      }
      if (action === "heat" && Object.values(this.heatForm).some(n => !Number.isSafeInteger(n) || n < 0)) {
        this.modError = "请填写非负整数";
        return;
      }
      this.modError = "";
      this.modBusy = true;
      const id = this.card.id;
      const path = "/api/cards/" + encodeURIComponent(id);
      const request = this.admin ? SquareAPI.adminApi : SquareAPI.api;
      try {
        let message;
        if (action === "feature") {
          const result = await request(path + "/feature", {}, "PUT");
          for (const item of [this.card, this.data, this.metrics]) {
            item.is_featured = result.is_featured;
            item.featured = isFeaturedCard(item);
          }
          message = this.featured ? "已添加精选" : "已取消精选";
        } else if (action === "heat") {
          this.syncMetrics(await request(path + "/heat", this.heatForm, "PUT"));
          message = "热度已更新";
        } else if (action === "hold") {
          await request("/api/moderation/cards/" + encodeURIComponent(id) + "/hold", { action, reason }, "PUT");
          message = "已下架并通知作者，可在审核队列的下架记录中复核";
        } else if (action === "delete") {
          await request(path, undefined, "DELETE");
          message = "角色卡已删除";
        }
        this.$refs.modDialog?.close();
        this.$emit("moderated", action, id);
        this.$emit("notify", message);
      } catch (error) {
        this.modError = error.message || "操作失败，请稍后重试";
      } finally {
        this.modBusy = false;
      }
    },
    date(v) {
      return v
        ? new Date(v)
            .toLocaleDateString("zh-CN", {
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
              timeZone: "Asia/Shanghai",
            })
            .replaceAll("/", ".")
        : "";
    },
    bookmark() {
      const token = ++bookmarkId;
      if (pausedReaders.size >= 4)
        pausedReaders.delete(pausedReaders.keys().next().value);
      const state = { data: this.data };
      pausedReaders.set(token, { cardId: this.card.id, state });
      setTimeout(() => pausedReaders.delete(token), 120000);
      return {
        token,
        view: this.view,
        expanded: this.expanded,
        summaryOpen: this.summaryOpen,
        notesOpen: this.notesOpen,
        settingOpen: this.settingOpen,
        top: this.$refs.scroll.scrollTop,
      };
    },
    // 和原广场一样：无收益区作品、自己的作品、已经获取过的作品不扣次数；其他作品首次获取扣 1 次，
    // 次数用完先在这里说明，评论可以换次数。
    transferCost() {
      const card = this.data || this.card;
      if (card.review_status === "unreviewed") return "free";
      // 审核员下载不扣次数（服务端同样排除审核员），次数为 0 也照常下载。
      if (this.admin || this.user?.is_moderator) return "mod";
      if (this.user && (card.uploader_user_id ?? this.card.uploader_user_id) === this.user.id) return "own";
      if (this.data?.already_downloaded || this.card.already_downloaded) return "again";
      return "paid";
    },
    metricLabel(n) { return formatCardMetric(n); },
    // 只同步公开计数。浏览、下载等回执没带新热度时，用更新后的数字重算。
    syncMetrics(fields) {
      for (const item of [this.card, this.data?.metrics]) {
        if (!item) continue;
        for (const key of readerCountKeys) {
          if (!Number.isFinite(fields[key]) || fields[key] === item[key]) continue;
          item[key] = fields[key];
          if (key !== "comment_count") delete item.heat_score;
        }
        if (Number.isFinite(fields.heat_score)) item.heat_score = fields.heat_score;
      }
    },
    syncComments(total) {
      this.syncMetrics({ comment_count: total });
    },
    // 底栏只打开提示。连点或改点另一个入口都不能代替弹窗中的确认。
    transfer(mode, trigger) {
      if (this.transferMode || this.sending) return;
      clearTimeout(this.doneTimer);
      this.importProgress = null;
      this.transferTrigger = trigger;
      if (!this.user && !this.admin) this.transferMode = "login";
      else if (this.card.sample) this.transferMode = "sample";
      else if (this.transferCost() === "paid" && (this.user.download_credits ?? 0) <= 0)
        this.transferMode = "empty";
      else this.transferMode = mode;
    },
    async confirmTransfer() {
      if (this.sending || this.disposed) return;
      const mode = this.transferMode;
      if (mode === "login") {
        this.transferMode = "";
        this.$emit("studio", "login");
        return;
      }
      if (mode !== "download" && mode !== "import") return;
      if (!this.user && !this.admin) return (this.transferMode = "login");
      this.sending = true;
      let empty = false;
      const importing = mode === "import";
      // 换卡、关窗后 Vue 不再派发这个阅读器的事件，传输回执仍要更新广场。
      const setCredits = this.transferCredits;
      const notify = this.transferNotice;
      let confirmed = false;
      if (importing) {
        this.importProgress = { phase: "preparing", loaded: 0, total: 0 };
        this.$nextTick(() => this.$refs.transferPanel?.focus({ preventScroll: true }));
      }
      try {
        // 记账成功就允许免扣重试，即使最后一次额度用完后文件读取或导入失败。
        const receipt = await SquareAPI.transfer(this.card, importing, (r) => {
          confirmed = true;
          if (Number.isInteger(r.new_credits)) setCredits(r.new_credits);
          this.card.already_downloaded = true;
          if (this.data) this.data.already_downloaded = true;
          this.syncMetrics(r);
        }, this.admin, state => {
          if (!this.disposed) Object.assign(this.importProgress, state);
        });
        if (importing && !this.disposed) {
          this.importProgress.phase = "done";
          this.importProgress.name = receipt.imported_name;
          this.doneTimer = setTimeout(() => { this.importProgress = null; }, 1400);
          if (this.$refs?.transferPanel) return;
        }
        notify(
          importing
            ? "已将「" + (receipt.imported_name || this.card.name) + "」导入角色库"
            : receipt.previously_downloaded
              ? "已发起下载，请查看浏览器下载列表；本次不消耗下载次数"
              : "已发起下载，请查看浏览器下载列表",
        );
      } catch (e) {
        // 服务端说次数不足时（别的页面刚用掉了），把显示的次数归零，并说明怎么再拿次数。
        this.importProgress = null;
        if (/下载次数不足/.test(e.message)) {
          setCredits(0);
          empty = true;
          if (this.disposed) notify(e.message);
        } else if (!confirmed && e.code === "RPH_IMPORT_TIMEOUT" && this.user && !this.admin) {
          notify(e.message + "，请重新打开作品确认获取状态");
          // 只核对余额，避免后台重开作品或重复申请下载。
          const previous = this.user.download_credits;
          SquareAPI.api("/api/user/me").then(({ user }) => {
            if (user?.id === this.user.id && this.user.download_credits === previous && Number.isInteger(user.download_credits))
              setCredits(user.download_credits);
          }).catch(() => {});
        } else notify(e.message);
      } finally {
        this.transferMode = empty ? "empty" : "";
        this.sending = false;
      }
    },
    async load() {
      if (this.disposed || this.detailRequest) return;
      this.pending = true;
      this.failed = false;
      try {
        const priorFavorites = this.card.favorite_count;
        const priorFollowers = this.card.currentFollowerCount;
        const prior = readerCountKeys.map(key => this.card[key]);
        this.detailRequest = openDetail(this.card.id);
        const detail = await this.detailRequest.promise;
        if (this.disposed) return;
        // 列表和详情读同一个收藏数。请求期间刚点过收藏时，增删回执比详情更新。
        if (this.card.favorite_count === priorFavorites && Number.isInteger(detail.favorite_count))
          this.card.favorite_count = detail.favorite_count;
        if (this.card.currentFollowerCount === priorFollowers && Number.isInteger(detail.uploader_follower_count))
          this.card.currentFollowerCount = detail.uploader_follower_count;
        // 加载较慢时，评论和下载的回执可能先到，不能被旧详情覆盖。
        const recent = {};
        readerCountKeys.forEach((key, i) => {
          if (this.card[key] !== prior[i]) recent[key] = this.card[key];
        });
        this.data = detail;
        this.syncMetrics(detail.metrics || detail);
        this.syncMetrics(recent);
        this.failed = !!detail.previewUnavailable;
        this.$emit("seen", detail);
        if (Date.now() - lastMove.at < 30000) {
          const next = this.rows[this.position + lastMove.dir];
          setTimeout(() => !this.disposed && hintDetail(next?.id), 400);
        }
        if (!this.card.sample) {
          SquareAPI.api("/api/cards/" + this.card.id + "/view", {})
            .then((r) => {
              if (!this.disposed) this.syncMetrics(r);
            })
            .catch(() => {});
        }
      } catch (e) {
        this.failed = e.name !== "AbortError";
      } finally {
        this.detailRequest = null;
        if (this.disposed) return;
        this.pending = false;
        if (this.restore?.top) this.restorePosition();
        this.$nextTick(() => this.measureInk(false));
      }
    },
    // The underline glides to the chosen tab instead of jumping.
    measureInk(live = true) {
      const tabs = this.$refs.tabs;
      const on = tabs?.querySelector("[aria-current]");
      if (!on) return;
      // 还在用按钮自带的下划线，不用量；等动画放完那一次再量。
      if (!live && !tabs.classList.contains("ink-live")) return;
      tabs.style.setProperty("--ink-x", on.offsetLeft + "px");
      tabs.style.setProperty("--ink-w", on.offsetWidth + "px");
      if (live) tabs.classList.add("ink-live");
    },
    restorePosition() {
      this.$nextTick(() => {
        if (this.$refs.scroll && !this.detached)
          this.$refs.scroll.scrollTop = this.restore.top;
      });
    },
    sectionEl(name) {
      return this.$refs.content?.querySelector('[data-sec="' + name + '"]') || null;
    },
    // 目录跳到对应的那一段（目录条吸在顶上，留出它的高度）。
    select(view) {
      const scroll = this.$refs.scroll;
      this.detached = true;
      this.used = { ...this.used, [view]: true };
      this.view = view;
      this.$nextTick(() => {
        this.measureInk();
        const el = this.sectionEl(view);
        if (!scroll || !el) return;
        const offset = this.$refs.tabs?.offsetHeight || 0;
        const top = el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - offset + 1;
        this.jumping = view;
        this.jumpTarget = view;
        scroll.scrollTo({ top: Math.max(0, top), behavior: window.SquareMotion?.calm?.matches ? "auto" : "smooth" });
        clearTimeout(this.jumpTimer);
        this.jumpTimer = setTimeout(() => (this.jumping = ""), 700);
      });
    },
    // 滑动时目录跟着点亮当前读到的那一段。
    spy() {
      if (this.spyFrame) return;
      this.spyFrame = requestAnimationFrame(() => {
        this.spyFrame = 0;
        const scroll = this.$refs.scroll;
        if (!scroll || this.jumping) return;
        const top = scroll.getBoundingClientRect().top + (this.$refs.tabs?.offsetHeight || 0);
        const line = top + 24;
        let current = this.sections[0];
        for (const name of this.sections) {
          const el = this.sectionEl(name);
          if (el && el.getBoundingClientRect().top <= line) current = name;
        }
        // 短模板和评论可能共用同一个最底落点。模板量出高度后，保留刚点的章节。
        if (scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 4) {
          if (this.jumpTarget === this.view && this.sectionEl(this.view)?.getBoundingClientRect().top >= top - 2) return;
          current = this.sections.at(-1);
        }
        this.jumpTarget = null;
        if (current !== this.view) {
          this.view = current;
          this.$nextTick(() => this.measureInk());
        }
      });
    },
    watchSections() {
      const scroll = this.$refs.scroll;
      if (!scroll || typeof IntersectionObserver !== "function") {
        this.used = { ...this.used, 模板: true, 评论: true };
        return;
      }
      this.nearby?.disconnect();
      this.nearby = new IntersectionObserver(
        (entries) => {
          for (const e of entries)
            if (e.isIntersecting && !this.used[e.target.dataset.sec])
              this.used = { ...this.used, [e.target.dataset.sec]: true };
        },
        { root: scroll, rootMargin: "0px 0px 900px 0px" },
      );
      for (const name of ["模板", "评论"]) {
        const el = this.sectionEl(name);
        if (el) this.nearby.observe(el);
      }
    },
    start(e) {
      this.detached = true;
      this.drag = e.touches.length === 1 && !ownsHorizontalInput(e) ? e.touches[0] : null;
    },
    guardArrows(e) {
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && ownsHorizontalInput(e))
        e.stopPropagation();
    },
    end(e) {
      if (!this.drag) return;
      const dx = e.changedTouches[0].clientX - this.drag.clientX,
        dy = e.changedTouches[0].clientY - this.drag.clientY;
      this.drag = null;
      if (Math.abs(dx) > 62 && Math.abs(dx) > Math.abs(dy) * 1.75)
        this.move(dx < 0 ? 1 : -1);
    },
    move(dir) {
      const row = this.rows[this.position + dir];
      if (!row) return;
      lastMove = { dir, at: Date.now() };
      this.$emit("change", row);
    },
    async copy() {
      try {
        await navigator.clipboard.writeText(
          location.origin + "/card/" + encodeURIComponent(this.card.id),
        );
        this.$emit("notify", "已复制作品链接");
      } catch {
        this.$emit("notify", "请从浏览器地址栏复制链接");
      }
    },
    unzoom() {
      this.zoom = false;
      this.large = false;
      this.$nextTick(() => this.$refs.art?.focus({ preventScroll: true }));
    },
    expandImage() {
      this.zoom = true;
      this.$nextTick(() => this.$refs.exitZoom?.focus({ preventScroll: true }));
    },
  },
  template: `
<div class="rd" :class="{plain:!prefs.images}" :data-view="view" @keydown.esc="zoom&&$event.preventDefault();zoom&&unzoom()">
  <div class="rd-layout" :inert="zoom">
    <div class="rd-top">
      <button class="rd-icon rd-return" @click="depth?$emit('previous'):$emit('dismiss')" :title="depth?'返回上一部作品':'返回上一级'" :aria-label="depth?'返回上一部作品':'返回上一级'"><ico n="ArrowLeft"/></button>
      <template v-if="!desktop">${readerByline}</template>
      <button class="rd-icon rd-copy" aria-label="复制作品链接" title="复制作品链接" @click="copy"><ico n="Link2"/></button>
      <button class="rd-icon rd-close" :class="{nested:depth}" aria-label="关闭作品详情" title="关闭作品详情" @click="$emit('dismiss')"><ico n="X"/></button>
    </div>
    <div class="rd-flow" ref="scroll" tabindex="0" aria-label="作品正文" @scroll.passive="spy" @wheel.passive="detached=true" @touchstart.passive="start" @touchend.passive="end" @touchcancel="drag=null" @keydown="guardArrows">
      <div class="rd-hero">
        <div class="rd-visual" v-if="prefs.images">
          <button class="rd-art" ref="art" aria-label="放大封面" title="放大封面" @click="expandImage">
            <canvas v-if="!coverLoaded" ref="poster" aria-hidden="true" class="rd-poster"></canvas>
            <img v-cover="$cover(card)" class="rd-print" :alt="card.name" @load="coverLoaded=true">
            <span class="rd-full"><ico n="Maximize2"/></span>
          </button>
          <span v-if="desktop&&(card.worldbook_entry_count||card.ui_template_variable_count)" class="rd-cover-facts">
            <span v-if="card.worldbook_entry_count"><b>{{card.worldbook_entry_count}}</b> 世界书</span>
            <span v-if="card.ui_template_variable_count"><b>{{card.ui_template_variable_count}}</b> 变量</span>
          </span>
          <span class="rd-count">{{source}}<template v-if="rows.length>1">　{{position+1}} / {{rows.length}}</template></span>
        </div>
        <div v-if="rows.length>1" class="rd-strip">
          <button class="rd-prev rd-icon" @click="move(-1)" :disabled="position===0" title="上一张卡" aria-label="上一张卡"><ico n="ChevronLeft"/></button>
          <div v-if="prefs.images" class="rd-thumbs">
            <button v-for="r in strip" :key="r.id" :title="r.name" :aria-label="'查看 '+r.name" :aria-current="r.id===card.id?'true':null" @click="r.id!==card.id&&$emit('change',r)"><img v-cover="$cover(r,240)" loading="lazy" decoding="async" alt=""></button>
          </div>
          <span v-else>{{source}} · {{position+1}} / {{rows.length}}</span>
          <span v-if="prefs.images" class="rd-pos">{{position+1}} / {{rows.length}}</span>
          <button class="rd-next rd-icon" @click="move(1)" :disabled="position===rows.length-1" title="下一张卡" aria-label="下一张卡"><ico n="ChevronRight"/></button>
        </div>
        <div class="rd-info" ref="info">
          <h2 id="panel-title">{{card.name}}</h2>
          <div class="rd-metrics">
            <time>{{dateLabel}}</time>
            <span v-for="[icon,label,n] in visibleStats" :key="icon" :class="{'wx-heat':icon==='Flame'}" :title="label+' '+n" :aria-label="label+' '+n"><ico :n="icon"/>{{metricLabel(n)}}</span>
          </div>
          <div v-if="detailLabels.length || featured" class="rd-keywords">
            <span v-if="featured" class="wx-featured">精选</span>
            <button v-for="tag in (desktop && expanded ? detailLabels : detailLabels.slice(0,desktop?12:4))" :key="tag" @click="$emit(tag===card.g?'channel':'tag',tag)">{{tag}}</button>
            <button v-if="detailLabels.length>(desktop?12:4)" class="rd-expand" :aria-label="expanded?'收起标签':'展开其余标签'" @click="expanded=!expanded" :aria-expanded="expanded">{{expanded?'收起':'+'+(detailLabels.length-(desktop?12:4))}}<ico :n="expanded?'ChevronUp':'ChevronDown'"/></button>
          </div>
          <div v-if="desktop" class="rd-byline">${readerByline}</div>
        </div>
      </div>
      <div v-if="!desktop && expanded && detailLabels.length>4" class="rd-keywords rd-more-tags">
        <button v-for="tag in detailLabels.slice(4)" :key="tag" @click="$emit('tag',tag)">{{tag}}</button>
      </div>
      <div v-if="moderationActions.delete" class="rd-moderation" role="group" aria-label="作品管理">
        <strong><ico n="ShieldCheck"/>{{ admin ? '管理员' : '审核员' }}</strong>
        <button v-for="(label,key) in moderationActions" :key="key" type="button"
          :class="{'rd-danger':key==='delete'}" :disabled="!data || pending || failed || !!action"
          @click="openAction(key)">{{label}}</button>
      </div>
      <div class="rd-tabs" role="navigation" aria-label="详情目录" ref="tabs">
        <button v-for="name in sections" :aria-current="name===view?'true':null" @click="select(name)">
          {{desktop&&name==='模板'?'UI 模板':name}}<small v-if="name==='评论'&&metrics.comment_count">{{metrics.comment_count}}</small>
        </button>
        <i class="rd-ink" aria-hidden="true"></i>
      </div>
      <div class="rd-content" ref="content">
        <p v-if="(data||card).review_status==='unreviewed'" class="rd-free"><ico n="Gift"/><span>无收益区的作品只查过安全，广场不对质量作保证。下载不花次数。</span></p>
        <p v-if="mine&&data?.pending_revision" class="rd-revision" :class="data.pending_revision.status" role="status">
          <ico :n="data.pending_revision.status==='pending'?'Clock3':'CornerUpLeft'"/>
          <span v-if="data.pending_revision.status==='pending'">你看到的是待审的新版。审核期间，广场上的其他人看到的仍是现在公开的版本，过审后自动替换。</span>
          <span v-else>新版被退回：{{data.pending_revision.rejection_reason}}。广场上仍是现在公开的版本。</span>
          <button v-if="data.pending_revision.status==='rejected'" @click="$emit('studio','card',card.id,'edit')">去修改</button>
        </p>
        <section class="rd-sec rd-intro" data-sec="简介" aria-label="简介">
          <div v-if="!data && !failed" class="rd-wait" role="status" aria-label="正在读取作品介绍"><i></i><i></i><i></i></div>
          <template v-if="data">
            <div v-if="authorNote" class="rd-letter">
              <div class="rd-letter-title">
                <ico n="PenLine"/>作者备注
                <button v-if="longNote" :aria-expanded="notesOpen" @click="notesOpen=!notesOpen">
                  {{notesOpen?'收起':'展开全部'}}<ico :n="notesOpen?'ChevronUp':'ChevronDown'"/>
                </button>
              </div>
              <p v-if="notesOpen || !longNote">{{authorNote.text}}</p>
              <p v-else class="rd-note-short"><strong v-if="authorNote.update">{{authorNote.update.version || '更新'}}</strong>{{authorNote.update?.text || authorNote.text}}</p>
            </div>
            <div v-if="summary" class="rd-description">
              <div v-if="introBlocks && !settled" class="rd-slot" aria-hidden="true"></div>
              <square-frame v-else-if="introBlocks" :intro="introBlocks" @escape="$emit('dismiss')"></square-frame>
              <template v-else>
                <div class="rd-prose rd-summary" :class="{clamped:longSummary&&!summaryOpen}" v-html="summaryHtml"></div>
                <button v-if="longSummary" class="rd-unfold" @click="summaryOpen=!summaryOpen" :aria-expanded="summaryOpen">{{summaryOpen?'收起简介':'展开全部简介'}}<ico :n="summaryOpen?'ChevronUp':'ChevronDown'"/></button>
              </template>
            </div>
            <p v-else-if="!authorNote" class="rd-status">暂无作品简介</p>
          </template>
        </section>
        <section v-if="hasOpening" class="rd-sec rd-open-sec" data-sec="开场白" aria-label="开场白">
          <h3>开场白<small v-if="interactiveOpening">可以直接点，不会发消息</small></h3>
          <square-frame v-if="settled&&data&&!data.previewUnavailable" :display="data._display" mode="opening" @escape="$emit('dismiss')"></square-frame>
          <div v-else-if="pending||!data||!settled" class="rd-slot" role="status">正在读取开场白…</div>
        </section>
        <section class="rd-sec rd-setting" data-sec="设定" aria-label="设定">
          <h3>角色设定</h3>
          <template v-if="data?.personality">
            <div class="rd-prose rd-summary" :class="{clamped:longSetting&&!settingOpen}" v-html="settingHtml"></div>
            <button v-if="longSetting" class="rd-unfold" @click="settingOpen=!settingOpen" :aria-expanded="settingOpen">{{settingOpen?'收起设定':'展开全部设定'}}<ico :n="settingOpen?'ChevronUp':'ChevronDown'"/></button>
          </template>
          <p class="rd-status" v-else-if="!pending&&!failed">暂无公开的角色设定。</p>
          <dl class="rd-scale">
            <div v-for="s in scaleStats" :key="s.label" :class="{empty:!s.value}">
              <dt>{{s.label}}</dt>
              <dd><b>{{Number(s.value).toLocaleString()}}</b></dd>
              <dd v-if="s.share!=null" class="rd-meter" :style="{'--share':s.share}" :title="'多于 '+Math.round(s.share*100)+'% 的广场作品'"><i></i><small>多于 {{Math.round(s.share*100)}}% 的作品</small></dd>
            </div>
          </dl>
          <dl class="rd-details">
            <template v-if="data?.templates.length"><dt>模板名称</dt><dd>{{data.templates.join('、')}}</dd></template>
            <dt>首次发布</dt><dd>{{date(card.first_approved_at||card.created_at)}}</dd>
            <template v-if="card.feedRanks?.releases"><dt>最近换卡</dt><dd>{{date(card.latest_rank_at)}}</dd></template>
          </dl>
          <button v-if="!card.sample" class="rd-load" @click="$emit('studio','card',card.id,'tip')">更多操作与打赏 <ico n="ChevronRight"/></button>
        </section>
        <section v-if="hasTemplates" class="rd-sec rd-ui" data-sec="模板" aria-label="UI 模板">
          <h3>UI 模板<small v-if="data?.templates.length>1">{{data.templates.length}} 个，可在预览里切换</small></h3>
          <square-frame v-if="settled&&used['模板']&&data&&!data.previewUnavailable" :display="data._display" mode="templates" @escape="$emit('dismiss')"></square-frame>
          <div v-else class="rd-slot" role="status">{{data?.previewUnavailable?'这张卡的模板预览暂不可用':'滑到这里就载入模板预览…'}}</div>
        </section>
        <section class="rd-sec rd-talk-sec" data-sec="评论" aria-label="评论">
          <h3>评论<small v-if="metrics.comment_count">{{metrics.comment_count}} 条</small></h3>
          <square-discussion v-if="used['评论']" :card="card" :user="user" :admin="admin" @studio="(a)=>$emit('studio',a)" @author="c=>$emit('author',c)" @notify="s=>$emit('notify',s)" @credits="n=>$emit('credits',n)" @total="syncComments" @metrics="syncMetrics"></square-discussion>
          <div v-else class="rd-slot" role="status">评论马上就来…</div>
        </section>
        <p class="rd-status" v-if="pending&&data" role="status">正在读取作品详情…</p>
        <button class="rd-load" v-if="failed" @click="load">{{card.sample?'公开预览暂不可用，点此重试':'完整内容暂不可用，点此重试'}}<ico n="RefreshCw"/></button>
        <section v-if="similar.length" class="rd-sec rd-more rd-similar">
          <h3>相似推荐</h3>
          <div :class="{solo:similar.length===1}">
            <square-work v-for="x in similar" :key="x.card.id" :card="x.card" :reason="x.why"
              :images="prefs.images" :summary="prefs.summary" :thumb="240" :layout="similar.length===1?'row':'poster'"
              @author="$emit('author',$event)" @tag="$emit('tag',$event)" @channel="$emit('channel',$event)"
              @detail="$emit('more',x.card,similar.map(s=>s.card),'相似推荐')"></square-work>
          </div>
        </section>
      </div>
    </div>
    <div class="rd-bottom">
      <button class="rd-save" :title="user?'账号收藏':'本机收藏'" :class="{chosen:saved}" @click="$emit('save',card)"><ico :n="saved?'BookmarkCheck':'Bookmark'"/><span>{{saved?'已收藏':'收藏'}}</span><span v-if="desktop&&card.favorite_count">{{metricLabel(card.favorite_count)}}</span></button>
      <template v-if="host.origin!==null">
        <button @click="transfer('download',$event.currentTarget)" :disabled="!!transferMode" class="wx-download rd-quiet" title="下载 PNG" aria-label="下载 PNG"><ico n="Download"/></button>
        <button class="wx-import rd-get" @click="transfer('import',$event.currentTarget)" :disabled="!!transferMode"><ico n="Import"/>导入 RP-Hub</button>
      </template>
      <button v-else @click="transfer('download',$event.currentTarget)" :disabled="!!transferMode" class="wx-download rd-get"><ico n="Download"/>下载角色卡</button>
      <div v-if="importProgress" class="wx-transfer wx-import-progress" ref="transferPanel" tabindex="-1">
        <card-transfer-progress :state="importProgress" :name="importProgress.name||card.name">
          <template #art><img v-if="prefs.images" v-cover="$cover(card,240)" alt="" decoding="async" class="rph-meter-art"></template>
        </card-transfer-progress>
      </div>
      <div class="wx-transfer" v-else-if="transferMode" ref="transferPanel" tabindex="-1" role="alertdialog" aria-label="确认获取角色卡">
        <b>{{transferMode==='login'?'登录后下载':transferMode==='empty'?'下载次数不足':transferMode==='sample'?'预览里没有这张卡的文件':transferMode==='download'?'下载角色卡':'导入 RP-Hub'}}</b>
        <p>{{card.name}}</p>
        <small v-if="transferMode==='login'">下载和导入都要先登录。注册送 2 次下载机会；登录后每条 5 字以上的评论可换 2 次，每天最多 3 次。</small>
        <small v-else-if="transferMode==='sample'">本机预览为了好看，放了一些线上作品的介绍，但没有它们的卡片文件。正式站上同一个按钮会直接下载或导入。想试完整流程，可以用「我的空间 → 体验互动开场与导入」里的演示卡。</small>
        <small v-else-if="transferMode==='empty'">你的下载次数用完了。在已过审作品下发评论（5 字以上）每条可得 2 次，每天最多 3 次；作品过审另得 3 次。</small>
        <small v-else>{{({free:'无收益区作品，下载不花次数',own:'这是你自己的作品，不消耗次数',mod:'审核员下载不消耗次数',again:'已获取过，重复下载不扣次数',paid:'首次获取会消耗 1 次下载次数，你现在还有 '+(user?.download_credits??0)+' 次'})[transferCost()]}}</small>
        <div>
          <button @click="transferMode=''" :disabled="sending">{{transferMode==='empty'||transferMode==='sample'?'知道了':'取消'}}</button>
          <button v-if="transferMode==='sample'" class="primary" @click="transferMode='';$emit('example')">去试演示卡</button>
          <button v-else-if="transferMode!=='empty'" class="primary" @click="confirmTransfer" :disabled="sending">{{sending?'处理中…':transferMode==='login'?'去登录':'确认'}}</button>
          <button v-else class="primary" @click="transferMode='';select('评论')">去评论</button>
        </div>
      </div>
    </div>
  </div>
  <dialog v-if="action" ref="modDialog" class="rd-confirm" aria-labelledby="rd-confirm-title"
    @keydown.stop @click.stop @cancel="modBusy && $event.preventDefault()" @close="action=''">
    <form @submit.prevent="confirmAction">
      <h3 id="rd-confirm-title">{{moderationActions[action] || '权限已变更'}}</h3>
      <p>「{{card.name}}」</p>
      <template v-if="action==='hold'">
        <label>下架原因，作者会收到通知
          <textarea v-model="reason" autofocus required rows="4" placeholder="请写明需要修改的地方，最多 2000 字"></textarea>
        </label>
      </template>
      <template v-else-if="action==='heat'">
        <label v-for="(label,key) in {views_count:'浏览量',comment_heat_count:'计入热度的评论数',downloads_count:'下载量'}" :key="key">
          {{label}}<input v-model.number="heatForm[key]" type="number" inputmode="numeric" required min="0" step="1">
        </label>
        <small>调整计数只影响热度，实际评论条数不变。</small>
      </template>
      <p v-else-if="action==='delete'" class="rd-danger">删除整张卡及其关联数据，无法恢复。需要作者修改时，请用下架。</p>
      <p v-else-if="action==='feature'">{{featured?'取消后，这部作品将退出精选。':'确认将这部作品加入广场精选？'}}</p>
      <p v-if="modError" role="alert" class="rd-danger">{{modError}}</p>
      <footer>
        <button type="button" :autofocus="action!=='hold'" :disabled="modBusy" @click="$refs.modDialog.close()">取消</button>
        <button type="submit" class="primary" :class="{'rd-destructive':action==='delete'}" :disabled="modBusy || !moderationActions[action]">{{modBusy?'处理中…':action==='delete'?'确认删除':action==='heat'?'保存热度':action==='hold'?'下架并通知作者':moderationActions[action]}}</button>
      </footer>
    </form>
  </dialog>
  <div v-if="zoom" class="rd-zoom" role="group" aria-label="封面大图">
    <button @click="large=!large" :class="{large}" aria-label="切换缩放"><img v-cover="$cover(card)" :alt="card.name"></button>
    <button ref="exitZoom" class="rd-icon" title="关闭大图" aria-label="关闭大图" @click="unzoom"><ico n="X"/></button>
  </div>
</div>`,
};
