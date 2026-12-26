// 书单：大家按主题挑好的卡，每张都写清楚为什么推荐。列表、详情、写书单都在这一个栏目里。
// at 是现在看到哪一层：空是列表，new 是写书单，编号是详情，编号/edit 是修改，编号/talk 是打开后翻到评论。
// 它由外层写进地址和历史，所以刷新、分享、返回都能回到原处。规则在 card-list-rules.js。
const SquareLists = (() => {
  const draftKey = "wanxiang-list-draft-v1";
  const blank = () => ({ title: "", category: "", intro: "", items: [] });
  // 每份书单的评论翻开了多少楼。去别人主页转一圈回来，一次读回这么多，才回得到刚才那条。
  const floors = new Map();
  const day = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric" });
  const send = (path, body, method, admin) => (admin ? SquareAPI.adminApi(path, body, method) : SquareAPI.api(path, body, method));

  return {
    name: "SquareLists",
    props: {
      at: { type: String, default: "" },
      user: Object, admin: Object, moderator: Boolean, images: Boolean,
      // 外层的卡池；ensure 按编号补卡，find 按词找卡。屏蔽设置和年龄限制都由外层处理好。
      cards: { type: Object, required: true },
      ensure: { type: Function, required: true },
      find: { type: Function, required: true },
      saved: { type: Array, default: () => [] },
      seen: { type: Array, default: () => [] },
    },
    emits: ["open", "read", "login", "author", "notify", "landed"],
    data: () => ({
      rules: CardListRules,
      category: "", mine: false, rows: null, next: null, me: null, busy: false, failed: false,
      detail: null, lost: "", talks: 0, round: 0,
      draft: blank(), tried: false, sending: false, error: "",
      source: "search", term: "", found: null, finding: false,
      ending: null,
    }),
    computed: {
      page() {
        const [id, action] = this.at.split("/");
        return id === "new" ? { name: "write" } : action === "edit" ? { name: "write", id } : id ? { name: "read", id, talk: action === "talk" } : { name: "index" };
      },
      // 现在能选的卡和它的作者。下架的、待审的不在里面。
      authorOf() {
        const map = new Map();
        for (const { card_id: id } of this.draft.items) {
          const card = this.cards.get(id);
          if (card && (!card.review_status || card.review_status === "approved")) map.set(id, card.uploader_user_id);
        }
        return map;
      },
      problems() {
        return this.rules.problems(this.draft, this.authorOf);
      },
      steps() {
        const bad = new Set(this.problems.map((p) => p.key)), { items } = this.draft, r = this.rules;
        const told = items.filter((i) => !this.reasonProblem(i.card_id)).length;
        return [
          ["title", `标题 ${r.title.min} 到 ${r.title.max} 个字`],
          ["category", this.draft.category ? "类别：" + this.draft.category : "选好类别"],
          ["intro", `介绍至少 ${r.intro.min} 个字`],
          ["cards", `至少 ${r.cards.min} 张卡（已选 ${items.length} 张）`],
          ["authors", `至少 ${r.authors} 位不同作者（现在 ${new Set(this.authorOf.values()).size} 位）`],
          ["reason", items.length ? `每张卡的理由至少 ${r.reason.min} 个字（写好 ${told}/${items.length}）` : `每张卡写至少 ${r.reason.min} 个字的理由`],
        ].map(([key, text]) => ({ key, text, done: !bad.has(key) && (key !== "reason" || items.length > 0) }));
      },
      picks() {
        const pool = { search: this.found || [], saved: this.pool(this.saved), seen: this.pool(this.seen) }[this.source];
        return pool.filter((c) => !c.review_status || c.review_status === "approved").slice(0, 60);
      },
      openCards() {
        return (this.detail?.items || []).map((i) => this.cards.get(i.card_id)).filter(Boolean);
      },
      // 评论区认的是“作品”，把书单包成它要的样子。
      subject() {
        return { id: this.detail.id, uploader_user_id: this.detail.user.id };
      },
      opened: () => floors,
      nextDay() {
        return this.me?.next_at ? day.format(new Date(this.me.next_at)).slice(5) : "";
      },
    },
    watch: {
      // 翻到评论以后地址里的 /talk 会收掉，还是同一页，不用重来。
      at: { immediate: true, handler(now, was) { if (was !== now + "/talk") this.arrive(); } },
      "user.id"() {
        this.rows = null;
        this.shown?.clear();
        // 正看着书单时登录、退出：原地重读，不把页面撤掉再来，人还停在刚才的评论那里。
        if (this.page.name !== "read" || !this.detail) return this.arrive();
        this.$refs.discuss?.load(true);
        this.show(this.page.id, true);
      },
      category() { this.load(); },
      mine() { this.load(); },
      source() { this.gather(); },
      term() {
        clearTimeout(this.typing);
        this.typing = setTimeout(() => this.search(), 260);
      },
      // 写到一半离开也不丢。改旧书单不进草稿，免得和新写的混在一起。
      draft: { deep: true, handler() {
        if (this.page.name !== "write" || this.page.id) return;
        const { title, category, intro, items } = this.draft;
        try {
          if (title || category || intro || items.length) localStorage.setItem(draftKey, JSON.stringify(this.draft));
          else localStorage.removeItem(draftKey);
        } catch {}
      } },
    },
    beforeUnmount() { clearTimeout(this.typing); },
    methods: {
      arrive() {
        this.error = "";
        this.tried = false;
        // settled 给外层用：从别的页面返回时，等内容摆好了再回到原来的位置。
        this.settled = null;
        if (this.page.name === "index") return this.rows || (this.settled = this.load());
        if (this.page.name === "read") return (this.settled = this.show(this.page.id));
        this.draft = blank();
        if (this.page.id) return this.edit(this.page.id);
        try {
          const kept = JSON.parse(localStorage.getItem(draftKey));
          if (kept) this.draft = { ...blank(), ...kept, items: Array.isArray(kept.items) ? kept.items : [] };
        } catch {}
        this.ensure(this.draft.items.map((i) => i.card_id));
        if (!this.me && this.user) this.load();
        this.gather();
      },
      async load(more = false) {
        if (this.mine && !this.user) this.mine = false;
        const request = (this.request = (this.request || 0) + 1);
        if (!more) this.rows = this.next = null;
        this.busy = true;
        this.failed = false;
        const p = new URLSearchParams();
        if (this.category) p.set("category", this.category);
        if (this.mine) p.set("mine", "1");
        if (more && this.next) p.set("before", this.next);
        try {
          const page = await SquareAPI.api("/api/card-lists?" + p);
          if (request !== this.request) return;
          this.rows = [...((more && this.rows) || []), ...page.items];
          this.next = page.next;
          this.me = page.me;
          this.ensure([...new Set(page.items.flatMap((l) => l.covers))]);
        } catch {
          if (request === this.request) this.failed = true;
        } finally {
          if (request === this.request) this.busy = false;
        }
      },
      async show(id, again = false) {
        this.lost = "";
        this.shown ||= new Map();
        // 评论也读到了页面才够长。评论一直读不到就不等了。
        const heard = again || new Promise((done) => { this.heard = done; setTimeout(done, 1500); });
        if (!again) {
          this.round++;
          this.talks = 0;
          this.detail = this.shown.get(id) || null;
        }
        try {
          const list = await SquareAPI.api("/api/card-lists/" + encodeURIComponent(id));
          if (this.page.id !== id) return;
          this.shown.set(id, list);
          await this.ensure(list.items.map((i) => i.card_id));
          if (this.page.id === id) this.detail = list;
          if (list.status === "public") await heard;
        } catch (e) {
          if (this.page.id !== id) return;
          if (again && e.status === 404) this.detail = null;
          if (!this.detail) this.lost = e.message;
        }
      },
      // 评论读到了：记下条数，列表里的数字一起改。从消息点进来的，翻到评论这里。
      async counted(n) {
        const { id, talk } = this.page;
        this.talks = n;
        floors.set(id, this.$refs.discuss?.next);
        const row = this.rows?.find((l) => l.id === id);
        if (row) row.comments = n;
        await this.$nextTick();
        this.heard();
        if (!talk || this.page.id !== id) return;
        this.toTalk();
        this.$emit("landed", id);
      },
      toTalk() {
        this.$refs.talk?.scrollIntoView({ block: "start", behavior: window.SquareMotion?.calm?.matches ? "auto" : "smooth" });
      },
      async edit(id) {
        try {
          const list = await SquareAPI.api("/api/card-lists/" + encodeURIComponent(id));
          if (this.page.id !== id) return;
          if (!list.mine || list.status !== "public") throw Error("只能改自己公开着的书单");
          await this.ensure(list.items.map((i) => i.card_id));
          this.draft = { title: list.title, category: list.category, intro: list.intro, items: list.items.map(({ card_id, reason }) => ({ card_id, reason })) };
          this.gather();
        } catch (e) {
          this.$emit("notify", e.message);
          this.$emit("open", id);
        }
      },
      write() {
        if (!this.user) return this.$emit("login");
        if (this.me?.written) return this.$emit("open", this.me.written.id);
        if (this.me && !this.me.can_write) return this.$emit("notify", `一周只能写一个，${this.nextDay} 可以再写`);
        this.$emit("open", "new");
      },
      covers(list) {
        return this.images ? this.pool(list.covers || []).filter((c) => !c._r18) : [];
      },
      pool(ids) {
        return ids.map((id) => this.cards.get(id)).filter(Boolean);
      },
      fan: (list) => coverFan(list),
      date: (at) => day.format(new Date(at)),
      topics: (card) => cardTopics(card).filter((t) => t !== card.g).slice(0, 3),

      // ---- 选卡 ----
      async gather() {
        if (this.source === "search") return this.found || this.search();
        this.finding = true;
        await this.ensure((this.source === "saved" ? this.saved : this.seen).slice(0, 60));
        this.finding = false;
      },
      async search() {
        const term = this.term.trim(), request = (this.finds = (this.finds || 0) + 1);
        this.finding = true;
        const found = await this.find(term).catch(() => null);
        if (request !== this.finds) return;
        this.found = found || [];
        this.finding = false;
      },
      chosen(id) {
        return this.draft.items.some((i) => i.card_id === id);
      },
      toggle(card) {
        const at = this.draft.items.findIndex((i) => i.card_id === card.id);
        if (at < 0 && this.draft.items.length >= this.rules.cards.max) return this.$emit("notify", `最多选 ${this.rules.cards.max} 张`);
        if (at < 0) return this.draft.items.push({ card_id: card.id, reason: "" });
        // 写过理由的不能因为点错就丢了。
        if (this.draft.items[at].reason.trim() && !confirm("这张卡的推荐理由已经写了，确定不选了吗？")) return;
        this.draft.items.splice(at, 1);
      },
      move(at, step) {
        const { items } = this.draft;
        items.splice(at + step, 0, ...items.splice(at, 1));
      },
      reasonProblem(id) {
        return this.problems.find((p) => p.key === "reason" && p.id === id)?.text || "";
      },
      hint(key) {
        return this.tried ? this.problems.find((p) => p.key === key)?.text || "" : "";
      },
      async publish() {
        if (this.sending) return;
        this.tried = true;
        this.error = "";
        const [first] = this.problems;
        if (first) {
          await this.$nextTick();
          const where = first.key === "authors" ? "cards" : first.key;
          const el = this.$el.querySelector(first.id ? `[data-item="${CSS.escape(first.id)}"]` : `[data-part="${where}"]`);
          el?.scrollIntoView({ block: "center", behavior: window.SquareMotion?.calm?.matches ? "auto" : "smooth" });
          el?.querySelector("input,textarea")?.focus({ preventScroll: true });
          return;
        }
        this.sending = true;
        try {
          const { id: editing } = this.page;
          const { id } = await SquareAPI.api("/api/card-lists" + (editing ? "/" + encodeURIComponent(editing) : ""), this.draft, editing ? "PUT" : "POST");
          if (!editing) try { localStorage.removeItem(draftKey); } catch {}
          this.shown?.delete(id);
          this.rows = this.me = null;
          this.$emit("notify", editing ? "改好了" : "书单发布了");
          this.$emit("open", id, true);
        } catch (e) {
          this.error = e.message;
        } finally {
          this.sending = false;
        }
      },

      // ---- 详情上的操作 ----
      async share() {
        try {
          await navigator.clipboard.writeText(location.origin + "/?v=5#lists/" + this.detail.id);
          this.$emit("notify", "链接已复制");
        } catch {
          this.$emit("notify", "没有复制成功，可以直接复制地址栏");
        }
      },
      async finish() {
        const { detail, ending } = this;
        if (ending.busy) return;
        ending.busy = true;
        ending.error = "";
        try {
          await send("/api/card-lists/" + encodeURIComponent(detail.id), detail.mine ? {} : { reason: ending.reason }, "DELETE", !detail.mine && this.admin);
          this.ending = null;
          this.shown?.delete(detail.id);
          this.rows = this.me = null;
          this.$emit("notify", detail.mine ? "书单删掉了" : "书单已下架");
          this.$emit("open", "", true);
        } catch (e) {
          Object.assign(ending, { busy: false, error: e.message });
        }
      },
    },
    template: `
    <section class="wl" :aria-label="page.name==='write'?'写书单':'书单'">
      <template v-if="page.name==='index'">
        <div class="wl-head">
          <div><h1>书单</h1><p>按主题挑好的卡，每张都写了为什么推荐。</p></div>
          <button class="primary" @click="write"><ico :n="me?.written?'BookOpen':'PencilLine'"></ico>{{me?.written?'看我这周写的':'写书单'}}</button>
        </div>
        <div class="wl-kinds" role="group" aria-label="书单类别">
          <button :aria-pressed="!category&&!mine" @click="category='';mine=false">全部</button>
          <button v-for="k in rules.categories" :key="k" :aria-pressed="category===k" @click="category=category===k?'':k">{{k}}</button>
          <button v-if="user" class="wl-mine" :aria-pressed="mine" @click="mine=!mine"><ico n="UserRound"></ico>我写的</button>
        </div>
        <p v-if="failed" class="wl-note" role="alert">书单没有读取成功。<button @click="load()">重试</button></p>
        <div v-else-if="!rows" class="wl-grid" aria-busy="true"><i v-for="n in 6" :key="n" class="wl-card wl-blank"></i></div>
        <div v-else-if="!rows.length" class="wl-none">
          <div class="cover-hand" aria-hidden="true"><span v-for="n in 3" :key="n" class="cover blank" :style="{'--turn':n-2}"><ico v-if="n===3" n="Plus"></ico></span></div>
          <div><h2>{{mine?'你还没有写过书单':category?'“'+category+'”还没有人写':'还没有书单'}}</h2><p>挑三张以上喜欢的卡，说说为什么推荐。</p><button v-if="!me||me.can_write" class="primary" @click="write"><ico n="PencilLine"></ico>{{mine?'写一个':'来写第一个'}}</button></div>
        </div>
        <template v-else>
          <div class="wl-grid">
            <article v-for="l in rows" :key="l.id" class="wl-card cover-fan">
              <button class="wl-desk" :aria-label="'打开书单《'+l.title+'》'" @click="$emit('open',l.id)">
                <span class="cover-hand"><span v-for="c in fan(covers(l))" :key="c.card.id" class="cover" :style="c.lean"><img v-cover="$cover(c.card,240)" alt="" loading="lazy" decoding="async"></span></span>
                <i class="wl-kind">{{l.category}}</i>
              </button>
              <div class="wl-copy">
                <h2><button @click="$emit('open',l.id)">{{l.title}}</button></h2>
                <p v-if="l.status==='removed'" class="wl-removed">已被审核下架：{{l.removed_reason}}</p>
                <p v-else>{{l.intro}}</p>
                <div class="wl-foot"><square-avatar :uid="l.user.id" :at="l.user.avatar_updated_at" :name="l.user.username"></square-avatar><b>{{l.user.username}}</b><span>{{l.count}} 张卡</span><span v-if="l.comments&&l.status==='public'" class="wl-said" role="img" :aria-label="l.comments+' 条评论'"><ico n="MessageCircle"></ico>{{l.comments}}</span><time :datetime="l.created_at">{{date(l.created_at)}}</time></div>
              </div>
            </article>
          </div>
          <div v-if="next" class="wl-more"><button :disabled="busy" @click="load(true)">{{busy?'正在加载…':'加载更多'}}</button></div>
        </template>
      </template>

      <template v-else-if="page.name==='read'">
        <p v-if="lost" class="wl-note" role="alert">{{lost}}<button @click="$emit('open','')">看看别的书单</button></p>
        <p v-else-if="!detail" class="wl-note" role="status">正在打开书单…</p>
        <template v-else>
          <div class="wl-top cover-fan" :class="{plain:!openCards.length||!images}">
            <div class="cover-hand deal" aria-hidden="true"><span v-for="c in fan(openCards.filter(c=>!c._r18).slice(0,5))" :key="c.card.id" class="cover" :style="c.lean"><img v-cover="$cover(c.card,240)" alt="" decoding="async"></span></div>
            <div class="wl-about">
              <i class="wl-kind">{{detail.category}}</i>
              <h1>{{detail.title}}</h1>
              <p v-if="detail.status==='removed'" class="wl-removed">已被审核下架：{{detail.removed_reason}}。别人现在看不到。</p>
              <p class="wl-intro">{{detail.intro}}</p>
              <div class="wl-by"><button @click="$emit('author',detail.user)"><square-avatar :uid="detail.user.id" :at="detail.user.avatar_updated_at" :name="detail.user.username" eager></square-avatar><b>{{detail.user.username}}</b></button><span>{{detail.count}} 张卡</span><time :datetime="detail.created_at">{{date(detail.created_at)}}</time><span v-if="detail.updated_at!==detail.created_at">{{date(detail.updated_at)}} 改过</span></div>
              <div class="wl-acts">
                <button v-if="detail.status==='public'" @click="toTalk"><ico n="MessageCircle"></ico>评论{{talks?' '+talks:''}}</button>
                <button @click="share"><ico n="Link"></ico>复制链接</button>
                <button v-if="detail.mine&&detail.status==='public'" @click="$emit('open',detail.id+'/edit')"><ico n="Pencil"></ico>修改</button>
                <button v-if="(detail.mine||moderator)&&detail.status==='public'" @click="ending={reason:'',busy:false,error:''}"><ico :n="detail.mine?'Trash2':'CirclePause'"></ico>{{detail.mine?'删除':'下架'}}</button>
              </div>
            </div>
          </div>
          <form v-if="ending" class="wl-end" @submit.prevent="finish">
            <p v-if="detail.mine">删掉以后找不回来，这周也不能再写新的。只是想改内容的话，点“修改”就行。</p>
            <label v-else>下架原因（写书单的人能看到）<textarea v-model="ending.reason" rows="2" maxlength="200" placeholder="比如：介绍里有引战内容"></textarea></label>
            <p v-if="ending.error" role="alert" class="wl-bad">{{ending.error}}</p>
            <div><button type="button" :disabled="ending.busy" @click="ending=null">取消</button><button class="wl-danger" :disabled="ending.busy">{{detail.mine?'确定删除':'确定下架'}}</button></div>
          </form>
          <ol class="wl-items">
            <li v-for="(i,n) in detail.items" :key="i.card_id" :class="{gone:!cards.get(i.card_id)}">
              <template v-for="card in [cards.get(i.card_id)]" :key="n">
                <template v-if="card">
                  <button class="wl-cover" :aria-label="'查看 '+card.name" @click="$emit('read',card,openCards,'书单')"><img v-if="images" v-cover="$cover(card,240)" alt="" loading="lazy" decoding="async"><b>{{n+1}}</b></button>
                  <div>
                    <h2><button @click="$emit('read',card,openCards,'书单')">{{card.name}}</button></h2>
                    <p class="wl-tags"><button @click="$emit('author',{id:card.uploader_user_id,username:card.user})">{{card.user}}</button><span class="wl-genre">{{card.g}}</span><span v-for="t in topics(card)" :key="t">{{t}}</span></p>
                    <blockquote>{{i.reason}}</blockquote>
                  </div>
                </template>
                <p v-else>{{i.closed?'这张卡已经下架，别人看不到。点“修改”换一张。':'第 '+(n+1)+' 张现在看不到，可能是下架了，或者在你的屏蔽设置里。'}}</p>
              </template>
            </li>
          </ol>
          <p v-if="detail.locked" class="wl-tail">还有 {{detail.locked}} 张登录后才能看。<button @click="$emit('login')">登录</button></p>
          <p v-if="detail.closed" class="wl-tail">有 {{detail.closed}} 张卡已经下架。</p>
          <div v-if="detail.status==='public'" ref="talk" class="wl-talk">
            <h2>评论<small v-if="talks">{{talks}}</small></h2>
            <square-discussion ref="discuss" :key="round" kind="list" :first="opened.get(detail.id)" :card="subject" :user="user" :admin="!!admin" :moderator="moderator" @total="counted" @studio="$emit('login')" @notify="t=>$emit('notify',t)" @author="a=>$emit('author',{id:a.uploader_user_id,username:a.user})"></square-discussion>
          </div>
        </template>
      </template>

      <template v-else>
        <div class="wl-head"><div><h1>{{page.id?'修改书单':'写书单'}}</h1><p>{{page.id?'改完马上生效。':'发布后所有人都能看到。一周能写一个，之后可以随时修改。'}}</p></div></div>
        <p v-if="!user" class="wl-note">登录后就能写书单。<button @click="$emit('login')">登录</button></p>
        <p v-else-if="!page.id&&me&&!me.can_write" class="wl-note">你这周已经写过一个了，{{nextDay}} 可以再写。<button v-if="me.written" @click="$emit('open',me.written.id)">看看《{{me.written.title}}》</button></p>
        <form v-else class="wl-form" @submit.prevent="publish">
          <div class="wl-fields">
            <label data-part="title" :class="{bad:hint('title')}"><b>标题<small>{{rules.count(draft.title)}}/{{rules.title.max}}</small></b><input v-model="draft.title" type="text" maxlength="60" placeholder="比如：下雨天适合慢慢玩的卡" enterkeyhint="next"><em v-if="hint('title')" role="alert">{{hint('title')}}</em></label>
            <fieldset data-part="category" :class="{bad:hint('category')}"><legend><b>类别</b></legend><div class="wl-kinds"><button v-for="k in rules.categories" :key="k" type="button" :aria-pressed="draft.category===k" @click="draft.category=k">{{k}}</button></div><em v-if="hint('category')" role="alert">{{hint('category')}}</em></fieldset>
            <label data-part="intro" :class="{bad:hint('intro')}"><b>介绍<small>{{rules.count(draft.intro)}}/{{rules.intro.max}}</small></b><textarea v-model="draft.intro" rows="4" maxlength="1000" :placeholder="'这个书单适合什么人、什么时候玩？至少 '+rules.intro.min+' 个字。'"></textarea><em v-if="hint('intro')" role="alert">{{hint('intro')}}</em></label>
            <fieldset data-part="cards" :class="{bad:hint('cards')||hint('authors')}">
              <legend><b>选卡<small>{{draft.items.length}}/{{rules.cards.max}}</small></b></legend>
              <div class="wl-find">
                <div class="wl-kinds" role="group" aria-label="从哪里选"><button v-for="[k,t] in [['search','搜索'],['saved','我的收藏'],['seen','最近看过']]" :key="k" type="button" :aria-pressed="source===k" @click="source=k">{{t}}</button></div>
                <div v-if="source==='search'" class="wl-search"><ico n="Search"></ico><input v-model="term" type="search" placeholder="搜作品名" aria-label="搜作品名" enterkeyhint="search" @keydown.enter.prevent="search"></div>
                <p v-if="finding&&!picks.length" class="wl-tail" role="status">正在找…</p>
                <p v-else-if="!picks.length" class="wl-tail">{{source==='search'?'没有找到，换个词试试。':source==='saved'?'还没有收藏。':'还没有看过的卡。'}}</p>
                <div v-else class="wl-picks"><button v-for="c in picks" :key="c.id" type="button" :aria-pressed="chosen(c.id)" :title="c.name" @click="toggle(c)"><span><img v-if="images" v-cover="$cover(c,240)" alt="" loading="lazy" decoding="async"><ico v-if="chosen(c.id)" n="Check"></ico></span><b>{{c.name}}</b><small>{{c.user}}</small></button></div>
              </div>
              <em v-if="hint('cards')||hint('authors')" role="alert">{{hint('cards')||hint('authors')}}</em>
            </fieldset>
            <ol v-if="draft.items.length" class="wl-chosen" data-part="reason">
              <li v-for="(i,n) in draft.items" :key="i.card_id" :data-item="i.card_id" :class="{bad:tried&&reasonProblem(i.card_id)}">
                <template v-for="card in [cards.get(i.card_id)]" :key="n">
                  <span class="wl-cover"><img v-if="card&&images" v-cover="$cover(card,240)" alt=""><b>{{n+1}}</b></span>
                  <div>
                    <p><b>{{card?card.name:'这张卡已经下架'}}</b><small v-if="card">{{card.user}} · {{card.g}}</small></p>
                    <textarea v-if="card" v-model="i.reason" rows="2" maxlength="400" :aria-label="'推荐《'+card.name+'》的理由'" :placeholder="'为什么推荐它？至少 '+rules.reason.min+' 个字'"></textarea>
                    <div class="wl-foot"><small :class="{short:tried&&reasonProblem(i.card_id)}">{{tried&&card&&reasonProblem(i.card_id)||rules.count(i.reason)+'/'+rules.reason.max}}</small>
                      <button type="button" :disabled="!n" :aria-label="'往前移'" title="往前移" @click="move(n,-1)"><ico n="ArrowUp"></ico></button>
                      <button type="button" :disabled="n===draft.items.length-1" :aria-label="'往后移'" title="往后移" @click="move(n,1)"><ico n="ArrowDown"></ico></button>
                      <button type="button" aria-label="不选了" title="不选了" @click="toggle({id:i.card_id})"><ico n="X"></ico></button></div>
                  </div>
                </template>
              </li>
            </ol>
          </div>
          <div class="wl-check">
            <h2>{{problems.length?'还差一点':'可以发布了'}}</h2>
            <ul><li v-for="s in steps" :key="s.key" :class="{done:s.done}"><ico :n="s.done?'CircleCheck':'Circle'"></ico>{{s.text}}</li></ul>
            <p v-if="error" class="wl-bad" role="alert">{{error}}</p>
            <button class="primary" :disabled="sending">{{sending?'正在提交…':page.id?'保存修改':'发布书单'}}</button>
            <small v-if="!page.id">没写完可以先离开，草稿会留在这台设备上。</small>
          </div>
        </form>
      </template>
    </section>`,
  };
})();
