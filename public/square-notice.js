// R18 按账号显示、新公告自动弹出、消息铃铛。三样都照原广场的规则，和工作台共用记录：
// 年龄确认存在 r18_confirmed（记账号 id），公告看过的版本存在 rph_announcement_seen_version
// 或 rph_release_notice_seen_version，消息的已读位置存在服务端。
const SquareR18 = (() => {
  const key = "r18_confirmed";
  const cover = "/r18-cover.svg?v=1";
  function viewer() {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }
  function remember(id) {
    try {
      localStorage.setItem(key, String(id));
    } catch {}
  }
  // 没确认年龄之前，R18 作品不载入封面，标题和简介也先遮住。
  function lock(c) {
    if (!c?.is_r18 || c._r18) return;
    c._r18 = { cover: c.cover, name: c.name, text: c.text };
    c.cover = cover;
    c.name = "R18 作品";
    c.text = "确认已满 18 岁后显示";
  }
  function unlock(c) {
    if (!c?._r18) return;
    Object.assign(c, c._r18);
    c._r18 = null;
  }
  return { viewer, remember, lock, unlock, cover };
})();

const noticeMixin = (() => {
  const ACTIONS = {
    card_new: "发布了新角色卡",
    card_update: "更新了角色卡",
    follow: "关注了你",
    reply: "回复了你在",
    tip: "打赏了你 ",
  };
  const announcementKey = "rph_announcement_seen_version";
  const releaseKey = "rph_release_notice_seen_version";
  const read = (k) => {
    try {
      return localStorage.getItem(k) || "";
    } catch {
      return "";
    }
  };
  return {
    data: () => ({
      r18Viewer: SquareR18.viewer(),
      r18Card: null,
      signingOut: false,
      logoutError: "",
      notice: { title: "", content: "", version: "", key: "", countdown: 0 },
      noticeShown: false,
      inbox: { items: [], unread: 0, busy: false },
      // 审核员：待审角色卡和 UI 模板各有几件（null 表示还没取到）。
      review: { cards: null, templates: null },
      rulesHtml: "",
    }),
    computed: {
      moderator() {
        return !!this.admin || (!!this.user && Number(this.user.is_moderator || 0) === 1);
      },
      reviewTotal() {
        const { cards, templates } = this.review;
        return cards == null || templates == null ? null : cards + templates;
      },
      // 「我的空间」里的入口按身份给：作者有作品管理和收益，玩家没有；访客只留不用登录的。
      hubEntries() {
        const common = [
          ["messages", "Bell", "消息通知"],
          ["settings", "UserRoundCog", "账号设置"],
          ["blocks", "Shield", "屏蔽管理"],
          ["tags", "Tags", "标签库"],
          ["announcement", "Megaphone", "广场公告"],
          ["rules", "BookOpenCheck", "推荐规则"],
          ["templates", "PanelsTopLeft", "UI 模板"],
          ["overview", "LayoutDashboard", "工作台"],
        ];
        if (this.user) common.push(["logout", "LogOut", "退出账号"]);
        const earnings = ["earnings", "Wallet", "作者收益"];
        const author = [
          ["my-page", "BookUser", "我的作者主页"],
          ["mine", "FolderOpen", "管理作品"],
          ["upload", "CloudUpload", "投稿作品"],
          ["template-upload", "FileCode2", "发布模板"],
          earnings,
        ];
        const desk = this.moderator ? [["reviews", "ShieldCheck", "审核队列"]] : [];
        if (this.admin) desk.push(["admin-console", "LayoutDashboard", "管理后台"]);
        if (this.role === "author") return [...desk, ...author, ...common];
        // 收益记录可能在最后一件作品下架或删除后仍然存在，审核员也要能直达。
        if (this.canViewEarnings) return [...desk, earnings, ...common];
        if (this.role === "guest")
          return [...desk, ...common.filter(([k]) => !["messages", "settings", "overview"].includes(k))];
        return [...desk, ...common];
      },
      canViewEarnings() {
        const u = this.user;
        return !!u && (this.role === "author" || this.moderator || this.myWorksError ||
          u.has_earnings_history || !!u.newapi_user_id || Number(u.newapi_redeemed_cookies) > 0 ||
          Number(u.newapi_penalty_cookies) > 0);
      },
      roleName() {
        if (this.admin) return "管理员";
        if (this.moderator) return "审核员";
        return { author: "作者", player: "玩家" }[this.role] || "";
      },
      r18ok() {
        return !!this.user && this.r18Viewer === String(this.user.id);
      },
      noticeHtml() {
        const source = String(this.notice.content || "").trim();
        if (!source || !window.marked || !window.DOMPurify) return "";
        // 和工作台一样单个换行也算换行。
        const html = DOMPurify.sanitize(marked.parse(source, { breaks: true }), {
          ALLOWED_TAGS: ["p", "br", "strong", "em", "u", "s", "a", "ul", "ol", "li", "blockquote", "code", "pre", "h1", "h2", "h3", "h4", "hr", "span"],
          ALLOWED_ATTR: ["href", "target", "rel", "class"],
          FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button"],
          FORBID_ATTR: ["style", "onclick", "onerror", "onload"],
        });
        const doc = new DOMParser().parseFromString(html, "text/html");
        doc.querySelectorAll("a[href]").forEach(window.ForumLinks.prepare);
        return doc.body.innerHTML;
      },
    },
    watch: {
      // 确认年龄或换了账号，已装好的作品一起揭开或遮上。
      r18ok(ok) {
        for (const c of this.cards) ok ? SquareR18.unlock(c) : SquareR18.lock(c);
      },
    },
    methods: {
      askLogout() {
        if (!this.user || this.signingOut || !SquareAPI.ensureAccount()) return;
        this.logoutError = "";
        this.$refs.logout.showModal();
      },
      cancelLogout() {
        if (!this.signingOut) this.$refs.logout.close();
      },
      async confirmLogout() {
        if (!this.user || !this.$refs.logout.open || this.signingOut) return;
        this.signingOut = true;
        this.logoutError = "";
        try {
          if (await SquareAPI.logout()) {
            this.user = null;
            this.r18Viewer = "";
            this.$refs.logout.close();
          }
        } catch {
          this.logoutError = "退出失败，请重试";
        } finally {
          this.signingOut = false;
        }
      },
      // 打开 R18 作品前：访客去登录，已登录但没确认过年龄的先看提示。
      needsR18(c) {
        return !!(c?.is_r18 && !this.r18ok);
      },
      askR18(c, then) {
        this.r18Card = { id: c.id, then };
        this.$refs.r18?.showModal();
      },
      confirmR18() {
        if (!this.user) return this.studio("login");
        SquareR18.remember(this.user.id);
        this.r18Viewer = String(this.user.id);
        const next = this.r18Card?.then;
        this.$refs.r18?.close();
        this.r18Card = null;
        next?.();
      },
      // 公告：服务端开着、这个版本没确认过，就在没有别的弹窗时弹出来。
      async checkNotice(force = false) {
        const s = await SquareAPI.api("/api/settings").catch(() => null);
        if (!s) return;
        this.tipsEnabled = !!s.tips_enabled;
        const release = s.release_notice;
        const next = {
          title: release?.title || s.announcement_title || "网站公告",
          content: release?.content || s.announcement_content || "",
          version: release?.version || s.announcement_version || "",
          key: release ? releaseKey : announcementKey,
          enabled: release ? true : s.announcement_enabled === "true",
        };
        if (!next.enabled || !next.content || !next.version) {
          if (force) this.notify("暂时没有新公告");
          return;
        }
        this.ackNotice ||= {};
        const seen = read(next.key) === next.version || this.ackNotice[next.key] === next.version;
        if (!force && seen) return;
        if (this.noticeShown) return;
        // 导览、作品详情、别的面板开着的时候先不打扰，下一轮再看。
        if (!force && (this.panel?.open || document.querySelector(".ob") || this.$refs.r18?.open)) return;
        Object.assign(this.notice, next, { countdown: 0 });
        this.noticeShown = true;
        this.$refs.notice?.showModal();
        // 和原广场一样：按钮先停一下，免得顺手点掉。
        if (!seen) {
          this.notice.countdown = 3;
          clearInterval(this.noticeTimer);
          this.noticeTimer = setInterval(() => {
            this.notice.countdown = Math.max(0, this.notice.countdown - 1);
            if (!this.notice.countdown) clearInterval(this.noticeTimer);
          }, 100);
        }
      },
      closeNotice() {
        if (this.notice.countdown > 0) return;
        try {
          localStorage.setItem(this.notice.key, this.notice.version);
        } catch {}
        this.ackNotice ||= {};
        this.ackNotice[this.notice.key] = this.notice.version;
        this.noticeShown = false;
        if (this.$refs.notice?.open) this.$refs.notice.close();
      },
      // 下载、评论之后服务端给的最新下载次数。
      setCredits(n) {
        if (this.user && Number.isInteger(n)) this.user.download_credits = n;
      },
      // 我的空间里的入口：消息、公告、自己的作品页在广场里打开，其余去工作台。
      hubEntry(k) {
        if (k === "logout") return this.askLogout();
        if (k === "admin-console" && this.admin) return location.assign("/admin");
        if (k === "messages" && this.user) return this.openInbox();
        if (k === "announcement") {
          if (this.panel?.open) this.panel.close();
          return this.checkNotice(true);
        }
        if (k === "rules") return this.openRules();
        if (k === "my-page") {
          if (!this.user) return this.studio("login");
          return this.route("探索", { writer: { id: this.user.id, user: this.user.username } });
        }
        this.studio(k);
      },
      // 推荐规则在广场里看：正文取自 recommendation-rules.html，和工作台的规则弹窗是同一份。
      async openRules(options) {
        this.open("推荐规则", options);
        if (this.rulesHtml) return;
        const html = await fetch("/recommendation-rules.html").then((r) => r.text()).catch(() => "");
        const m = html.match(/<article>[\s\S]*?<\/article>/);
        this.rulesHtml = m ? m[0] : "<p>规则暂时读不到，请稍后再试。</p>";
      },
      // 审核员的待审数：和工作台审核队列用同一个接口（审核员带 mine=1 拿到的就是待审）。
      async loadReviewCount() {
        if (!this.moderator) return;
        const version = this.reviewRequest = (this.reviewRequest || 0) + 1;
        const count = (path) =>
          SquareAPI.page(path, undefined, this.admin)
            .then((r) => r.total)
            .catch(() => null);
        const [cards, templates] = await Promise.all([
          count("/api/cards?mine=1&zone=reviewed&view=list&limit=1&count_only=1"),
          count("/api/ui-templates?mine=1&limit=1&count_only=1"),
        ]);
        if (this.moderator && version === this.reviewRequest) this.review = { cards, templates };
      },
      async loadInbox() {
        this.loadReviewCount();
        if (!this.user) return;
        const data = await SquareAPI.api("/api/notifications").catch(() => null);
        if (!data) return;
        this.inbox.items = data.items || [];
        this.inbox.unread = Number(data.unread) || 0;
      },
      // 打开就算读过；没读的那几条在这次打开期间仍然标出来。
      async openInbox(options) {
        if (!this.user) return this.studio("login");
        this.open("消息", options);
        this.inbox.busy = true;
        await this.loadInbox();
        this.inbox.busy = false;
        if (this.modal !== "消息" || !this.inbox.unread) return;
        this.inbox.unread = 0;
        SquareAPI.api("/api/notifications/read", {}).catch(() => {});
      },
      messageAction(item) {
        return ACTIONS[item.type] || "";
      },
      messageTime(value) {
        const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60000);
        if (minutes < 1) return "刚刚";
        if (minutes < 60) return minutes + " 分钟前";
        if (minutes < 1440) return Math.floor(minutes / 60) + " 小时前";
        if (minutes < 10080) return Math.floor(minutes / 1440) + " 天前";
        const d = new Date(value);
        return d.getMonth() + 1 + "月" + d.getDate() + "日";
      },
      messageGo(item) {
        if (item.type === "card_hold") return item.card_id ? "查看下架原因" : "";
        if (item.type === "card_approval_note") return item.card_id ? "查看审核建议" : "";
        if (item.type === "reply" && (item.card_id || item.template_id)) return "查看评论";
        if (item.card_id) return "查看作品";
        return item.actor?.id ? "进入 " + item.actor.username + " 的主页" : "";
      },
      async openMessage(item) {
        if (!this.messageGo(item)) return;
        if (item.type === "card_hold" || item.type === "card_approval_note")
          return this.studio("card", item.card_id);
        if (item.template_id && !item.card_id)
          return this.studio("template", item.template_id, item.type === "reply" ? "comments" : "");
        if (item.card_id) return this.openCardById(item.card_id, item.type === "reply");
        if (item.actor?.id)
          this.route("探索", { writer: { id: item.actor.id, user: item.actor.username } });
      },
      async openCardById(id, comments = false) {
        const version = this.navigationVersion;
        await this.ensureCards([id]);
        if (version !== this.navigationVersion || this.modal !== "消息" || !this.panel?.open) return;
        const c = this.byId.get(id);
        if (!c) return this.notify("这部作品暂不可用");
        if (this.panel?.open) this.panel.close();
        await this.$nextTick();
        await this.readGroup(c, [c], "消息");
        if (!comments) return;
        const reader = this.$refs.reader;
        // 只定位这一次打开的卡。用户已接手滚动时，不再拉回评论。
        setTimeout(() => {
          if (this.detailOpen && this.item?.id === id && reader === this.$refs.reader && !reader?.detached)
            reader?.select?.("评论");
        }, 420);
      },
      // 公告每分钟看一次，消息每分钟刷一次未读数。页面在后台时不查。
      startNotices() {
        this.checkNotice();
        this.loadInbox();
        setInterval(() => {
          if (document.hidden) return;
          this.checkNotice();
          this.loadInbox();
        }, 60000);
        document.addEventListener("visibilitychange", () => {
          if (!document.hidden && SquareAPI.ensureAccount()) this.checkNotice();
        });
      },
    },
  };
})();
