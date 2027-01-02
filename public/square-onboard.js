// 小R 的 12 步导览。进度点和上方章节共用同一条路线。
// 仅在初次访问首页时显示一行邀请。沿用旧记录，只有主动选择导览才会加载小R。
// 工作台的投稿窗口和审核台各有一段讲解，只在点“小R 讲解”时出现。
// 系统要求减少动态效果时，只保留淡入淡出。
(function () {
  const KEY = "wanxiang-onboard-v1";
  const PLAZA = "wanxiang-preview-1";
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const ART = "/mascot/r3/";
  const V = "?v=1";

  // Decided once, before the plaza saves anything on this visit: a first visit has
  // neither the guide's record nor the plaza's own settings. Without working storage
  // we could not remember having shown it, so it is never shown by itself.
  const firstVisit = (() => {
    try {
      localStorage.setItem("wanxiang-probe", "1");
      localStorage.removeItem("wanxiang-probe");
      return localStorage.getItem(KEY) === null && localStorage.getItem(PLAZA) === null;
    } catch {
      return false;
    }
  })();

  let root = null;
  let vm = null;
  let index = 0;
  let steps = [];
  let solo = "";
  let previousFocus = null;
  let busy = false;
  let followTimer = 0;
  let scrollFrame = 0;
  // 讲到的控件自己变大变小时（预览载完内容、图片加载），光圈跟着它变。
  let sizeWatch = null;
  const watchSize = (el) => {
    sizeWatch?.disconnect();
    sizeWatch = null;
    if (!el || typeof ResizeObserver !== "function") return;
    sizeWatch = new ResizeObserver(() => onScroll());
    sizeWatch.observe(el);
  };

  const mark = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ done: true, at: Date.now() }));
    } catch {}
  };
  const seen = () => {
    try {
      return !!JSON.parse(localStorage.getItem(KEY))?.done;
    } catch {
      return true;
    }
  };
  const wait = (ms) => new Promise((r) => setTimeout(r, calm.matches ? Math.min(ms, 80) : ms));
  const phone = () => innerWidth <= 820;
  const sprite = (mood) => window.SquareMate?.src(mood) || `${ART}${mood}.webp${V}`;
  const face = (mood) => window.SquareMate?.faceOf?.(mood) || window.SquareMate?.face || `${ART}face.webp${V}`;
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  const pick = (...selectors) => {
    for (const s of selectors) {
      const found = [...document.querySelectorAll(s)].find(visible);
      if (found) return found;
    }
    return null;
  };
  const withText = (selector, text) =>
    [...document.querySelectorAll(selector)].find((el) => visible(el) && el.textContent.includes(text)) || null;
  const host = () => typeof SquareAPI !== "undefined" && SquareAPI.host?.origin != null;

  const CHAPTERS = [
    ["home", "广场"],
    ["explore", "探索"],
    ["filters", "筛选"],
    ["reader", "作品"],
    ["draw", "抽卡"],
    ["charts", "榜单"],
    ["events", "赛事"],
    ["mine", "我的"],
  ];

  function tourSteps() {
    const home = { ch: "home", tab: "广场" };
    const reader = { ch: "reader", tab: "探索", dialog: "reader" };
    const mine = { ch: "mine", tab: "收藏" };
    return [
      { ...home, mood: "hi", title: "新卡到啦！", target: () => pick("#newest .rail-title", ".jumpbar"),
        text: "我每次都先看这排，专挑刚上架的新故事。" },
      { ...home, mood: "surprise", title: "咦，这张卡更新了", target: () => pick("#releases .rail-title", ".key-releases"),
        text: "老朋友会在这儿冒头，说不定多了个新开场呢。" },
      { ch: "explore", tab: "探索", mood: "search", title: "记不清卡名？", target: () => pick(".search"),
        text: "还记得作者，或者一个标签吗？搜搜看！" },
      { ch: "filters", tab: "探索", dialog: "filters", mood: "think", title: "挑个口味吧", target: () => pick(".wx-refine .wx-tag-list", ".wx-refine .wx-tool-row"),
        text: "西幻，再加一条龙！你想搭哪几个标签？" },
      { ...reader, mood: "game", title: "开场白就在这儿！", target: () => pick(".rd-open-sec .wx-frame-block", ".rd-open-sec .wx-frame", ".rd-open-sec"),
        text: "点进作品就能直接玩开场，放心点！不会发消息。" },
      { ...reader, mood: "shy", title: "这张，想留着！", target: () => pick(".rd-bottom .rd-save"),
        text: "点一下收藏，下次就不用翻遍广场找它啦。" },
      { ...reader, mood: "letsgo", title: "带回去接着玩", target: () => pick(".rd-bottom .rd-get"),
        text: () =>
          host()
            ? "点「导入 RP-Hub」，确认后它就在角色库里等你啦！"
            : "点「下载角色卡」，再导入 RP-Hub 就能玩啦！" },
      { ch: "draw", tab: "抽卡", mood: "card", title: "今天手气怎么样？", target: () => pick(".wx-draw-actions"),
        text: "来抽一张吧，我也好奇会遇见谁！" },
      { ch: "charts", tab: "排行榜", mood: "pride", title: "大家都在玩什么？", target: () => pick(".board-tabs"),
        text: "我爱逛今日榜，看看哪张新面孔冲上来了！" },
      { ch: "events", tab: "赛事", mood: "cheer", title: "来给作者加个油！", target: () => pick(".ev-hero", ".ev-head"),
        text: "同一道题，大家能写出多少种故事？去赛场看看吧。" },
      { ...mine, mood: "success", title: "刚才那张卡呢？",
        target: () => phone() ? pick(".mine-tabs") : pick('aside nav button[title="浏览足迹"]', 'aside nav button[title="我的收藏"]'),
        text: "忘了收藏？去足迹里找找，它还在呢！" },
      { ...mine, mood: "invite", title: "好啦，换你带路！",
        target: () => phone() ? pick(".wx-person") : pick(".wx-account"),
        text: "想再逛一圈，就来「我的空间」喊我。玩得开心呀！" },
    ];
  }

  // Studio guides, shown only when someone asks for them there.
  const SOLO = {
    upload: () => [
      { mood: "point", title: "投稿流程", target: () => pick(".author-upload-dialog .st-steps"),
        text: "先选投到哪个区、写给谁看，再读须知，最后选文件送审。第一次投稿的作者，中间还要答 6 道小题完成认证。" },
      { mood: "think", title: "两个区怎么选", target: () => pick(".author-upload-dialog .zone-pick"),
        text: "想要收益和推荐就投收益区，审得比较严。只想分享就投无收益区，没有恶意脚本和敏感内容，基本都能过！" },
      { mood: "think", title: "先对照审核标准",
        target: () => pick(".author-upload-dialog .author-upload-rules", ".author-upload-dialog ol:not(.st-steps)"),
        text: "这里写的是最常见的退回原因。投稿前对照一遍，能少走弯路。" },
      { mood: "cheer", title: "等你的作品！", final: true, target: () => null,
        text: "送审后可以在「我的作品」看进度。被退回也别担心，原因会写清楚，改好再送审就行。" },
    ],
    review: () => [
      { mood: "point", title: "两队作品分开审", target: () => pick(".mod-tabs"),
        text: "收益区照常审。无收益区没查出问题的会自动上架，查到东西的才来快审，看安全就行。补档、下架、退回、冷静期和超时记录也在这里切换。" },
      { mood: "think", title: "感叹号是提醒", target: () => pick(".scan-brief", ".scan-report"),
        text: "带脚本的卡会自动检查，写明有什么动作、从哪个网站加载。认得是谁的网站就放心，拿不准再点开看代码。" },
      { mood: "think", title: "先预览，再决定", target: () => pick(".mod-actions"),
        text: "预览里能看开场、设定和 UI 模板，详情底部也能直接通过或退回。" },
      { mood: "write", title: "退回要写原因", target: () => pick(".mod-actions .mod-reject"),
        text: "至少 10 个字，作者能看到。作者改好后，作品会回到这个队列。" },
    ],
  };

  // The overlay has to live in whichever modal dialog is open, or it would sit under it.
  function dock(target) {
    const where = target || document.querySelector("dialog[open]") || document.body;
    if (root && root.parentNode !== where) where.appendChild(root);
  }

  function close() {
    if (!root) return;
    clearTimeout(followTimer);
    watchSize(null);
    removeEventListener("keydown", onKey, true);
    removeEventListener("resize", layout);
    removeEventListener("scroll", onScroll, true);
    const node = root;
    root = null;
    document.documentElement.classList.remove("xr-guiding");
    busy = false;
    node.classList.add("ob-leaving");
    setTimeout(() => node.remove(), calm.matches ? 0 : 420);
    previousFocus?.focus?.({ preventScroll: true });
    window.dispatchEvent(new CustomEvent("square-guide", { detail: { open: false } }));
  }

  function onKey(e) {
    if (!root) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (root.dataset.stage === "tour" && !busy) {
      if (e.key === "ArrowRight") (e.preventDefault(), e.stopPropagation(), go(1));
      else if (e.key === "ArrowLeft") (e.preventDefault(), e.stopPropagation(), go(-1));
    }
  }

  // Any scrolling, in the page or in a dialog, moves the spotlight with it.
  function onScroll() {
    if (scrollFrame || !root) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      if (!busy) layout();
    });
  }

  // Pages can still shift after a step appears (pictures load, a work restores where it
  // was read). Check a few times; if the control has gone off screen, bring it back.
  function follow() {
    clearTimeout(followTimer);
    let tries = 0;
    const check = () => {
      if (!root || root.dataset.stage !== "tour" || busy) return;
      const t = steps[index]?.target();
      if (t) {
        const r = t.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) t.scrollIntoView({ block: "center", behavior: "auto" });
      }
      layout();
      if (++tries < 4) followTimer = setTimeout(check, 450);
    };
    followTimer = setTimeout(check, 450);
  }

  function mount() {
    previousFocus = document.activeElement;
    root = document.createElement("div");
    root.className = "ob";
    document.documentElement.classList.add("xr-guiding");
    root.dataset.stage = "tour";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "ob-step-title");
    root.innerHTML = `
      <div class="ob-hole" aria-hidden="true"></div>
      <section class="ob-panel" aria-live="polite">
        <img class="ob-sprite" alt="小R" src="${sprite("hi")}">
        <div class="ob-card">
          <div class="ob-chapters" role="group" aria-label="导览章节"></div>
          <div class="ob-progress"><img class="ob-face" src="${face("hi")}" alt=""><span class="ob-dots"></span><b class="ob-count"></b></div>
          <h2 class="ob-title" id="ob-step-title"></h2>
          <p class="ob-text"></p>
          <div class="ob-nav">
            <button type="button" class="ob-end">结束导览</button>
            <button type="button" class="ob-prev">上一步</button>
            <button type="button" class="ob-next">下一步</button>
          </div>
        </div>
      </section>`;
    dock();
    root.querySelector(".ob-end").addEventListener("click", () => close());
    root.querySelector(".ob-prev").addEventListener("click", () => go(-1));
    root.querySelector(".ob-next").addEventListener("click", () => go(1));
    root.querySelector(".ob-chapters").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-ch]");
      if (b && !busy) jump(b.dataset.ch);
    });
    addEventListener("keydown", onKey, true);
    addEventListener("resize", layout);
    addEventListener("scroll", onScroll, true);
    window.dispatchEvent(new CustomEvent("square-guide", { detail: { open: true } }));
  }

  // Go to the place a step happens: close what is in the way, change page, open a work
  // or the filter sheet.
  async function arrive(step) {
    if (!vm || !step.tab) return;
    const active = root;
    const want = step.dialog || "";
    const reading = vm.panel?.open && vm.detailOpen;
    const filtering = vm.panel?.open && vm.modal === "高级筛选";
    if (vm.panel?.open && !(want === "reader" && reading) && !(want === "filters" && filtering)) {
      dock(document.body);
      if (reading) vm.closeReader();
      else vm.panel.close();
      await wait(460);
      if (active !== root) return;
    }
    if (vm.tab !== step.tab) {
      vm.go(step.tab);
      await wait(560);
      if (active !== root) return;
    }
    if (want === "reader" && !(vm.panel?.open && vm.detailOpen)) {
      // An automatic tour never opens a restricted card or an age prompt. It prefers a
      // work whose file is really here (the local preview also shows some online samples
      // that only have their description), so the download step shows the real button.
      const eligible = (c) => c && !c.is_r18 && (!c.review_status || c.review_status === "approved");
      const real = (c) => eligible(c) && !c.sample;
      const pool = [vm.previewExample, ...(vm.results || []), ...(vm.cards || [])];
      const first = pool.find(real) || pool.find(eligible);
      if (first) {
        vm.detail(first);
        await wait(600);
        if (active !== root) return;
      }
    }
    if (want === "filters" && !(vm.panel?.open && vm.modal === "高级筛选")) {
      vm.open("高级筛选");
      await wait(560);
      if (active !== root) return;
    }
    dock();
  }

  async function begin(at = 0, list) {
    if (!root) return;
    solo = list ? solo : "";
    steps = list || tourSteps();
    root.classList.toggle("ob-solo", !!list);
    index = Math.max(0, Math.min(at, steps.length - 1));
    await show(1);
  }

  function jump(ch) {
    const at = steps.findIndex((s) => s.ch === ch);
    if (at < 0) return;
    index = at;
    show(1);
  }

  function go(dir) {
    if (busy) return;
    const next = index + dir;
    if (next >= steps.length) {
      if (!solo && vm?.tab !== "广场") vm?.go("广场");
      return close();
    }
    if (next < 0) return;
    index = next;
    show(dir);
  }

  async function show(dir) {
    if (!root) return;
    const active = root;
    busy = true;
    root.classList.add("ob-moving");
    let step, target;
    for (;;) {
      step = steps[index];
      await arrive(step);
      if (active !== root) return;
      target = step.target();
      if (target || step.final) break;
      // This control is not on screen here: pass over it in the direction we were going.
      const next = index + (dir || 1);
      if (next < 0 || next >= steps.length) {
        busy = false;
        return next < 0 ? show(1) : close();
      }
      index = next;
    }
    if (target) {
      target.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" });
      await wait(380);
    }
    if (active !== root) return;
    // 只预取下一步，首次打开广场不下载整套表情。
    const nextMood = steps[index + 1]?.mood;
    if (nextMood) {
      new Image().src = sprite(nextMood);
      new Image().src = face(nextMood);
    }
    const last = index === steps.length - 1;
    const card = root.querySelector(".ob-card");
    root.querySelector(".ob-title").textContent = step.title;
    root.querySelector(".ob-text").textContent = typeof step.text === "function" ? step.text() : step.text;
    root.querySelector(".ob-count").textContent = `${index + 1} / ${steps.length}`;
    root.querySelector(".ob-dots").innerHTML = steps
      .map((_, i) => `<i class="${i === index ? "now" : i < index ? "past" : ""}"></i>`)
      .join("");
    const chapters = root.querySelector(".ob-chapters");
    if (step.ch) {
      const reached = CHAPTERS.findIndex(([id]) => id === step.ch);
      chapters.innerHTML = CHAPTERS.map(
        ([id, label], i) =>
          `<button type="button" data-ch="${id}" class="${id === step.ch ? "now" : i < reached ? "past" : ""}"` +
          `${id === step.ch ? ' aria-current="step"' : ""}>${label}</button>`,
      ).join("");
      const current = chapters.querySelector(".now");
      if (current) chapters.scrollLeft = current.offsetLeft - chapters.offsetLeft - (chapters.clientWidth - current.offsetWidth) / 2;
    } else chapters.innerHTML = "";
    root.querySelector(".ob-prev").disabled = index === 0;
    root.querySelector(".ob-next").textContent = last ? (step.ch ? "开始逛广场" : "知道啦") : "下一步";
    // 换一步就换一个表情：第一次跳出来，之后轻轻换上（不再每步都从下面弹一次）；
    // 进度条旁的小头像跟着换成同一个表情。
    const img = root.querySelector(".ob-sprite");
    const src = sprite(step.mood);
    if (!img.src.endsWith(src)) {
      const first = !img.dataset.shown;
      img.classList.remove("ob-pop", "ob-change");
      void img.offsetWidth;
      img.src = src;
      img.dataset.shown = "1";
      img.classList.add(first ? "ob-pop" : "ob-change");
    }
    const mini = root.querySelector(".ob-face");
    const faceSrc = face(step.mood);
    if (mini && !mini.src.endsWith(faceSrc)) {
      mini.classList.remove("ob-change");
      void mini.offsetWidth;
      mini.src = faceSrc;
      mini.classList.add("ob-change");
    }
    card.classList.remove("ob-swap");
    void card.offsetWidth;
    card.classList.add("ob-swap");
    root.classList.toggle("ob-final", !target);
    watchSize(target);
    layout();
    root.classList.remove("ob-moving");
    busy = false;
    follow();
    root.querySelector(".ob-next").focus({ preventScroll: true });
  }

  function layout() {
    if (!root || root.dataset.stage !== "tour") return;
    const step = steps[index];
    const target = step?.target();
    const hole = root.querySelector(".ob-hole");
    const panel = root.querySelector(".ob-panel");
    const pad = 8;
    if (!target) {
      hole.style.cssText = "left:50%;top:50%;width:0;height:0";
      panel.style.cssText = "";
      panel.dataset.side = "center";
      panel.dataset.peek = "top";
      return;
    }
    const r = target.getBoundingClientRect();
    const x = Math.max(2, r.left - pad), y = Math.max(2, r.top - pad);
    const w = Math.max(0, Math.min(innerWidth - 2, r.right + pad) - x);
    const h = Math.max(0, Math.min(innerHeight - 2, r.bottom + pad) - y);
    hole.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px`;
    const pw = Math.min(400, innerWidth - 24);
    const ph = panel.querySelector(".ob-card")?.offsetHeight || 240;
    if (phone()) {
      // Phones: the panel sits at the bottom, or above a target in the lower part of the screen.
      const low = r.top > innerHeight * 0.55 || (r.bottom + ph + 36 > innerHeight && r.top > ph + 36);
      panel.dataset.side = low ? "above" : "bottom";
      // If the full sprite would cover the highlighted control, keep her face in the card.
      const space = (low ? r.top - 18 : innerHeight - r.bottom - 14) - ph;
      panel.dataset.peek = space < 156 ? "none" : "top";
      panel.style.cssText = low
        ? `left:12px;right:12px;bottom:${Math.round(Math.max(innerHeight - r.top + 18, 14))}px`
        : "left:12px;right:12px;bottom:calc(14px + env(safe-area-inset-bottom))";
      return;
    }
    let left = r.right + 28;
    let side = "right";
    if (left + pw > innerWidth - 16) {
      left = r.left - pw - 28;
      side = "left";
    }
    if (left < 16) {
      left = Math.min(Math.max(16, r.left + r.width / 2 - pw / 2), innerWidth - pw - 16);
      side = r.bottom + ph + 40 < innerHeight ? "below" : "above";
    }
    let top =
      side === "below" ? r.bottom + 24 : side === "above" ? r.top - ph - 24 : r.top + r.height / 2 - ph / 2;
    top = Math.min(Math.max(16, top), innerHeight - ph - 16);
    panel.dataset.side = side;
    // 小R peeks over the card when there is room above it, otherwise beside it, never on
    // the side of the highlighted control. With no room anywhere, only her face shows.
    let peek = "top";
    if (top <= 200 || side === "below") {
      const fits = { left: left >= 180, right: left + pw + 180 <= innerWidth };
      const away = side === "left" ? "left" : side === "right" ? "right" : fits.right ? "right" : "left";
      peek = fits[away] ? away : "none";
    }
    panel.dataset.peek = peek;
    panel.style.cssText = `left:${Math.round(left)}px;top:${Math.round(top)}px;width:${pw}px`;
  }

  // 保留横幅、「我的空间」和关于页的入口。点一次直接进入第一步。
  function start(app, { force = false } = {}) {
    if (root || (!force && seen())) return;
    tour(app);
  }

  function maybeStart(app) {
    if (!firstVisit || seen() || !app?.home || app.panel?.open) return;
    if (location.hash.startsWith("#card/") || /^\/(card|author|template)\//.test(location.pathname) ||
        app.detailOpen || app.writer || app.externalCard) return;
    // 邀请放在页面里，不占用公告的弹窗。出现时就记住，忽略或跳过后都不会再问。
    mark();
    app.guideInvite = true;
  }

  function tour(app, ch = "home") {
    vm = app || vm;
    if (vm?.noticeShown) return;
    if (root) close();
    if (vm) vm.guideInvite = false;
    mark();
    mount();
    const at = Math.max(0, tourSteps().findIndex((s) => s.ch === ch));
    begin(at);
  }

  // A studio guide, when someone asks for it.
  function run(id) {
    if (!SOLO[id] || root) return false;
    solo = id;
    mount();
    begin(0, SOLO[id]());
    return true;
  }

  const chapters = () => CHAPTERS.map(([id, label]) => ({ id, label }));

  window.SquareOnboard = { start, maybeStart, tour, run, seen, chapters, close, auto: () => false };
})();
