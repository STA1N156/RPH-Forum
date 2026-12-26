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

  function bookmark(vm, anchor, leaving = false) {
    if (vm.tab !== "探索" || vm.zone === "unreviewed" || !anchor.id || (!leaving && anchor.id === vm.reading.lastId))
      return;
    vm.reading.lastId = anchor.id;
    const { id, page, end, y, offset } = anchor;
    const entry = { id, page, end, y, offset, sort: vm.sort, view: vm.view() };
    vm.reading.home = entry;
    vm.resumeId = id;
    try {
      sessionStorage.setItem(homeKey, JSON.stringify(entry));
    } catch {
      /* Position tracking still works in memory. */
    }
  }

  function topEdge(main) {
    return (
      main.getBoundingClientRect().top +
      (main.querySelector(".toolbar, .board-tabs")?.offsetHeight || 0) +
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
      const node = rowAt(vm, vm.reading.placedId);
      if (node) {
        mark.id = node.dataset.id;
        mark.offset = node.getBoundingClientRect().top - topEdge(main);
        return mark;
      }
    }
    const shelf = main.querySelector(vm.pagedRanking ? ".board-list" : ".shelf");
    if (!shelf || (mark.y <= 1 && vm.page === 1)) return mark;
    const edge = topEdge(main);
    if (shelf.getBoundingClientRect().top > edge + 2 && vm.page === 1)
      return mark;
    let best = Infinity;
    for (const column of vm.pagedRanking ? [shelf] : shelf.querySelectorAll(".column")) {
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

  function rowAt(vm, id) {
    const row = vm.pagedRanking ? ".board-list .board-entry" : "article";
    return vm.main.querySelector(row + '[data-id="' + CSS.escape(id) + '"]');
  }

  // Invalidate both a queued scroll measurement and any unfinished placement.
  function cancel(vm) {
    const r = vm.reading;
    cancelAnimationFrame(r.frame);
    r.frame = 0;
    r.pending = null;
    r.placedY = null;
    r.placedId = "";
    // 弹窗打开时冻住的屏幕外内容要先放开，不然量出来的位置和露出来的画面都不对。
    globalThis.SquareMotion?.letGo?.();
    return ++r.version;
  }

  async function place(vm, mark, jump = false) {
    const version = cancel(vm);
    const r = vm.reading;
    r.pending = mark;
    // 先让路由触发作者资料、访客收藏等请求。有了作品，页面也可能还没显示列表。
    await vm.$nextTick();
    if (r.version !== version) return;
    if (vm.remoteSpec) {
      await Promise.all([
        vm.remoteEnsure(Math.max(mark.end || 1, mark.page || 1) * vm.batch),
        vm.writerBusy,
      ]);
    } else if (vm.tab === "书单") await vm.$refs.lists?.settled;
    else if (vm.collectionBusy) await vm.collectionBusy;
    if (r.version !== version) return;
    // 目标页可能一开始还没有下载。现在才有它的首张卡。
    if (jump) mark.id = vm.results[(Math.min(mark.page, vm.pages) - 1) * vm.batch]?.id;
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
    const node = index === undefined ? null : rowAt(vm, mark.id);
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
        localOrder: null,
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
        this.localOrder = null;
        this.reading.views.delete(this.tab);
        this.reading.lastId = "";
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
        // 详情会更新评论、收藏等实时数字。本机排序的列表只记已显示的顺序，
        // 返回时不把刚读过的作品移去别页。重新排序或筛选后按最新数字排列。
        if (this.mine?.[this.tab] && this.keys[this.sort]) {
          const count = Math.max(this.page, this.end) * this.batch;
          mark.order = this.results.slice(0, count).map(c => c.id);
          this.localOrder = mark.order;
        }
        this.reading.views.set(this.tab, mark);
        bookmark(this, mark, true);
        cancel(this);
      },
      restoreView() {
        const mark = this.reading.views.get(this.tab);
        if (!mark) return this.reset();
        this.localOrder = mark.order || null;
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
        return place(this, { page, end: this.end }, true);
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
          if (!this.pagedList || !this.p.flow) return;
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
