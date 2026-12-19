// 抽卡向服务端要：按推荐规则（sort=random，每次新种子）从全站符合范围的作品里抽。
// 只在本机记最后一次抽到的 id，下架的作品不会从本机记录里冒出来。
const SquareDraw = (() => {
  const storageKey = "wanxiang-last-draw-1";

  function lastDraw() {
    try {
      const ids = JSON.parse(localStorage.getItem(storageKey));
      if (Array.isArray(ids))
        return [...new Set(ids.filter((id) => typeof id === "string"))].slice(
          0,
          10,
        );
    } catch {
      /* Storage may be blocked. */
    }
    return [];
  }

  function shuffle(items) {
    for (let n = items.length - 1; n > 0; n--) {
      const j = Math.floor(Math.random() * (n + 1));
      [items[n], items[j]] = [items[j], items[n]];
    }
    return items;
  }

  return {
    name: "SquareDraw",
    props: ["cards", "images", "fetchDraw", "countDraw", "siteTags"],
    emits: ["read"],
    data: () => ({
      drawing: false,
      available: null,
      approx: false,
      failed: "",
      expanded: false,
      genre: "",
      include: [],
      exclude: [],
      matchAll: false,
      query: "",
      last: lastDraw(),
      seen: [],
      draws: 0,
    }),
    computed: {
      byId() {
        return new Map((this.cards || []).map((card) => [card.id, card]));
      },
      genres() {
        return [...remoteMixin.genres, "其他"];
      },
      // 标签按全站热门排，再补上已装好作品里的标签。
      tagOptions() {
        const counts = new Map();
        for (const c of this.byId.values()) {
          for (const t of c.labels) {
            if (!this.genres.includes(t))
              counts.set(t, (counts.get(t) || 0) + 1);
          }
        }
        const site = (this.siteTags || []).filter((t) => !this.genres.includes(t));
        const q = this.query.trim().toLowerCase();
        const available = [...new Set([...site, ...[...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a))])]
          .filter((t) => t.toLowerCase().includes(q));
        return q
          ? available
          : [
              ...new Set([
                ...available.slice(0, 14),
                ...this.include,
                ...this.exclude,
              ]),
            ];
      },
      constrained() {
        return Boolean(
          this.genre || this.include.length || this.exclude.length,
        );
      },
      range() {
        return {
          genre: this.genre,
          include: [...this.include],
          exclude: [...this.exclude],
          matchAll: this.matchAll,
        };
      },
      rangeKey() {
        return JSON.stringify(this.range);
      },
      // 只用来画牌堆上那三张封面；能抽多少以服务端的数为准。
      pool() {
        const test = this.matchAll ? "every" : "some";
        return [...this.byId.values()].filter(
          (c) =>
            !c._r18 &&
            (!this.genre || c.g === this.genre) &&
            (!this.include.length ||
              this.include[test]((t) => remoteMixin.hasTag(c, t))) &&
            !this.exclude.some((t) => remoteMixin.hasTag(c, t)),
        );
      },
      size() {
        return this.available == null ? "" : (this.approx ? "约 " : "") + this.available + " 部";
      },
      fan() {
        return [...this.pool].sort((a, b) => a.order - b.order).slice(0, 3);
      },
      result() {
        return this.last.map((id) => this.byId.get(id)).filter(Boolean);
      },
      empty() {
        return this.available === 0;
      },
      // 小R's one-liner after a draw in this visit.
      cheer() {
        if (!this.draws) return "";
        if (this.result.length === 1) return "就是这张！看看第一幕？";
        if (this.result.length >= 10) return "十张到齐！你先看中了哪张？";
        return !this.approx && this.available != null && this.available <= this.result.length
          ? "全抽到啦，一张没落！"
          : "这回抽到这几张，挑挑看！";
      },
    },
    watch: {
      rangeKey: {
        immediate: true,
        handler() {
          clearTimeout(this.countTimer);
          this.countTimer = setTimeout(async () => {
            const key = this.rangeKey;
            const got = await this.countDraw?.(this.range).catch(() => null);
            if (!got || key !== this.rangeKey) return;
            this.available = got.n;
            this.approx = got.approx;
          }, 200);
        },
      },
    },
    methods: {
      cycle(tag) {
        const plus = this.include.indexOf(tag);
        const minus = this.exclude.indexOf(tag);
        if (plus >= 0) {
          this.include.splice(plus, 1);
          this.exclude.push(tag);
        } else if (minus >= 0) {
          this.exclude.splice(minus, 1);
        } else this.include.push(tag);
      },
      drop(tag) {
        for (const list of [this.include, this.exclude]) {
          const i = list.indexOf(tag);
          if (i >= 0) list.splice(i, 1);
        }
      },
      resetPool() {
        this.genre = this.query = "";
        this.include = [];
        this.exclude = [];
        this.matchAll = false;
      },
      record(ids) {
        this.last = ids;
        try {
          if (ids.length) localStorage.setItem(storageKey, JSON.stringify(ids));
          else localStorage.removeItem(storageKey);
        } catch {
          /* Keep in memory if local storage is unavailable. */
        }
      },
      async draw(count) {
        if (this.drawing || this.empty) return;
        this.drawing = true;
        this.failed = "";
        try {
          const list = await this.fetchDraw(this.range, count);
          if (!list.length) {
            this.available = 0;
            return;
          }
          // 这次访问里抽过的往后放，尽量每次都是没见过的。
          const seen = new Set(this.seen);
          const fresh = [],
            repeat = [];
          for (const c of list) (seen.has(c.id) ? repeat : fresh).push(c.id);
          const ids = [...shuffle(fresh), ...shuffle(repeat)].slice(0, count);
          this.seen = this.seen.concat(ids).slice(-300);
          this.record(ids);
          this.expanded = false;
          this.draws++;
        } catch (e) {
          this.failed = e.message || "抽卡失败，请稍后再试";
        } finally {
          this.drawing = false;
        }
      },
    },
    template: `
      <section class="wx-draw" aria-label="随机抽卡">
        <div class="wx-draw-stage">
          <div class="wx-draw-fan" aria-hidden="true">
            <div class="wx-draw-hand" :class="{'wx-shuffled':draws}" :key="draws">
              <span v-for="n in 3" :key="n"><img v-if="images && fan[n-1]" :src="fan[n-1].cover" alt=""><ico v-else n="Layers"></ico></span>
            </div>
          </div>
          <div class="wx-draw-options">
            <h2>随机抽卡</h2>
            <p aria-live="polite">{{constrained ? '按你的范围' : '全站作品'}}<template v-if="size"> · {{size}}可抽</template></p>
            <div class="wx-draw-scope" v-if="constrained" aria-label="当前范围">
              <button v-if="genre" @click="genre=''" :aria-label="'取消题材 '+genre">{{genre}}<ico n="X"></ico></button>
              <button v-for="t in include" :key="'+'+t" class="wx-draw-yes" @click="drop(t)" :aria-label="'取消包含 '+t">+ {{t}}<ico n="X"></ico></button>
              <button v-for="t in exclude" :key="'-'+t" class="wx-draw-no" @click="drop(t)" :aria-label="'取消排除 '+t">− {{t}}<ico n="X"></ico></button>
            </div>
            <p v-else class="wx-draw-free">未限制范围，整个广场随便抽</p>
            <div class="wx-draw-actions">
              <button class="wx-draw-one" :disabled="empty||drawing" @click="draw(1)"><ico n="Dices"></ico>{{drawing?'正在抽…':'抽一张'}}</button>
              <button :disabled="empty||drawing||(!approx&&available===1)" @click="draw(10)"><ico n="Layers"></ico>{{!approx && available > 1 && available < 10 ? '抽 '+available+' 张' : '十连抽'}}</button>
            </div>
            <p v-if="failed" class="wx-draw-free" role="alert">{{failed}}</p>
            <button class="wx-draw-open" @click="expanded=!expanded" :aria-expanded="expanded" aria-controls="wx-draw-range">
              <ico n="SlidersHorizontal"></ico>{{expanded ? '收起范围' : '调整范围'}}<ico n="ChevronDown"></ico>
            </button>
          </div>
        </div>
        <section id="wx-draw-range" class="wx-draw-range" v-show="expanded" aria-label="调整范围">
          <div class="wx-draw-row">
            <strong>作品题材</strong>
            <button @click="resetPool" :disabled="!constrained && !query"><ico n="RotateCcw"></ico>重置</button>
          </div>
          <div class="wx-draw-group">
            <button v-for="g in ['',...genres]" :key="g" @click="genre=g" :aria-pressed="genre===g">{{g || '全部'}}</button>
          </div>
          <div class="wx-draw-row"><strong>作品标签</strong>
            <div class="wx-draw-logic"><button @click="matchAll=false" :aria-pressed="!matchAll">任一</button><button @click="matchAll=true" :aria-pressed="matchAll">全部</button></div>
          </div>
          <div class="wx-draw-tagtools">
            <small>点击标签依次切换包含、排除、不限</small>
            <label><ico n="Search"></ico><input type="search" v-model="query" aria-label="查找标签" placeholder="查找标签"></label>
          </div>
          <div class="wx-draw-group wx-draw-tags">
            <button v-for="t in tagOptions" :key="t" @click="cycle(t)" :class="{'wx-draw-yes':include.includes(t),'wx-draw-no':exclude.includes(t)}"
              :aria-label="t+'，'+(include.includes(t)?'包含':exclude.includes(t)?'排除':'不限')">
              <ico v-if="include.includes(t)" n="Plus"></ico><ico v-else-if="exclude.includes(t)" n="Minus"></ico>{{t}}
            </button>
            <small v-if="!tagOptions.length">没有找到这个标签</small>
          </div>
          <div class="wx-draw-row wx-draw-status">
            <span>{{empty ? '暂无匹配作品，请放宽条件' : size ? '匹配 '+size+'作品' : '正在统计…'}}</span>
            <button @click="expanded=false">完成</button>
          </div>
        </section>
        <section class="wx-draw-results" v-if="result.length" :aria-label="draws ? '这次抽到' : '上次抽到'">
          <div class="wx-draw-row">
            <h3 aria-live="polite">{{draws ? '这次抽到' : '上次抽到'}} <small>{{result.length}} 张</small></h3>
            <button @click="record([])"><ico n="Trash2"></ico>清除记录</button>
          </div>
          <p class="wx-draw-xr" v-if="cheer" :key="'x'+draws"><img src="/mascot/r3/face.webp?v=1" alt="" width="30" height="30">{{cheer}}</p>
          <article v-if="result.length===1" class="wx-draw-solo" :class="{'wx-draw-fresh':draws,'wx-draw-text':!images}" :key="'s'+draws">
            <button v-if="images" class="wx-draw-flip" @click="$emit('read',result[0],result)" :aria-label="'查看 '+result[0].name">
              <span class="wx-draw-art"><img :src="result[0].cover" alt=""></span>
              <span class="wx-draw-back" aria-hidden="true"><img src="/wanxiang.svg?v=3" alt=""></span>
            </button>
            <div class="wx-draw-info">
              <small class="wx-draw-genre" v-if="result[0].g">{{result[0].g}}</small>
              <strong>{{result[0].name}}</strong>
              <small><span v-if="result[0].featured" class="wx-featured">精选</span>{{result[0].user}}</small>
              <span class="wx-draw-copy">{{result[0].text}}</span>
              <div class="wx-draw-next">
                <button class="wx-draw-view" @click="$emit('read',result[0],result)">查看作品<ico n="ArrowRight"></ico></button>
                <button @click="draw(1)" :disabled="empty||drawing"><ico n="RotateCw"></ico>再抽一张</button>
              </div>
            </div>
          </article>
          <div v-else class="wx-draw-grid" :class="{'wx-draw-fresh':draws,'wx-draw-text':!images}" :key="draws">
            <button v-for="(card,i) in result" :key="card.id" :style="{'--slot':i}" @click="$emit('read',card,result)">
              <span class="wx-draw-flip" v-if="images">
                <span class="wx-draw-art"><img :src="card.cover" alt=""></span>
                <span class="wx-draw-back" aria-hidden="true"><img src="/wanxiang.svg?v=3" alt=""></span>
              </span>
              <span class="wx-draw-info">
                <strong>{{card.name}}</strong><small><span v-if="card.featured" class="wx-featured">精选</span>{{card.user}}</small>
                <span v-if="!images" class="wx-draw-copy">{{card.text}}</span>
              </span>
            </button>
          </div>
        </section>
      </section>
    `,
  };
})();
