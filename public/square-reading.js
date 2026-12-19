// The home bookmark survives a reload. Other tabs remember their positions
// only while this instance is alive, independently of the current layout.
const readingMixin = (() => {
  const homeKey = "wanxiang-explore-reading-2";
  function readHome() {
    try {
      const entry = JSON.parse(sessionStorage.getItem(homeKey));
      if (typeof entry?.id === "string") return entry;
    } catch {
      /* Private browsing can disable storage. */
    }
    return null;
  }

  function bookmark(vm, anchor) {
    if (vm.tab !== "探索" || !anchor.id || anchor.id === vm.reading.lastId)
      return;
    vm.reading.lastId = anchor.id;
    try {
      sessionStorage.setItem(
        homeKey,
        JSON.stringify({ id: anchor.id, sort: vm.sort, view: vm.view() }),
      );
    } catch {
      /* Position tracking still works in memory. */
    }
  }

  function topEdge(main) {
    return (
      main.getBoundingClientRect().top +
      (main.querySelector(".toolbar")?.offsetHeight || 0) +
      8
    );
  }

  // In a masonry layout DOM order groups entire columns. Compare the cards
  // nearest the sticky toolbar in each column instead of trusting DOM order.
  function capture(vm) {
    const main = vm.main;
    const mark = {
      y: main.scrollTop,
      page: vm.page,
      end: vm.end,
      sort: vm.sort,
    };
    if (vm.reading.placedY === mark.y && vm.reading.placedId) {
      const node = main.querySelector(
        'article[data-id="' + CSS.escape(vm.reading.placedId) + '"]',
      );
      if (node) {
        mark.id = node.dataset.id;
        mark.offset = node.getBoundingClientRect().top - topEdge(main);
        return mark;
      }
    }
    const shelf = main.querySelector(".shelf");
    if (!shelf || (mark.y <= 1 && vm.page === 1)) return mark;
    const edge = topEdge(main);
    if (shelf.getBoundingClientRect().top > edge + 2 && vm.page === 1)
      return mark;
    let best = Infinity;
    for (const column of shelf.querySelectorAll(".column")) {
      const items = column.children;
      let lo = 0,
        hi = items.length;
      // Card bottoms are non-decreasing for both grid rows and single columns.
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (items[mid].getBoundingClientRect().bottom < edge + 24) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < items.length; i++) {
        const node = items[i];
        const offset = node.getBoundingClientRect().top - edge;
        if (offset > best || offset > main.clientHeight / 2) break;
        if (node.dataset.id && Math.abs(offset) < best) {
          best = Math.abs(offset);
          mark.id = node.dataset.id;
          mark.offset = offset;
        }
      }
    }
    return mark;
  }

  // Invalidate both a queued scroll measurement and any unfinished placement.
  function cancel(vm) {
    const r = vm.reading;
    cancelAnimationFrame(r.frame);
    r.frame = 0;
    r.pending = null;
    r.placedY = null;
    r.placedId = "";
    return ++r.version;
  }

  async function place(vm, mark) {
    const version = cancel(vm);
    const r = vm.reading;
    r.pending = mark;
    // 探索页由服务端分页：先把要回到的那一页之前的作品取够，再找书签那张卡。
    if (vm.remoteSpec) {
      await vm.remoteEnsure(
        Math.max(mark.end || 1, mark.page || 1) * vm.batch,
      );
      if (r.version !== version) return;
    }
    const index = mark.id ? vm.readingIndices.get(mark.id) : undefined;
    vm.page =
      index === undefined
        ? Math.min(mark.page || 1, vm.pages)
        : 1 + Math.floor(index / vm.batch);
    vm.end = vm.p.flow
      ? Math.min(vm.pages, Math.max(vm.page, mark.end || 1))
      : 1;
    await vm.$nextTick();
    if (r.version !== version) return;
    const main = vm.main;
    const node =
      index === undefined
        ? null
        : main.querySelector('article[data-id="' + CSS.escape(mark.id) + '"]');
    if (node) {
      const box = node.getBoundingClientRect();
      // If the user changed to a shorter layout, keep the card in view.
      const offset = Math.max(mark.offset || 0, 48 - box.height);
      main.scrollTop += box.top - topEdge(main) - offset;
    } else {
      main.scrollTop = mark.y || 0;
    }
    r.placedY = main.scrollTop;
    r.placedId = node ? mark.id : "";
    vm.scrolled = main.scrollTop > 300;
    r.pending = null;
    bookmark(vm, mark);
  }

  return {
    data() {
      const home = readHome();
      return {
        resumeId: home?.id || "",
        reading: Vue.markRaw({
          home,
          views: new Map(),
          version: 0,
          frame: 0,
          pending: null,
          placedY: null,
          placedId: "",
          lastId: "",
        }),
      };
    },
    computed: {
      readingIndices() {
        return new Map(this.results.map((row, index) => [row.id, index]));
      },
    },
    watch: {
      ready(ready) {
        if (
          ready &&
          this.resumeId &&
          !this.cards.some((c) => c.id === this.resumeId)
        )
          this.resumeId = "";
      },
      pages(count) {
        this.end = Math.min(this.end, count);
        this.page = Math.min(this.page, count);
      },
      results(rows, previous) {
        // A pre-flush watcher still sees the old DOM. Keep the same card in
        // view when removing a bookmark, or its successor if it was removed.
        if (
          this.tab !== "收藏" ||
          !rows.length ||
          rows.length !== previous.length - 1 ||
          this.reading.pending ||
          !this.main?.scrollTop
        )
          return;
        const mark = capture(this);
        if (!mark.id) return;
        if (!this.readingIndices.has(mark.id)) {
          const index = previous.findIndex((c) => c.id === mark.id);
          mark.id = rows[Math.min(index, rows.length - 1)]?.id;
        }
        place(this, mark);
      },
    },
    beforeUnmount() {
      cancel(this);
    },
    methods: {
      reset() {
        cancel(this);
        this.page = this.end = 1;
        this.scrolled = false;
        if (this.main) this.main.scrollTop = 0;
      },
      changeSetting(id, value) {
        if (this.p[id] === value) return;
        const mark = this.reading.pending || capture(this);
        this.p[id] = value;
        return place(this, mark);
      },
      rememberView() {
        const mark = this.reading.pending || capture(this);
        this.reading.views.set(this.tab, mark);
        bookmark(this, mark);
        cancel(this);
      },
      restoreView() {
        const mark = this.reading.views.get(this.tab);
        if (!mark) return this.reset();
        if (this.sorts.includes(mark.sort)) this.sort = mark.sort;
        return place(this, mark);
      },
      resumeHome() {
        if (!this.resumeId || this.tab !== "广场") return;
        const mark = this.reading.home;
        if (mark.view)
          this.route("探索", { ...mark.view, anchor: mark }, false);
        return place(this, mark);
      },
      jump(to) {
        const page = Math.max(
          1,
          Math.min(this.pages, Math.trunc(Number(to)) || 1),
        );
        const id = this.results[(page - 1) * this.batch]?.id;
        return place(this, { id, page, end: this.end });
      },
      scroll() {
        const r = this.reading;
        if (r.frame || r.pending) return;
        r.frame = requestAnimationFrame(() => {
          r.frame = 0;
          const main = this.main;
          // A synthetic scroll following placement must not replace the
          // selected page with a neighbour sharing that same grid row.
          if (r.pending || r.placedY === main.scrollTop) return;
          r.placedY = null;
          this.scrolled = main.scrollTop > 300;
          const mark = capture(this);
          bookmark(this, mark);
          if (!this.catalogPage || !this.p.flow) return;
          const remaining =
            main.scrollHeight - main.clientHeight - main.scrollTop;
          const first = this.readingIndices.get(mark.id) ?? 0;
          this.page =
            remaining < 4 ? this.end : 1 + Math.floor(first / this.batch);
          if (remaining < 420 && this.end < this.pages) this.end++;
        });
      },
    },
  };
})();
