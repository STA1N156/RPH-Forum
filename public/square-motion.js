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
  function cover(id) {
    if (!id) return null;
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

  let running = null;
  // Run `update` inside a view transition. `from` names the element in the
  // current state, `to` the element that should carry the name afterwards.
  function morph(update, { from = null, to = null, kind = "open" } = {}) {
    // 手机上来回切卡只移动新卡的封面和标题。避免同时截取整个页面、
    // 全屏弹窗和开场白 iframe 的前后两份画面。
    if (innerWidth <= 820 && (kind === "next" || kind === "prev")) {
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
    if (!canMorph() || running) return Promise.resolve(update());
    let source = pick(from);
    if (source && !onScreen(source)) source = null;
    let target = null;
    root.dataset.morph = kind;
    if (source) source.style.viewTransitionName = "wx-cover";
    const t = document.startViewTransition(async () => {
      if (source) source.style.viewTransitionName = "";
      await update();
      target = source ? pick(to) : null;
      if (target && onScreen(target)) {
        target.style.viewTransitionName = "wx-cover";
        await settle(target);
      } else target = null;
    });
    running = t;
    const done = () => {
      if (target) target.style.viewTransitionName = "";
      if (running === t) running = null;
      delete root.dataset.morph;
    };
    t.finished.then(done, done);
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

  // 换大页面（广场、探索、榜单、我的……）：新页面像一笔刷子从左往右刷开，笔锋是软的、带几缕飞白；
  // 旧页面同时往右退一点、变暗，新页面从左边滑进来定住。两层都铺了底色，不会互相透出来。
  // 返回时整套方向反过来。侧栏里高亮的那一格会跟着滑到新的一项（手机是底栏）。
  // 不支持页面过渡的浏览器只给新页面一个淡入滑入；系统要求减少动态效果时不动。
  const SWEEP = 640;
  const SWEEP_EASE = "cubic-bezier(.62,.04,.3,1)";
  const SETTLE_EASE = "cubic-bezier(.2,.8,.25,1)";
  function swapFrames(dir) {
    const s = dir === "rtl" ? -1 : 1;
    return {
      old: [
        { transform: "translateX(0)", opacity: 1, filter: "brightness(1)" },
        { transform: "translateX(" + 3.5 * s + "%)", opacity: 0.55, filter: "brightness(.55)" },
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
      duration: 320,
      easing: SETTLE_EASE,
    });
  }
  // ready()：新页面要的数据还在路上时，最多等这一小会儿再拍新页面，免得刷开的是空壳。
  function swap(update, { dir = "ltr", main = null, ready = null } = {}) {
    if (calm.matches || !main) return Promise.resolve(update());
    if (!canMorph() || running) {
      const result = update();
      Promise.resolve(result).then(() => brush(main, dir));
      return Promise.resolve(result);
    }
    root.dataset.swap = dir;
    main.style.viewTransitionName = "wx-main";
    const t = document.startViewTransition(async () => {
      await update();
      if (ready) await Promise.race([Promise.resolve(ready()).catch(() => {}), new Promise((r) => setTimeout(r, 260))]);
    });
    running = t;
    t.ready
      .then(() => {
        const frames = swapFrames(dir);
        root.animate(frames.old, {
          duration: SWEEP,
          easing: SWEEP_EASE,
          fill: "both",
          pseudoElement: "::view-transition-old(wx-main)",
        });
        root.animate(frames.fresh, {
          duration: SWEEP,
          easing: SWEEP_EASE,
          fill: "both",
          pseudoElement: "::view-transition-new(wx-main)",
        });
      })
      .catch(() => {});
    const done = () => {
      main.style.viewTransitionName = "";
      delete root.dataset.swap;
      if (running === t) running = null;
    };
    t.finished.then(done, done);
    return t.updateCallbackDone.catch(() => {});
  }

  // Dominant colour of a same-origin cover, for the reader's ambient light.
  function tone(img) {
    try {
      const size = 20;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, size, size);
      const px = ctx.getImageData(0, 0, size, size).data;
      let r = 0,
        g = 0,
        b = 0,
        weight = 0;
      for (let i = 0; i < px.length; i += 4) {
        const hi = Math.max(px[i], px[i + 1], px[i + 2]);
        const lo = Math.min(px[i], px[i + 1], px[i + 2]);
        // Prefer saturated mid-tones; ignore near-black and washed-out pixels.
        const w = (hi - lo) * (hi > 40 ? 1 : 0.1) + 1;
        r += px[i] * w;
        g += px[i + 1] * w;
        b += px[i + 2] * w;
        weight += w;
      }
      if (!weight) return "";
      const c = [r, g, b].map((v) => v / weight);
      // Lift dark covers so the glow stays visible, cap bright ones.
      const peak = Math.max(...c, 1);
      const scale = Math.min(Math.max(150 / peak, 0.8), 2.2);
      return `rgb(${c.map((v) => Math.round(Math.min(235, v * scale))).join(" ")})`;
    } catch {
      return "";
    }
  }

  window.SquareMotion = { morph, cover, cascade, rise, enter, brush, swap, tone, calm };
})();
