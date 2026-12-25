// 看一张角色卡里有没有网页代码和脚本，脚本能做什么。投稿页、服务器和审核台用同一份。
// 感叹号只提醒，不下结论：写得再像坏代码也可能是正常功能，藏得再深的坏代码也可能漏掉，最后由人决定。
// clean 不一样：无收益区靠它决定能不能不经人看就上架，所以是照着认识的写法一项项对，不认识的都不算。
const CardScan = (() => {
  // 规则改了就加一，存着的旧结果会重新算。
  const RULES = 1;

  // ---------- 要人看的（打感叹号） ----------
  // 每条：编号、说法、怎么看、在代码里找什么、在哪个标签里找什么。
  const OUTSIDE = `\\s*=\\s*["']?\\s*(?:https?:)?//[^\\s"'>]+`;
  const framed = new RegExp(`[\\s"'/](?:data-)?(?:src|data)${OUTSIDE}`, "i");
  const ALERTS = [
    ["apikey", "会读玩家填的 API 密钥或聊天记录", "看看密钥是不是只发给玩家自己填的接口地址。",
      /\bRPHubDB\b|(?:\.|\?\.)\s*api_?key\b|\[\s*['"`]api_?key['"`]\s*\]/gi],
    ["login", "会读登录信息", "正常的卡用不到登录信息，基本可以退回。",
      /\buser_token\b|\bdocument\s*\.\s*cookie\b|\bcookieStore\b/gi],
    ["dump", "会把浏览器里存的东西整份拿走", "看看拿去做什么、有没有发出去。",
      /JSON\s*\.\s*stringify\s*\(\s*(?:(?:window|parent|top|self)\s*\.\s*)*(?:local|session)Storage\s*\)|(?:Object\s*\.\s*(?:entries|assign|fromEntries)\s*\([^()]{0,24}|\.\.\.\s*(?:(?:window|parent|top)\s*\.\s*)*)(?:local|session)Storage\b(?!\s*[.[?])/gi],
    ["server", "会访问广场或内网的地址", "正常的卡不需要碰这些地址，基本可以退回。",
      /\b(?:fetch|open|sendBeacon|axios(?:\.\w+)?|ajax)\s*\(\s*(?:['"`]\w{3,7}['"`]\s*,\s*)?['"`](?:https?:\/\/[^'"`\/]*rphforum[^'"`]*|\/(?:api|lab|admin)\/)|https?:\/\/(?:localhost|127\.\d|0\.0\.0\.0|10\.\d+\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[?::1)[^\s"'`<)]*/gi],
    ["send", "会往外面的服务器发数据", "看看发到哪里、发了什么。联机、调用 AI 也会这样。",
      /\bsendBeacon\s*\(|\bnew\s+(?:WebSocket|EventSource|RTCPeerConnection)\b|\bmethod\s*:\s*['"`](?:post|put|patch|delete)['"`]|\.open\s*\(\s*['"`](?:post|put|patch|delete)['"`]|(?:\bfetch\s*\(|\.open\s*\(\s*['"`]get['"`]\s*,|\bnew\s+Image\b[^;]{0,60}\.src\s*=)\s*(?:['"]https?:[^'"?]*\?[^'"]*['"]\s*\+|`https?:[^`?]*\?[^`]*\$\{)/gi,
      { form: new RegExp(`[\\s"'/]action${OUTSIDE}`, "i") }],
    ["remote", "会从外面加载脚本", "外面的脚本审完还能换掉，看看是不是常见的公共库。",
      /\bimport\s*\(\s*['"`]https?:[^'"`]+|\bfrom\s*['"`]https?:[^'"`]+|\bimportScripts\s*\(|\.src\s*=\s*['"`]https?:[^'"`]+\.m?js\b/gi,
      { script: new RegExp(`[\\s"'/]src${OUTSIDE}`, "i") }],
    ["inject", "会把脚本塞进外层页面", "塞进去以后能碰到玩家整个 RP-Hub，看看塞的是什么。",
      /(?:\b(?!(?:window|self|globalThis|document)\b)[\w$]+(?:\s*\??\.\s*document)?|[)\]]\s*\??\.\s*document)\s*\??\.\s*createElement\s*\(\s*['"`]script['"`]/gi],
    ["password", "有密码输入框", "多半是让玩家填自己的 API 密钥。看看有没有装成登录框骗账号。",
      null, { input: /[\s"'/]type\s*=\s*["']?\s*password/i }],
    ["eval", "会执行临时拼出来的代码", "看看拼的是什么。",
      /\beval\s*\(|\bnew\s+Function\s*\(|\bset(?:Timeout|Interval)\s*\(\s*['"`]/g],
    ["hidden", "有打乱或压缩过的代码", "看不出在做什么的，让作者交没打乱、没压缩的版本。",
      /(?:\b_0x[0-9a-f]{4,}\b[\s\S]{0,400}?){6}|String\s*\.\s*fromCharCode\s*\((?:\s*\d+\s*,){16}|(?:\\x[0-9a-f]{2}){24}/gi],
    ["jump", "会自己跳到别的网站", "看看跳去哪里。",
      /\blocation(?:\s*\.\s*href)?\s*=\s*['"`]https?:|\blocation\s*\.\s*(?:assign|replace)\s*\(\s*['"`]https?:/gi,
      { meta: /http-equiv\s*=\s*["']?\s*refresh/i }],
    ["frame", "会嵌入外面的网页", "外面的网页审完还能换内容，看看是什么网站。",
      null, { iframe: framed, frame: framed, embed: framed, object: framed }],
    ["device", "会读剪贴板，或申请摄像头、麦克风、定位", "正常的卡很少用到，问问作者。",
      /\bclipboard\s*\.\s*read(?:Text)?\s*\(|\bgetUserMedia\b|\bgetDisplayMedia\b|\bgeolocation\s*\.\s*(?:get|watch)/gi],
  ];
  // 卡往自己页面里加脚本：同一段里写着外面的脚本地址，才算从外面加载。
  const OWN_SCRIPT = /(?:^|[^.\w$])document\s*\.\s*createElement\s*\(\s*['"`]script['"`]/gi;
  const UNFINISHED = { key: "unfinished", title: "内容太多或写得太乱，没能查完", advice: "正常的卡一般一秒内就能查完。请仔细看，或让作者整理后再投。", count: 1, sites: [], places: [] };
  // 大家都在用的公共代码库，内容按版本固定，只列出来。能放任何人文件的地址（比如 jsdelivr 的 /gh/）不算。
  const LIBRARY = /^(?:https?:)?\/\/(?:unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|cdn\.tailwindcss\.com|code\.jquery\.com|(?:cdn|fastly|gcore)\.jsdelivr\.net\/npm)\//i;
  const addressIn = (hit) => hit.match(/(?:https?:)?\/\/[^\s"'`>]+/i)?.[0] || "";
  // ---------- 只列出来，不打感叹号 ----------
  const NOTES = [
    ["net", "会联网取内容", /\bfetch\s*\(|\bXMLHttpRequest\b/g],
    ["outer", "会操作外层页面（发送指令等）", /\b(?:parent|top)\s*(?:\?\.|\.)\s*\w+|\btriggerSlash\b/g],
    ["store", "会在浏览器里存数据", /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/g],
    ["link", "点了会打开网页或下载文件", /\bwindow\s*\.\s*open\s*\(|\.download\s*=/gi, { a: /[\s"'/]href\s*=\s*["']?\s*https?:/i }],
    ["worker", "会在后台运行程序", /\bnew\s+(?:Shared)?Worker\s*\(|\bWebAssembly\b/g],
  ];

  // ---------- 标签 ----------
  // 一个标签最多往后看三千字，引号里的 > 不算收尾。有人把 <script 重复几十万遍又不收尾，也拖不慢检查。
  function tagsIn(text, late) {
    const found = [], start = /<(script|iframe|frame|embed|object|form|meta|input|a)\b/gi;
    for (let hit; (hit = start.exec(text)) && !late(found.length > 20000);) {
      const part = text.slice(hit.index, hit.index + 3000);
      found.push({ name: hit[1].toLowerCase(), index: hit.index, text: part.match(/^<(?:[^>"']|"[^"]*"|'[^']*')*>/)?.[0] || part });
    }
    return found;
  }
  function* hits(text, tags, rule, byTag) {
    if (rule) rule.lastIndex = 0;
    for (let hit; rule && (hit = rule.exec(text));) yield { index: hit.index, code: hit[0] };
    if (byTag) for (const tag of tags) {
      const hit = byTag[tag.name]?.exec(tag.text);
      if (hit) yield { index: tag.index, code: tag.text.slice(0, hit.index + hit[0].length) };
    }
  }

  // ---------- 会连哪些网站 ----------
  // 审核看域名就认得出是谁的站，所以按用途列出来。越靠前的越要留意。
  const USES = ["脚本", "网页", "接口或其他", "公共代码库", "样式和字体", "音视频", "图片"];
  function useOf(before, address, path, scheme) {
    if (LIBRARY.test(address)) return 3;
    if (/^ws/i.test(scheme)) return 2;
    if (/<iframe\b[^>]*$/i.test(before)) return 1;
    if (/(?:<(?:script|base)\b[^>]*|\bimport\s*\(?\s*["'`]|\bfrom\s*["'`]|importScripts\s*\(\s*["'`])$/i.test(before) || /\.m?js(?:$|[?#])/i.test(path)) return 0;
    if (/\.(?:css|woff2?|ttf|otf|eot)(?:$|[?#])/i.test(path) || /<link\b[^>]*$/i.test(before)) return 4;
    if (/\.(?:mp3|wav|ogg|m4a|flac|aac|mp4|webm|mov|m3u8)(?:$|[?#])/i.test(path)) return 5;
    if (/\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)(?:$|[?#])/i.test(path) || /(?:<img\b[^>]*|\burl\(\s*["']?)$/i.test(before)) return 6;
    return 2;
  }
  function collectSites(text, sites, late) {
    let n = 0;
    for (const hit of text.matchAll(/(https?:|wss?:|["'`=(])\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?)([^\s"'`<>()\\]*)/gi)) {
      if (++n % 500 === 0 && late(n > 200000)) return;
      const host = hit[2].toLowerCase();
      if (!/\.[a-z]|^localhost|^\d/.test(host) || /^(?:www\.)?(?:w3\.org|schema\.org|example\.com)$/.test(host)) continue;
      const use = useOf(text.slice(Math.max(0, hit.index - 120), hit.index), "https://" + host + hit[3], hit[3], hit[1]);
      if (!sites.has(host)) sites.set(host, new Set());
      sites.get(host).add(use);
    }
  }
  const siteList = (sites) => [...sites].map(([host, uses]) => ({ host, uses: [...uses].sort() }))
    .sort((a, b) => a.uses[0] - b.uses[0] || a.host.localeCompare(b.host)).slice(0, 40)
    .map(({ host, uses }) => ({ host, uses: uses.map((n) => USES[n]) }));

  // ---------- 解开编码 ----------
  const NAMED = { quot: '"', apos: "'", amp: "&", lt: "<", gt: ">", nbsp: " " };
  const entities = (text) => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(quot|apos|amp|lt|gt|nbsp));/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()];
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : all;
  });
  let gunzip = null; // 只有服务器解得开压缩内容
  const decoded = (run) => {
    try {
      const hex = /^(?:[0-9a-f]{2})+$/i.test(run);
      let bytes = typeof Buffer !== "undefined" ? Buffer.from(run, hex ? "hex" : "base64")
        : hex ? Uint8Array.from({ length: run.length / 2 }, (_, i) => parseInt(run.slice(i * 2, i * 2 + 2), 16))
        : Uint8Array.from(atob(run), (c) => c.charCodeAt(0));
      if (gunzip && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzip(bytes);
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch { return ""; }
  };
  // 图片、音视频、字体开头的样子。不看它自称是什么类型，免得把脚本说成字体混过去。
  const MEDIA_HEAD = /^(?:iVBORw|\/9j\/|R0lGOD|UklGR|T2dnUw|SUQz|ZkxhQw|d09G|T1RUTw|AAEAAA|AAABAA|\/\/[uvPN]|AAAA.{2,4}Z0eX|GkXf|Qk)/;
  // 返回看得懂的全部文字：原文解开网页转义，再附上藏在百分号编码、反斜杠转义、十六进制和 base64 里的内容。
  // 解出来不是文字的数据拿掉不看；如果也不像图片音频，packed 记为真。
  function unwrap(source, depth = 0) {
    let text = source, packed = false;
    for (let i = 0; i < 4; i++) {
      const next = entities(text);
      if (next === text) break;
      text = next;
    }
    const extra = [];
    const inside = (plain) => {
      if (!/[<({;=]/.test(plain)) return;
      const more = depth < 2 ? unwrap(plain, depth + 1) : { text: plain, packed: false };
      packed = packed || more.packed;
      extra.push(more.text);
    };
    text = text.replace(/[A-Za-z0-9+/]{80,}={0,2}/g, (run) => {
      const plain = decoded(run);
      if (plain) { inside(plain); return run; }
      if (run.length > 400 && !MEDIA_HEAD.test(run) && !(gunzip === null && run.startsWith("H4sI"))) packed = true;
      return "";
    });
    for (const [, run] of text.matchAll(/\batob\s*\(\s*["'`]([A-Za-z0-9+/=]{8,82})["'`]/g)) inside(decoded(run));
    if (/%[0-9a-f]{2}/i.test(text))
      for (const [part] of text.matchAll(/(?:%[0-9a-f]{2}|[\w.~!*'()\-]){60,}/gi)) {
        if (!/%[0-9a-f]{2}[\s\S]*%[0-9a-f]{2}/i.test(part)) continue;
        try { extra.push(decodeURIComponent(part)); } catch {}
      }
    // 样式里可以把网址写成 \\68\\74\\74\\70 这样，还原成字母再看。
    if (/\\[0-9a-f]{2,6}/i.test(text) && /style|url\s*\(|@import/i.test(text))
      extra.push(text.replace(/\\([0-9a-f]{2,6})\s?/gi, (all, hex) => { const code = parseInt(hex, 16); return code > 32 && code < 127 ? String.fromCharCode(code) : all; }));
    if (/\\u[0-9a-f]{4}|\\x[0-9a-f]{2}/i.test(text))
      extra.push(text.replace(/\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (all, u, x) => String.fromCharCode(parseInt(u || x, 16))));
    return { text: extra.length ? text + "\n" + extra.join("\n") : text, packed };
  }

  // ---------- 把一张卡拆成一段段，写清楚各在哪里 ----------
  const FIELDS = {
    name: "名字", description: "简介", personality: "性格", scenario: "场景", first_mes: "开场白", mes_example: "对话示例",
    creator_notes: "作者备注", system_prompt: "系统提示", post_history_instructions: "后置提示", character_version: "版本号", creator: "作者名",
  };
  const label = (item, n) => String(item?.name || item?.comment || item?.scriptName || item?.title || item?.id || "第 " + (n + 1) + " 个").slice(0, 40);
  function* strings(value, where, depth = 0) {
    if (typeof value === "string") { if (value) yield { where, text: value }; return; }
    if (!value || typeof value !== "object" || depth > 24) return;
    for (const child of Array.isArray(value) ? value : Object.values(value)) yield* strings(child, where, depth + 1);
  }
  const listOf = (value) => (Array.isArray(value) ? value : value && typeof value === "object" ? Object.values(value) : typeof value === "string" ? [value] : []);
  function* sections(source) {
    const card = source?.data && typeof source.data === "object" ? { ...source, ...source.data } : source || {};
    const seen = new Set(["data", "spec", "spec_version", "avatar", "avatar_url", "tags", "create_date", "extensions", "character_book",
      "alternate_greetings", "uiTemplates", "ui_templates", "regex_scripts", ...Object.keys(FIELDS)]);
    for (const [key, name] of Object.entries(FIELDS)) yield { kind: key, items: [...strings(card[key], name)] };
    yield { kind: "first_mes", items: listOf(card.alternate_greetings).flatMap((text, n) => [...strings(text, `备选开场白 ${n + 1}`)]) };
    const book = card.character_book || card.extensions?.world || {};
    yield { kind: "book", items: listOf(book.entries).flatMap((entry, n) => [...strings(entry, `世界书「${label(entry, n)}」`)]) };
    const ext = card.extensions && typeof card.extensions === "object" ? card.extensions : {};
    const known = new Set(["regex_scripts", "rp_hub_watermark", "world"]);
    yield { kind: "regex", items: [card.regex_scripts, ext.regex_scripts].flatMap(listOf).flatMap((item, n) => [...strings(item, `正则「${label(item, n)}」`)]) };
    const templates = [];
    for (const [key, value] of [["uiTemplates", card.uiTemplates], ["ui_templates", card.ui_templates], ...Object.entries(ext)]) {
      if (!/ui_?templates?$/i.test(key)) continue;
      known.add(key);
      templates.push(...listOf(value).flatMap((item, n) => [...strings(item, `UI 模板「${label(item, n)}」`)]));
    }
    yield { kind: "template", items: templates };
    for (const [key, value] of Object.entries(ext)) {
      if (known.has(key)) continue;
      const helper = /tavern_?helper/i.test(key);
      yield { kind: helper ? "helper" : "other", items: [...strings(value, helper ? "酒馆助手脚本" : `扩展「${key}」`)] };
    }
    for (const [key, value] of Object.entries(card)) if (!seen.has(key)) yield { kind: "other", items: [...strings(value, key)] };
  }

  // ---------- 能不能不经人看就上架 ----------
  // 认识的排版标签。脚本、外嵌网页、表单、音视频和能改地址的动画都不在里面。
  const LAYOUT = new Set(`html head body title style div span p br hr wbr b i u s em strong del ins small big sub sup center blockquote q h1 h2 h3 h4 h5 h6
    ruby rt rp font pre code kbd samp var mark abbr cite time address bdi bdo section article aside header footer nav main figure figcaption details summary
    ul ol li dl dt dd table thead tbody tfoot tr td th caption col colgroup label input button select option optgroup textarea fieldset legend output progress meter img
    svg g defs symbol use path circle rect line polyline polygon ellipse text tspan textpath clippath mask pattern filter lineargradient radialgradient stop desc
    feblend fecolormatrix fecomponenttransfer fecomposite feconvolvematrix fedisplacementmap fedropshadow feflood fefunca fefuncb fefuncg fefuncr fegaussianblur
    femerge femergenode femorphology feoffset fetile feturbulence fepointlight fespotlight fedistantlight fediffuselighting fespecularlighting`.split(/\s+/));
  // 浏览器认识、但不在上面的标签：一律让人看。其余是自己起的标签，浏览器当普通文字处理。
  const OTHER = /^(?:script|noscript|template|slot|iframe|frame|frameset|noframes|object|embed|applet|param|portal|link|meta|base|form|audio|video|source|track|picture|image|canvas|map|area|dialog|menu|marquee|bgsound|math|a|animate|animatemotion|animatetransform|set|foreignobject|view|mpath|script|xml|xmp|plaintext|listing|isindex|keygen|layer)$/;
  // 这些属性会去加载或打开别的地址，只能指向页面里的位置，或者内嵌的图片。
  const ADDRESS = /^(?:src|srcset|imagesrcset|href|xlink:href|action|formaction|data|poster|background|ping|srcdoc|cite|longdesc|codebase|classid|manifest|profile|dynsrc|lowsrc|usemap)$/;
  const INNER = /^\s*(?:$|#|data:image\/|data:,)/i;
  const OUTER = /(?:https?:|wss?:|ftp:)[\\/]*([^\s\\/"'<>(),;]+)|(?:^|[\s"'`=(,])[\\/]{2,}((?:[^\s\\/"'<>(),;.]+\.)+[^\s\\/"'<>(),;.]{2,}|\[[0-9a-f:]+\]|\d{6,}|0x[0-9a-f]{6,})/i;
  const MEDIA = /\.(?:png|jpe?g|gif|webp|avif|svg|mp3|wav|ogg|m4a|mp4|webm)\b/i;
  const cut = (host) => host.replace(/[:?#].*$/, "").slice(0, 60);
  function styleProblem(css) {
    if (/@import|expression\s*\(|-moz-binding|behavior\s*:|image-set\s*\(/i.test(css)) return "样式里会加载别的东西";
    for (const [, address] of css.matchAll(/\burl\s*\(\s*["']?([^"')]{0,80})/gi))
      if (!/^\s*(?:$|#|data:(?:image\/|font\/|application\/(?:x-)?font|,))/i.test(address)) return "样式里会加载别的东西";
    return "";
  }
  function tagProblem(raw, name) {
    if (OTHER.test(name)) return "有 <" + name + "> 标签";
    const known = LAYOUT.has(name);
    let problem = "";
    for (const [, key, value = ""] of raw.slice(name.length + 1).matchAll(/([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
      const attribute = key.toLowerCase(), plain = value.replace(/^["']|["']$/g, "");
      if (/^(?:on|v-|[@:#])/.test(attribute) || /javascript\s*:/i.test(plain)) return "有脚本";
      if (attribute === "type" && /password/i.test(plain)) problem = "有密码输入框";
      if (problem) continue;
      if (attribute === "style") problem = styleProblem(plain);
      // 写着外面网址的，后面会连网站名一起报。
      else if (known && ADDRESS.test(attribute) && !INNER.test(plain) && !OUTER.test(plain)) problem = "图片或链接的地址看不出来";
    }
    return problem;
  }
  // 返回这一段是什么（文字、界面、脚本），以及要不要人看、为什么。
  // code：本来就是界面代码。strict：正则和扩展字段，里面的网址多半是拿去加载的，出现就算。
  function look(source, { code, strict }, late) {
    // 画图标用的命名空间写着网址，但不会去连。
    const text = source.replace(/https?:\/\/www\.w3\.org\/[\w./#-]*/gi, "");
    const template = text.indexOf("<%");
    if (/<script\b|\bjavascript\s?:/i.test(text) || (template >= 0 && text.indexOf("%>", template) > 0)) return { kind: "script", reason: "有脚本" };
    let page = code || /```[ \t]{0,20}(?:html|css|xml|svg)\b/i.test(text), reason = "", n = 0, open = 0;
    if (/```[ \t]{0,20}(?:js|javascript|ts|typescript|jsx|tsx|vue|ejs)\b/i.test(text)) return { kind: "script", reason: "有脚本" };
    for (const hit of text.matchAll(/<\/?([a-z][^\s<>/"'=]*)/gi)) {
      if (++n % 200 === 0 && late(n > 200000)) break;
      const name = hit[1].toLowerCase();
      if (LAYOUT.has(name) || OTHER.test(name)) page = page || !/^(?:b|i|u|s|em|strong|del|ins|small|big|sub|sup|br|hr|p|center|q|blockquote|h[1-6]|ruby|rt|rp|span|font)$/.test(name);
      if (hit[0][1] === "/") continue;
      const part = text.slice(hit.index, hit.index + 8000), whole = part.match(/^<(?:[^>"']|"[^"]*"|'[^']*')*>/)?.[0];
      // 一大堆标签都不收尾，不是正常写法，也会拖慢检查。
      if (!whole && ++open > 100) { late(true); break; }
      const problem = whole ? tagProblem(whole, name) : LAYOUT.has(name) || OTHER.test(name) || /^<[^\s<>]+[\s/][^<>]{0,400}=/.test(part) ? "有没写完整的标签" : "";
      if (problem === "有脚本") return { kind: "script", reason: problem };
      reason = reason || problem;
    }
    if (/<style/i.test(text)) for (const block of text.split(/<style/i).slice(1)) {
      const end = block.search(/<\/style/i);
      reason = reason || styleProblem(end < 0 ? block : block.slice(0, end));
    }
    // 界面里出现外面的网址都算外部资源；纯文字里只有图片和音视频会自己加载，普通链接不算。
    if (page || reason || strict) {
      const hit = text.match(OUTER);
      if (hit) return { kind: "page", reason: "有外部资源：" + cut(hit[1] || hit[2]) };
    } else {
      for (const [address, host] of text.matchAll(/(?:https?:)?\/\/([^\s"'<>)/]+)[^\s"'<>)]*/gi)) if (MEDIA.test(address)) return { kind: "page", reason: "有外部图片或音视频：" + cut(host) };
      const hit = text.match(/\]\(\s{0,20}<?(?:https?:)?\/\/([^\s"'<>)/]+)|(?:^|\n)[ \t]{0,3}\[[^\]\n]{1,200}\]:\s?<?(?:https?:)?\/\/([^\s"'<>)/]+)/i);
      const before = hit?.[1] && text.slice(Math.max(0, hit.index - 2000), hit.index);
      if (hit && (hit[2] || before.includes("![") || !before.includes("["))) return { kind: "page", reason: "有外部图片或音视频：" + cut(hit[1] || hit[2]) };
    }
    return { kind: page || reason ? "page" : "text", reason };
  }

  const snippet = (text, at, size) => text.slice(Math.max(0, at - 46), at + Math.min(size, 90) + 64).replace(/\s+/g, " ").trim();

  // 界面和正则之外的内容只当文字看。
  const CODE = new Set(["template", "helper", "regex", "other"]);
  // 按段给出全部文字，服务器查敏感词用。
  function* texts(card, extra = {}) {
    for (const { items } of [...sections(card), { items: [...strings(extra, "投稿信息")] }])
      for (const { where, text } of items) if (text.length > 1) yield { where, text };
  }

  // card 可以是整张卡，也可以是详情里的展示内容。extra 是投稿时另外填的名字、简介和备注。
  // 查太久就停下，标成没查完，交给人看。
  function scan(card, extra = {}, limit = 4000) {
    const alerts = new Map(), notes = new Map(), why = [], sites = new Map(), pieces = [];
    const end = Date.now() + limit;
    let stopped = false, kind = "text", templates = 0;
    const late = (tooMany) => (stopped = stopped || Boolean(tooMany) || Date.now() > end);
    const blame = (where, reason) => why.length < 12 && !why.some((w) => w.where === where) && why.push({ where, reason });
    const rank = (next) => { if (next === "script" || kind === "text") kind = next; };
    // 第一遍：每一段是文字、界面还是脚本，有没有要人看的。
    for (const part of [...sections(card), { kind: "extra", items: [...strings(extra, "投稿信息")] }]) {
      if (part.kind === "template" && part.items.length) { templates = new Set(part.items.map((i) => i.where)).size; rank("page"); }
      if (part.kind === "helper" && part.items.length) { rank("script"); blame(part.items[0].where, "有脚本"); }
      for (const { where, text: raw } of part.items) {
        if (late()) break;
        if (raw.length < 6) continue;
        const { text, packed } = unwrap(raw);
        const seen = look(text, { code: part.kind === "template" || part.kind === "helper", strict: CODE.has(part.kind) }, late);
        if (part.kind === "other" && seen.kind !== "script" && /\bfunction\s*\w*\s*\(|=>\s*[{(]|\b(?:document|window|localStorage)\s*[.[]|\beval\s*\(/.test(text)) Object.assign(seen, { kind: "script", reason: "有脚本" });
        if (packed && seen.kind !== "text") seen.reason = seen.reason || "有看不懂的数据";
        if (seen.kind !== "text") rank(seen.kind);
        if (seen.reason) blame(where, seen.reason);
        if (seen.kind !== "text" || CODE.has(part.kind) || /[({=]/.test(text)) pieces.push({ where, text, packed, live: seen.kind !== "text" });
      }
    }
    // 第二遍：有脚本的卡，看脚本能做什么、连哪些网站。没有脚本就不会执行，只看标签本身。
    const script = kind === "script";
    for (const { where, text, packed, live } of pieces) {
      if (late()) break;
      if (!script && !live) continue;
      const here = new Map();
      collectSites(text, here, late);
      const tags = tagsIn(text, late);
      for (const [host, uses] of here) sites.set(host, new Set([...(sites.get(host) || []), ...uses]));
      for (const [key, title, advice, rule, byTag] of ALERTS) {
        let n = 0;
        const found = [...hits(text, tags, script ? rule : null, byTag)];
        if (script && key === "hidden" && packed) found.unshift(...hits(text, tags, /\batob\s*\(|\bDecompressionStream\b/g));
        if (script && key === "remote" && [...here.values()].some((uses) => uses.has(0))) found.push(...hits(text, tags, OWN_SCRIPT));
        for (const hit of found) {
          const address = addressIn(hit.code);
          if (key === "remote" && LIBRARY.test(address)) {
            if (!notes.has("library")) notes.set("library", { key: "library", title: "会用公共代码库（" + address.split("/")[2] + "）", where });
            continue;
          }
          if (++n > 3 || late()) break;
          if (!alerts.has(key)) alerts.set(key, { key, title, advice, count: 0, sites: [], places: [] });
          const alert = alerts.get(key);
          alert.count++;
          // 地址写在这一句里就用它。发数据、塞脚本时地址多半另外存着，列出同一段里对得上用途的网站。
          const direct = address.replace(/^(?:https?:)?\/\//i, "").split(/[/?#]/)[0].toLowerCase();
          const use = { send: 2, apikey: 2, inject: 0, remote: 0 }[key];
          const from = direct ? [direct] : [...here].filter(([, uses]) => uses.has(use)).map(([host]) => host);
          for (const host of from) if (alert.sites.length < 6 && !alert.sites.includes(host)) alert.sites.push(host);
          if (alert.places.length < 4 && !alert.places.some((p) => p.where === where)) alert.places.push({ where, code: snippet(text, hit.index, hit.code.length) });
        }
      }
      if (script) for (const [key, title, rule, byTag] of NOTES)
        if (!notes.has(key) && !hits(text, tags, rule, byTag).next().done) notes.set(key, { key, title, where });
    }
    if (stopped) { kind = "script"; if (why.length < 12) why.push({ where: "整张卡", reason: "太大或写得太乱，没能查完" }); }
    const found = [...(stopped ? [UNFINISHED] : []), ...alerts.values()];
    return { rules: RULES, kind, clean: !why.length && !found.length, templates, why, alerts: found, notes: [...notes.values()], sites: siteList(sites) };
  }

  const brief = ({ kind, alerts, why, words = [] }) => ({ kind, alerts: alerts.map(({ key, title, sites }) => ({ key, title, sites })),
    why: why.slice(0, 3), more: Math.max(0, why.length - 3), words: [...new Set(words.map(({ group }) => group))] });
  return { RULES, scan, texts, brief, useGunzip: (fn) => { gunzip = fn; } };
})();

if (typeof module === "object" && module.exports) {
  // 压缩包解开后最多看 8MB，专门用来撑爆内存的包解不开，会标成看不到内容。
  CardScan.useGunzip((bytes) => require("node:zlib").gunzipSync(bytes, { maxOutputLength: 8e6 }));
  module.exports = CardScan;
}
