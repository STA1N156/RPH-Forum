// Motion for 万相广场. Every helper here is optional polish: without the
// browser API, or when the reader asks for less motion, the page behaves
// exactly as it did before and every action completes immediately.
(function () {
  const root = document.documentElement;
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const canMorph = () =>
    typeof document.startViewTransition === "function" && !calm.matches;

  // Covers fade in once decoded instead of popping from an empty tile.
  root.classList.add("wx-fade-ready");
  const reveal = (img) => img.classList.add("wx-in");
  for (const type of ["load", "error"])
    document.addEventListener(
      type,
      (e) => e.target?.tagName === "IMG" && reveal(e.target),
      true,
    );
  // Safety net: never leave an image hidden if an event was missed.
  setTimeout(() => {
    for (const img of document.querySelectorAll("img:not(.wx-in)"))
      if (img.complete && img.hasAttribute("src")) reveal(img);
    root.classList.add("wx-settled");
  }, 2600);

  // The element the reader pressed, so the morph starts from that copy of a
  // card when the same work appears on several shelves.
  let pressed = null;
  document.addEventListener(
    "pointerdown",
    (e) => {
      pressed = e.target.closest?.("[data-id]") || null;
    },
    true,
  );

  function onScreen(el) {
    const r = el.getBoundingClientRect();
    return (
      r.width > 8 &&
      r.height > 8 &&
      r.bottom > 0 &&
      r.right > 0 &&
      r.top < innerHeight &&
      r.left < innerWidth
    );
  }

  // The visible cover image of a work in the page, outside any dialog.
  // 打开一张卡时，过渡和详情页会先后各找一次封面。刚找到的直接复用，免得第二次又强制整页排版。
  let found = { id: "", img: null, at: 0 };
  function cover(id) {
    if (!id) return null;
    if (found.id === id && found.img?.isConnected && Date.now() - found.at < 400) return found.img;
    const img = findCover(id);
    found = { id, img, at: Date.now() };
    return img;
  }
  function findCover(id) {
    const list = [];
    if (pressed?.isConnected && pressed.dataset.id === id) list.push(pressed);
    list.push(...document.querySelectorAll(`[data-id="${CSS.escape(id)}"]`));
    for (const el of list) {
      if (el.closest("dialog")) continue;
      const img = el.querySelector("img");
      if (img && onScreen(img)) return img;
    }
    return null;
  }

  const pick = (target) =>
    typeof target === "function"
      ? target()
      : typeof target === "string"
        ? document.querySelector(target)
        : target;

  function settle(img) {
    if (!img || img.tagName !== "IMG" || img.complete) return null;
    return Promise.race([
      img.decode().catch(() => {}),
      new Promise((r) => setTimeout(r, 160)),
    ]);
  }

  // 过渡随时让位给下一次操作：旧的立刻收尾，新的马上开始，不排队，也不吞点击。
  let running = null;
  function interrupt() {
    const active = running;
    if (!active) return;
    running = null;
    active.transition.skipTransition?.();
    active.clean();
  }
  function track(transition, clean) {
    const entry = { transition, clean };
    running = entry;
    const done = () => {
      if (running !== entry) return;
      running = null;
      clean();
    };
    transition.finished.then(done, done);
    return entry;
  }
  // 过渡期间浏览器显示的是截图，底下的按钮点不到，这一下会落在 <html> 上白白丢掉。
  // 所以一按下就结束过渡；触屏的点击随后会落到真按钮上，鼠标的点击要替它转交。
  let pressedThrough = false;
  document.addEventListener(
    "pointerdown",
    (e) => {
      pressedThrough = !!running && e.target === root;
      if (running) interrupt();
    },
    true,
  );
  document.addEventListener(
    "click",
    (e) => {
      if (!pressedThrough) return;
      pressedThrough = false;
      if (e.target !== root && e.target !== document.body) return;
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("a,button,label,summary,[role=button],[data-id]");
      if (!target) return;
      e.stopImmediatePropagation();
      target.click();
    },
    true,
  );
  document.addEventListener("wheel", () => running && interrupt(), { capture: true, passive: true });
  // 重活（作品里的前端预览、取色）等过渡放完再做，动画期间主线程是空的。
  function idle(limit = 700) {
    if (calm.matches) return Promise.resolve();
    const active = running?.transition.finished;
    const settled = active ? active.catch(() => {}) : new Promise((r) => setTimeout(r, 240));
    return Promise.race([settled, new Promise((r) => setTimeout(r, limit))]);
  }

  // 弹窗一开一关，浏览器都要把背后整页的样式重算一遍，列表翻得越长越慢。
  // 弹窗开着时底页不能滚动，就把屏幕外的栏目和卡片按原高度冻住，这一遍只算看得见的部分。
  let held = [];
  let holdTurn = 0;
  const free = ([el]) => {
    el.style.height = "";
    el.style.contentVisibility = "";
  };
  function hold(main) {
    if (held.length || !main?.querySelectorAll || !window.CSS?.supports?.("content-visibility", "hidden") || !CSS.supports("selector(:modal)")) return;
    holdTurn++;
    for (const el of main.querySelectorAll(".plaza > .rail, .shelf .column > *, .board-list > *")) {
      const { top, bottom, height } = el.getBoundingClientRect();
      const away = Math.max(-bottom, top - innerHeight);
      if (height && away > 40) held.push([el, height, away]);
    }
    held.sort((a, b) => a[2] - b[2]);
    for (const [el, height] of held) {
      el.style.height = height + "px";
      el.style.contentVisibility = "hidden";
    }
  }
  // 要重新排列或滚动底页时马上全部放开，免得露出空白。
  function letGo() {
    holdTurn++;
    held.splice(0).forEach(free);
  }
  // 弹窗关上、动画放完，再从离屏幕最近的开始一小批一小批放开。
  function thaw() {
    if (!held.length || document.querySelector("dialog:modal")) return;
    const turn = ++holdTurn;
    const next = () => {
      if (turn !== holdTurn) return;
      held.splice(0, 8).forEach(free);
      if (held.length) setTimeout(next, 30);
    };
    idle(1500).then(next);
  }
  window.addEventListener?.("resize", letGo);

  // Run `update` inside a view transition. `from` names the element in the
  // current state, `to` the element that should carry the name afterwards.
  function morph(update, { from = null, to = null, kind = "open" } = {}) {
    // 手机上来回切卡只移动新卡的封面和标题。避免同时截取整个页面、
    // 全屏弹窗和开场白 iframe 的前后两份画面。
    if (innerWidth <= 820 && (kind === "next" || kind === "prev")) {
      interrupt();
      return Promise.resolve(update()).then((result) => {
        if (!calm.matches) {
          const hero = document.querySelector("dialog.rd-window[open] .rd-hero");
          hero?.animate?.(
            [
              { transform: kind === "next" ? "translateX(22px)" : "translateX(-22px)", opacity: 0.76 },
              { transform: "none", opacity: 1 },
            ],
            { duration: 210, easing: SETTLE_EASE },
          );
        }
        return result;
      });
    }
    interrupt();
    if (!canMorph()) return Promise.resolve(update());
    let source = pick(from);
    if (source && !onScreen(source)) source = null;
    let target = null;
    root.dataset.morph = kind;
    if (source) source.style.viewTransitionName = "wx-cover";
    const t = document.startViewTransition(async () => {
      if (source) source.style.viewTransitionName = "";
      await update();
      // 等内容的时候已经被下一次操作打断，就不再给新元素挂过渡名字。
      target = source && running === entry ? pick(to) : null;
      if (target && onScreen(target)) {
        target.style.viewTransitionName = "wx-cover";
        await settle(target);
      } else target = null;
    });
    const entry = track(t, () => {
      if (source) source.style.viewTransitionName = "";
      if (target) target.style.viewTransitionName = "";
      delete root.dataset.morph;
    });
    return t.updateCallbackDone.catch(() => {});
  }

  // A gentle cascade for content that was just replaced in place.
  function cascade(nodes) {
    if (calm.matches) return;
    Array.from(nodes)
      .slice(0, 12)
      .forEach((el, i) =>
        el.animate?.(
          [
            { opacity: 0, transform: "translateY(10px) scale(.985)" },
            { opacity: 1, transform: "none" },
          ],
          {
            duration: 420,
            delay: i * 34,
            easing: "cubic-bezier(.2,.8,.2,1)",
            fill: "backwards",
          },
        ),
      );
  }

  function rise(el) {
    if (calm.matches || !el?.animate) return;
    el.animate(
      [
        { opacity: 0, transform: "translateY(8px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 260, easing: "cubic-bezier(.2,.8,.2,1)" },
    );
  }

  // 换页：广场里每次切换页面，主栏都滑进来一下。tab 是侧栏或底栏换页（淡入上浮），
  // forward 是往里走（首页点精选、点作者，从右侧进），back 是返回（从左侧进）。
  function enter(el, dir = "tab") {
    if (calm.matches || !el?.animate) return;
    const from =
      dir === "back" ? "translateX(-16px)" : dir === "forward" ? "translateX(16px)" : "translateY(10px)";
    el.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: "none" }], {
      duration: dir === "tab" ? 240 : 280,
      easing: "cubic-bezier(.2,.8,.2,1)",
    });
  }

  // 换大页面（广场、探索、榜单、我的……）：新页面像一笔刷子从左往右刷开，边缘不规则；
  // 旧页面同时往右退一点、淡下去，新页面从左边滑进来定住。返回时整套方向反过来。
  // 侧栏里高亮的那一格会跟着滑到新的一项（手机是底栏）。只动位移和透明度，不用滤镜。
  // 不支持页面过渡的浏览器只给新页面一个淡入滑入；系统要求减少动态效果时不动。
  const sweep = () => (innerWidth <= 820 ? 320 : 400);
  const SWEEP_EASE = "cubic-bezier(.4,.1,.2,1)";
  const SETTLE_EASE = "cubic-bezier(.2,.8,.25,1)";
  function swapFrames(dir) {
    const s = dir === "rtl" ? -1 : 1;
    return {
      old: [
        { transform: "translateX(0)", opacity: 1 },
        { transform: "translateX(" + 3 * s + "%)", opacity: 0.35 },
      ],
      fresh: [
        { transform: "translateX(" + -3 * s + "%)", maskPosition: dir === "rtl" ? "0% 0" : "100% 0" },
        { transform: "translateX(0)", maskPosition: dir === "rtl" ? "100% 0" : "0% 0" },
      ],
    };
  }
  // 不支持页面过渡时：新页面从刷子来的方向滑进、淡入。
  function brush(el, dir = "ltr") {
    if (calm.matches || !el?.animate) return;
    const from = dir === "rtl" ? "translateX(18px)" : "translateX(-18px)";
    el.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: "none" }], {
      duration: 240,
      easing: SETTLE_EASE,
    });
  }
  // ready()：新页面要的数据马上就到时稍等一下，免得刷开的是空壳。等久了手指会觉得没反应，
  // 所以上限很短，没到就先刷开占位的骨架。
  function swap(update, { dir = "ltr", main = null, ready = null } = {}) {
    if (calm.matches || !main) return Promise.resolve(update());
    interrupt();
    if (!canMorph()) {
      const result = update();
      Promise.resolve(result).then(() => brush(main, dir));
      return Promise.resolve(result);
    }
    root.dataset.swap = dir;
    main.style.viewTransitionName = "wx-main";
    const t = document.startViewTransition(async () => {
      await update();
      if (ready) await Promise.race([Promise.resolve(ready()).catch(() => {}), new Promise((r) => setTimeout(r, 90))]);
    });
    track(t, () => {
      main.style.viewTransitionName = "";
      delete root.dataset.swap;
    });
    t.ready
      .then(() => {
        const frames = swapFrames(dir);
        const duration = sweep();
        root.animate(frames.old, {
          duration,
          easing: SWEEP_EASE,
          fill: "both",
          pseudoElement: "::view-transition-old(wx-main)",
        });
        root.animate(frames.fresh, {
          duration,
          easing: SWEEP_EASE,
          fill: "both",
          pseudoElement: "::view-transition-new(wx-main)",
        });
      })
      .catch(() => {});
    return t.updateCallbackDone.catch(() => {});
  }

  window.SquareMotion = { morph, cover, cascade, rise, enter, brush, swap, idle, interrupt, hold, thaw, letGo, calm };
})();
