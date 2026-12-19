// 小R 的心情与台词。参考类脑看板娘的做法：每种场合一组表情，每组几句话，
// 随机挑一句；搜索时认得几个关键词。图都在 /mascot/r3/，由 preview/mascot/v2/ 生成。
(function () {
  const V = "?v=1";
  const DIR = "/mascot/r3/";
  const MOODS = [
    "hi", "invite", "game", "write", "pride", "cheer", "sleep", "search", "surprise",
    "confused", "sorry", "success", "letsgo", "point", "think", "card", "shy",
  ];
  // 第七轮重画的表情（/mascot/r4/）：脸上的表情写重了，每种都有一张配套的小头像。
  // 还没重画的（害羞）继续用 r3。
  const R4 = "/mascot/r4/";
  const V4 = "?v=1";
  const REDRAWN = new Set([
    "hi", "invite", "game", "write", "pride", "cheer", "sleep", "search", "surprise",
    "confused", "sorry", "success", "letsgo", "point", "think", "card",
  ]);
  const pick = (mood) => (MOODS.includes(mood) ? mood : "hi");
  const src = (mood) => {
    const m = pick(mood);
    return REDRAWN.has(m) ? `${R4}${m}.webp${V4}` : `${DIR}${m}.webp${V}`;
  };
  const face = `${DIR}face.webp${V}`;
  const faceOf = (mood) => (REDRAWN.has(mood) ? `${R4}face-${mood}.webp${V4}` : face);

  const LINES = {
    idle: [
      { moods: ["hi", "invite"], text: ["来啦！今天想去哪儿冒险？", "我在！要一起挑张卡吗？"] },
      { moods: ["game"], text: ["嘘，快打赢了……哎呀！", "就差一滴血！再来一局！"] },
      { moods: ["write"], text: ["给主角起个名，怎么比写开场还难呀？", "偷听到一句好台词，我得赶紧记下来。"] },
      { moods: ["shy", "pride"], text: ["你也喜欢慢慢挑卡呀？我也是！", "今天只玩一张。嗯……再加一张！"] },
    ],
    tips: [
      { moods: ["point", "think"], text: [
        "拿不定主意？咱们抽一张！",
        "有的开场藏了小机关，点点看！",
        "刚才那张卡，还能去足迹里找。",
        "收藏夹里有更新标记，别错过续集啦！",
      ] },
    ],
    wake: [
      { moods: ["surprise"], text: ["哇，你回来啦！"] },
      { moods: ["sleep"], text: ["唔……我刚梦见抽到了好卡！"] },
    ],
  };

  const KEYWORDS = [
    { words: ["小r", "xiaor"], mood: "success", text: "找我呀？在这儿！" },
    { words: ["万相"], mood: "pride", text: "欢迎来万相广场串门！" },
    { words: ["提丰"], mood: "cheer", text: "去赛事页看看提丰杯吧！" },
    { words: ["纯爱"], mood: "shy", text: "拜托，这次一定要牵上手呀！" },
    { words: ["抽卡"], mood: "card", text: "要抽卡？分你一点我的好运！" },
  ];

  const any = (list) => list[Math.floor(Math.random() * list.length)];

  // 连点时，上一句先不进候选。
  function line(path, vars = {}, previous = "") {
    let groups = LINES;
    for (const part of path.split(".")) groups = groups?.[part];
    if (!Array.isArray(groups) || !groups.length) return null;
    const g = any(groups);
    const options = g.text.filter((s) => s !== previous);
    const text = any(options.length ? options : g.text);
    return { mood: any(g.moods), text };
  }

  function keyword(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return null;
    const hit = KEYWORDS.find((k) => k.words.some((w) => q.includes(w)));
    return hit ? { mood: hit.mood, text: hit.text } : null;
  }

  function preload(moods = MOODS) {
    for (const m of moods) {
      new Image().src = src(m);
      if (REDRAWN.has(m)) new Image().src = faceOf(m);
    }
  }

  window.SquareMate = { MOODS, src, face, faceOf, line, keyword, preload };
})();
