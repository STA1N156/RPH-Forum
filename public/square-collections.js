// Account collections have their own pagination and must not depend on which
// works happen to be present in the public rankings.
(() => {
  "use strict";

  async function loadFavorites(api, { signal } = {}) {
    const items = new Map();
    let lastPage = 1;
    for (let page = 1; page <= lastPage; page++) {
      const data = await api(
        "/api/user/favorites?page=" + page,
        undefined,
        "GET",
        signal,
      );
      if (
        !Array.isArray(data.items) ||
        !Number.isSafeInteger(data.total) ||
        !Number.isSafeInteger(data.pageSize) ||
        data.pageSize < 1
      ) {
        throw Error("收藏列表读取失败");
      }
      // Bound this run by the initial total. A concurrent removal may
      // shrink the list and cause the server to clamp the final page.
      const pages = Math.ceil(data.total / data.pageSize);
      lastPage = page === 1 ? pages : Math.min(lastPage, pages);
      for (const item of data.items) {
        if (items.has(item.id)) continue;
        items.set(item.id, {
          ...item,
          available: Boolean(item.name),
          is_r18: Boolean(item.is_r18),
          has_update: Boolean(item.has_update),
        });
      }
      if (data.items.length < data.pageSize || data.page < page) break;
    }
    return [...items.values()];
  }

  async function loadFollowing(api, { signal, filters, r18 = false } = {}) {
    const limit = 100;
    const params = new URLSearchParams({
      view: "list",
      sort: "following",
      limit,
    });
    if (!r18) params.set("exclude_r18", "1");
    for (const name of ["blocked", "blocked_authors", "blocked_titles"]) {
      const value = filters?.get?.(name) ?? filters?.[name];
      if (value)
        params.set(name, Array.isArray(value) ? JSON.stringify(value) : value);
    }
    const items = new Map();
    for (let offset = 0; ; offset += limit) {
      params.set("offset", offset);
      const page = await api("/api/cards?" + params, undefined, "GET", signal);
      if (!Array.isArray(page)) throw Error("关注列表读取失败");
      const previous = items.size;
      for (const item of page) {
        if (!items.has(item.id)) items.set(item.id, item);
      }
      if (page.length < limit) break;
      if (items.size === previous) throw Error("关注列表分页异常，请重新加载");
    }
    return [...items.values()];
  }

  async function load(api, options) {
    const [favorites, following] = await Promise.all([
      loadFavorites(api, options),
      loadFollowing(api, options),
    ]);
    return {
      favorites,
      following,
      savedIds: favorites.map((item) => item.id),
      followedIds: [
        ...new Set(
          following.map((item) => item.uploader_user_id).filter(Boolean),
        ),
      ],
    };
  }

  // Send the version that was actually opened. Looking up the latest
  // approval here could mark a newer, unseen revision as read.
  async function markSeen(api, detail, { signal } = {}) {
    if (
      !detail?.id ||
      detail.available === false ||
      (detail.review_status && detail.review_status !== "approved") ||
      !(typeof detail.reviewed_at === "string" || detail.reviewed_at === null)
    )
      return null;
    return api(
      "/api/user/favorites/" + encodeURIComponent(detail.id) + "/seen",
      { reviewed_at: detail.reviewed_at },
      "POST",
      signal,
    );
  }

  window.SquareCollections = { load, loadFavorites, loadFollowing, markSeen };
})();
