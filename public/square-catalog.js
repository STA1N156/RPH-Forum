// 精选是服务端的作品属性，不能根据当前榜单、作者或标签名推断。
function isFeaturedCard(card) {
  return Number(card.is_featured) === 1 && card.review_status !== "unreviewed";
}

// 沿用原广场的卡面热度。收藏只影响榜单名次，卡面不重复加分。
function cardHeat(card) {
  if (Number.isFinite(card.heat_score)) return card.heat_score;
  const comments = card.comment_heat_count ?? card.comment_count;
  if (![card.views_count, comments, card.downloads_count].every(Number.isFinite)) return null;
  return Math.round(card.views_count + comments * 2 + card.downloads_count * 2.5);
}

function cardStats(card, favorites = card.favorite_count) {
  return [
    ["Flame", "热度", cardHeat(card)],
    ["MessageCircle", "评论", card.comment_count],
    ["Bookmark", "收藏", !card.review_status || card.review_status === "approved" ? favorites : null],
  ];
}

function formatCardMetric(n) {
  if (n < 10000) return String(n);
  const scale = n >= 100000000 ? 100000000 : 10000;
  return Number((n / scale).toFixed(n / scale >= 100 ? 0 : 1)) + (scale === 10000 ? "万" : "亿");
}

// 从当前显示的地址派生，分级占位图、本机样本和外部地址均保持原样。
function coverAt(src, width) {
  if (width !== 240 && width !== 352) return src;
  return typeof src === "string" && src.startsWith("/api/cards/") ?
    src.replace(/\/thumbnail\?w=480$/, "/thumbnail?w=" + width) : src;
}

// 把几张卡像手牌一样摆开（样式在 cover-hand.css）。第一张放在最上面，也就是最后画。
// --turn、--turn3 是摆五张、三张时离中间几张，左负右正。
function coverFan(list) {
  const last = list.length - 1;
  return [...list].reverse().map((card, n) => ({
    card, lean: { "--turn": n - last / 2, "--turn3": n - last + Math.min(2, last) / 2 },
  }));
}

// 在模板渲染时读取属性，让 Vue 也能跟踪同一作品的分级确认、封面和权限变化。
function squareCoverBinding(card, width) {
  const src = coverAt(card.cover, width);
  const local = !!src && src.startsWith("/api/cards/") && !card._r18;
  const restricted = local && !!(card.is_r18 || card.restricted ||
    (card.review_status && !["approved", "unreviewed"].includes(card.review_status)));
  return { src, local, restricted };
}

// 广场、阅读器和抽卡共用。只使用当前可见的 cover，分级确认前它是占位图。
function squareCoverDirective(api) {
  const states = new WeakMap();
  const pending = new Map();
  const observers = new Map();

  // 详情的前景与背景共用在途请求。最后一个使用者离开时中止，完成后不缓存。
  function acquire(src, priority, retry) {
    let job = pending.get(src);
    if (!job) {
      job = { users: 0 };
      pending.set(src, job);
      const request = async () => {
        const controller = job.controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          return await api.readCover(src, controller.signal, priority);
        } finally {
          clearTimeout(timer);
        }
      };
      job.result = request().catch(error => {
        // 仅网络或服务临时故障重试一次。拒绝访问、已下架和无效图片不重试。
        if (!job.users || !retry || (error.status && error.status < 500)) throw error;
        return request();
      }).finally(() => {
        if (pending.get(src) === job) pending.delete(src);
      });
    }
    job.users++;
    return job;
  }

  function dispose(img) {
    const state = states.get(img);
    if (!state) return;
    states.delete(img);
    state.stopWatching?.();
    img.removeEventListener("error", state.fail);
    if (state.job && --state.job.users === 0 && pending.get(state.src) === state.job) {
      pending.delete(state.src);
      state.job.controller.abort();
    }
    img.removeAttribute("src");
    if (state.url) URL.revokeObjectURL(state.url);
    img.removeAttribute("data-cover-error");
    img.removeAttribute("data-cover");
    img.classList.remove("wx-in");
  }

  function bind(img, { value }) {
    const { src, local } = value;
    const restricted = value.restricted && api.token();
    const lazy = (img.loading ?? img.getAttribute("loading")) === "lazy";
    const previous = states.get(img);
    if (previous && previous.src === src && previous.restricted === restricted) {
      if (!lazy && previous.stopWatching) previous.start();
      return;
    }
    dispose(img);
    const state = { src, restricted };
    states.set(img, state);
    img.setAttribute("data-cover", "");
    const current = () => states.get(img) === state;
    function fallback() {
      img.removeEventListener("error", state.fail);
      img.setAttribute("data-cover-error", "");
      img.src = "/wanxiang.svg?v=3";
    }
    async function loadBlob(retry) {
      try {
        state.job = acquire(src, img.fetchPriority || "auto", retry);
        const blob = await state.job.result;
        if (current()) img.src = state.url = URL.createObjectURL(blob);
      } catch {
        if (current()) fallback();
      }
    }
    state.fail = () => {
      if (!current() || !img.complete || img.naturalWidth) return;
      if (!local || state.job) return fallback();
      // 普通图优先原生缓存。请求失败时只补一次，兼容旧列表缺少分级字段。
      img.removeAttribute("src");
      img.classList.remove("wx-in");
      loadBlob(false);
    };
    function start() {
      if (!current() || state.started) return;
      state.started = true;
      state.stopWatching?.();
      if (!src) return fallback();
      img.addEventListener("error", state.fail);
      if (restricted) loadBlob(true);
      else img.src = src;
    }
    state.start = start;
    if (!lazy || typeof IntersectionObserver === "undefined") return start();
    // WebView 原生 lazy 会预取屏外多排，缩到主列表前后一排附近。
    const root = img.closest("main");
    let group = observers.get(root);
    if (!group) {
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const next = states.get(entry.target);
          if (entry.isIntersecting && next?.watcher === observer && next.stopWatching) next.start();
        }
      }, { root, rootMargin: "200px 0px" });
      group = { observer, count: 0 };
      observers.set(root, group);
    }
    state.watcher = group.observer;
    state.stopWatching = () => {
      state.watcher = null;
      state.stopWatching = null;
      group.observer.unobserve(img);
      if (--group.count === 0) {
        group.observer.disconnect();
        observers.delete(root);
      }
    };
    group.count++;
    group.observer.observe(img);
  }
  return { mounted: bind, updated: bind, beforeUnmount: dispose };
}

