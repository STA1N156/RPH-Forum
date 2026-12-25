// 书单的规则。写书单的页面边写边查，服务器收到后用同一份再查一遍，两边不会各说各的。
const CardListRules = (() => {
  const categories = ["恋爱", "剧情", "悬疑", "冒险", "日常", "同人", "玩法", "综合"];
  const title = { min: 4, max: 30 }, intro = { min: 30, max: 500 }, reason = { min: 15, max: 200 };
  const cards = { min: 3, max: 20 }, authors = 3;

  const clean = (text) => String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  // 空格和换行不算字数。
  const count = (text) => [...clean(text).replace(/\s+/g, "")].length;
  // 「好好好好好」「啊啊啊。。。」这种凑数的不算：去掉标点后，不同的字要够多。
  const padded = (text, kinds) => new Set([...clean(text).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "")]).size < kinds;

  // 只留下规则认识的内容。
  function tidy(body) {
    const items = Array.isArray(body?.items) ? body.items.slice(0, cards.max + 1) : [];
    return {
      title: clean(body?.title).replace(/\s+/g, " "),
      category: typeof body?.category === "string" ? body.category : "",
      intro: clean(body?.intro),
      items: items.map((item) => ({ card_id: String(item?.card_id ?? ""), reason: clean(item?.reason) })),
    };
  }

  function lengthProblem(name, text, { min, max }, kinds) {
    const size = count(text);
    if (size < min) return size ? `${name}至少 ${min} 个字，还差 ${min - size} 个` : `${name}至少 ${min} 个字`;
    if (size > max) return `${name}最多 ${max} 个字，多了 ${size - max} 个`;
    return padded(text, kinds) ? `${name}重复的字太多，请认真写一写` : "";
  }

  // authorOf 是「能选的卡 → 作者」的表，不在表里的就是已经下架或看不到的。
  // 返回还没满足的地方，按页面从上到下的顺序；空数组就是可以发布。
  function problems(draft, authorOf) {
    const list = [];
    const add = (key, text, id) => text && list.push({ key, text, ...(id ? { id } : {}) });
    add("title", lengthProblem("标题", draft.title, title, 3));
    if (!categories.includes(draft.category)) add("category", "选一个类别");
    add("intro", lengthProblem("介绍", draft.intro, intro, 12));
    const ids = draft.items.map((item) => item.card_id);
    const open = ids.filter((id) => authorOf.has(id));
    if (new Set(ids).size !== ids.length) add("cards", "同一张卡不能选两次");
    for (const id of ids) if (!authorOf.has(id)) add("cards", "有一张卡已经下架，换一张", id);
    if (ids.length < cards.min) add("cards", `至少选 ${cards.min} 张卡，还差 ${cards.min - ids.length} 张`);
    if (ids.length > cards.max) add("cards", `最多选 ${cards.max} 张卡`);
    const writers = new Set(open.map((id) => String(authorOf.get(id) ?? "")));
    if (writers.size < authors) add("authors", `至少来自 ${authors} 位不同的作者，现在是 ${writers.size} 位`);
    const said = new Set();
    for (const item of draft.items) {
      const text = lengthProblem("推荐理由", item.reason, reason, 8);
      add("reason", text || (said.has(item.reason) ? "每张卡的理由要分开写，不能一样" : ""), item.card_id);
      said.add(item.reason);
    }
    return list;
  }

  return { categories, title, intro, reason, cards, authors, clean, count, tidy, problems };
})();

if (typeof module === "object" && module.exports) module.exports = CardListRules;
