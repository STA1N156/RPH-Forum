// Shared with the original discovery controls in the studio. Keep chips and
// unfiltered tag strings separate: e.g. long tags can be hidden from chips.
(() => {
  const keys = ["tags", "titles", "authors"].map(
    (x) => "plaza-blocked-" + x + "-v1",
  );
  function read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }
  function rules() {
    const words = (key) =>
      read(key)
        .filter((v) => typeof v === "string")
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean);
    const canon = (tag) =>
      String(tag)
        .toLowerCase()
        .replace(/^[#＃]+/, "")
        .trim();
    const tags = words(keys[0])
      .map(canon)
      .filter((t) => t && t !== "肉卡");
    const titles = words(keys[1]);
    const authors = read(keys[2])
      .map((a) => a?.id)
      .filter((n) => Number.isSafeInteger(n) && n > 0);
    const params = new URLSearchParams();
    for (const [key, items] of Object.entries({
      blocked: tags,
      blocked_titles: titles,
      blocked_authors: authors,
    })) {
      if (items.length) params.set(key, JSON.stringify(items));
    }
    // R18 works are only for signed-in viewers, as in the original plaza.
    const allows = (c, r18 = false) =>
      (r18 || !c.is_r18) &&
      !authors.includes(Number(c.uploader_user_id)) &&
      !titles.some((q) => String(c.name).toLowerCase().includes(q)) &&
      ![...(c.tags || c.list_copy?.tags || []), c.discovery_genre].some((t) =>
        tags.includes(canon(t)),
      );
    return { params, allows };
  }
  window.SquareDiscovery = { rules, keys };
})();