const catalogAdult =
  /R[- ]?18|18\+|NSFW|性奴|调教|洗脑|强制爱|色情|性爱|淫|催眠|NTR|萝莉|肉卡|乱伦|黄油|聊骚|潜规则|魅魔|隐奸|背德|后宫|人妻/i;
const catalogContact =
  /https?:|\d{7,}|(?:投稿|反馈|朋友|聊天|进|加|测试|催更|交流|联系|勾搭)群|群聊|群号|加群|进群|联系方式|qq[:：]/i;
function catalogLabels(genre, tags, name, users) {
  return [
    ...new Set(
      [genre, ...tags]
        .map((t) => t.trim().replace(/^[#＃]+|[,，、]+$/g, ""))
        .filter(
          (t) =>
            t !== "其他" &&
            t !== name &&
            !users.has(t.toLowerCase()) &&
            t.length <= 12 &&
            /[\p{L}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(t) &&
            !catalogAdult.test(t) &&
            !catalogContact.test(t) &&
            !/^(?:RP-?Hub|科技杯|古风杯|古代杯|v?[\d.]+)$/i.test(t),
        ),
    ),
  ];
}

// Only the display copy is condensed. The original tags and list_copy remain intact.
function prepareCatalog(data) {
  // Local front-page picks use stable IDs so refreshing the sample won't change
  // which cover is paired with a title. Missing picks simply drop out.
  const picks = [
    "21843571-13ee-4ac8-83fb-00e878c20211", // 天穹九层
    "563c2f2a-a7c9-42c6-ac54-244d861bc289", // 在旧电脑里苏醒的未来 AI
    "24178578-68c9-4f95-a050-923f91d92581", // 昆仑镜主与三界中转站
    "4095021a-2a81-4a6f-85b0-3c47a8d19cc2", // 晓之夜歌
    "c6cca55e-2926-47c2-86f4-51cb7eefb69f", // 都市修仙模拟器
    "eeef34bd-a37f-47d6-9b8e-fc44831ca676", // 霜翼同行
    "9f726789-c198-477d-85e3-701d663e4604", // 这是最好的时代，也是最坏的时代
    "045edeba-c73f-4ee6-b477-d037eed24bbf", // 万界圆梦师
    "69babf2e-9481-417a-977a-fe9eff72aeb7", // 龙族
    "ec24ce1d-68eb-4c9e-adf3-8cb9d2de1061", // 你的世界
    "b8cba4b8-1bc3-446b-8884-e4f110861db8", // 月亮计划大世界
    "96867e8a-a6b6-473d-8ea3-a6d609584ea7", // 烛龙
  ];
  const users = new Set(data.map((c) => c.uploader_username?.toLowerCase()));
  const colors = [
    "#865571",
    "#5260a0",
    "#4f7971",
    "#855e48",
    "#596d8a",
    "#705795",
  ];
  const dateFormat = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
  });

  function excerpt(source, card) {
    const clean = source
      .replace(
        /【(?:本卡性质|作品定位|卡片信息|游玩说明|作品说明|故事背景|世界|v[\d.]+[^】]*)】/gi,
        "",
      )
      .replace(
        /(?:[^。！？\n]{0,28}(?:加群|进群|反馈群|测试催更群|群聊|交流群|反馈请加))\s*[:：]?\s*\d{6,}/g,
        " ",
      )
      .replace(/\s+/g, " ")
      .trim();
    // 按句末标点断句。不用后行断言：iOS 16.4 以前的 Safari 不认识，整个脚本都会失效。
    const sentences = (clean.match(/[^。！？]*[。！？]|[^。！？]+$/gu) || [])
      .map((s) => s.trim())
      .filter(
        (s) =>
          s &&
          !catalogContact.test(s) &&
          !catalogAdult.test(s) &&
          !/^(?:v?\d+(?:\.\d+)+[：:\s]?|更新[：，]|修复|优化|感谢|关注|反馈|更多卡|【更新|建议使用电脑)/i.test(
            s,
          ),
      );
    const copy = sentences.join("");
    if (copy.length && !/^(?:ui)?修复/i.test(copy)) return copy;
    const facts = [];
    if (card.worldbook_entry_count)
      facts.push("世界书 " + card.worldbook_entry_count + " 条");
    if (card.ui_template_count)
      facts.push("UI 模板 " + card.ui_template_count + " 个");
    if (!facts.length && card.downloads_count)
      facts.push(
        "已下载 " + card.downloads_count.toLocaleString("zh-CN") + " 次",
      );
    return facts.join(" · ") || copy;
  }

  const vocabulary = [
    "开放世界", "角色扮演", "世界书", "沙盒", "多结局", "生存",
    "废土", "建造", "纯爱", "都市", "慢热", "工具",
  ];
  return data.map((c, i) => {
    const user = c.uploader_username || "匿名";
    const g = c.discovery_genre || "其他";
    const rawText = c.list_copy?.excerpt || "";
    const tags = c.tags || c.list_copy?.tags || [];
    const labels = catalogLabels(g, tags, c.name, users);
    // 从标题或文案推断的题材仅用于阅读提示和相似推荐，服务端按标签查不到它们。
    const hints = labels.length ? [] : vocabulary.filter(t => c.name.includes(t) || rawText.includes(t));
    const hay = [user, c.name, g, rawText, c.list_copy?.intro, ...tags].join(" ").toLowerCase();
    const pick = picks.indexOf(c.id);
    const date = new Date(c.updated_at || c.created_at);
    // Uncurated works stay available, including in search and the original feeds.
    const order =
      pick >= 0 ? pick : picks.length + i + (catalogAdult.test(hay) ? data.length : 0);
    return {
      ...c,
      featured: isFeaturedCard(c),
      user,
      g,
      labels,
      hints,
      rawText,
      hay,
      order,
      text: c.list_copy?.has_note ? rawText : excerpt(rawText, c),
      date: Number.isFinite(date.getTime()) ? dateFormat.format(date) : "",
      cover: c.sample?"/samples/" + c.id + ".webp":"/api/cards/"+encodeURIComponent(c.id)+"/thumbnail?w=480",
      ratio:c.ratio||0.72,
      color: colors[user.codePointAt(0) % colors.length],
    };
  });
}

// Works that share themes with a card, for the bottom of its detail page.
function cardTopics(card) {
  return card.labels?.length ? card.labels : card.hints || [];
}

// Rarer shared tags count for more than common ones; the same setting, a UI
// of its own and a comparable world book add a little. The author's other
// works are left to the author page, so they are not repeated here.
function similarWorks(card, cards, limit = 6) {
  // 审核员、作者可在其他列表读到待审和退回作品，公开推荐只用在架作品。
  cards = cards.filter(c => !c.review_status || c.review_status === "approved");
  const seen = new Map();
  for (const c of cards)
    for (const t of new Set(cardTopics(c))) seen.set(t, (seen.get(t) || 0) + 1);
  const total = Math.max(cards.length, 1);
  const mine = new Set(cardTopics(card));
  const size = (c) => Math.log10(1 + (c.worldbook_entry_count || 0));
  const pool = cards.filter(
    (c) =>
      c.id !== card.id &&
      !(card.uploader_user_id && c.uploader_user_id === card.uploader_user_id),
  );
  const ranked = pool
    .map((c) => {
      const shared = [...new Set(cardTopics(c))]
        .filter((t) => mine.has(t))
        .map((t) => [t, Math.log(1 + total / (seen.get(t) || 1))])
        .sort((x, y) => y[1] - x[1]);
      let score = shared.reduce((n, [, w]) => n + w, 0);
      if (card.g && card.g !== "其他" && c.g === card.g) score += 0.6;
      if (card.ui_template_count && c.ui_template_count) score += 0.3;
      score -= 0.15 * Math.abs(size(c) - size(card));
      return { card: c, score, why: shared.slice(0, 2).map(([t]) => t) };
    })
    .filter((x) => x.why.length)
    .sort((x, y) => y.score - x.score || (x.card.order ?? 0) - (y.card.order ?? 0))
    .slice(0, limit);
  // A card with rare tags may find few matches; fill from its setting.
  if (ranked.length < limit && card.g && card.g !== "其他") {
    const chosen = new Set(ranked.map((x) => x.card.id));
    pool
      .filter((c) => c.g === card.g && !chosen.has(c.id))
      .sort((x, y) => (y.favorite_count || 0) - (x.favorite_count || 0))
      .slice(0, limit - ranked.length)
      .forEach((c) => ranked.push({ card: c, score: 0, why: [card.g] }));
  }
  return ranked;
}
