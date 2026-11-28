// Keep the worldbook section rules aligned with RPHub审卡看卡台 v4.1.0.
const SUPPORT_ENTRY_RE = /^(?:文风|格式|样式|正则|UI|图片|生图|音乐|归档)|文风|写作|描写|输出协议|变量(?:定义|协议|说明|托管)|锚点库|纠偏|短例|自动生图/i;
const ADULT_TERM_RE = /肉棒|阴茎|鸡巴|龟头|阴囊|睾丸|阴道|小穴|蜜穴|肉穴|花穴|后穴|菊穴|阴蒂|阴唇|阴户|乳头|奶头|乳晕|奶子|精液|射精|内射|颜射|口爆|中出|潮吹|爱液|淫水|淫液|淫荡|淫靡|淫乱|骚货|骚穴|肏|操弄|抽插|口交|乳交|足交|肛交|后入|做爱|性交|性爱|性器|性奴|性癖|性欲|交合|交配|自慰|手淫|春药|媚药|发情|调教|凌辱|强奸|轮奸|肉便器|母狗|骑乘位|体位|敏感带|勃起|下体|私处|裸体|NTR|绿帽|R18|NSFW|屁股|臀|丝袜|BDSM|捆绑|束缚|安全词|乳|舔弄|吮吸|娇喘|呻吟|情欲|色情|肉茎|阳物|阳具|精浆|浓精|白浊|冠状沟|花心|肉壁|媚肉|穴口|宫口|求操|痴女|榨精|雌堕|肉奴|吞精|深喉|破瓜|催淫|淫靡|浪叫|潮红|肉欲|交欢|侍寝|野合/gi;
const ADULT_TITLE_RE = /R18|NSFW|性癖|敏感带|体位|调教|性爱|色色|涩涩|淫|H场景|H事件|肉戏|床戏|发情/i;
const CHUNK_SPLIT_RE = /\n\s*\n|\n(?=\s*(?:#{1,6}\s|【|\[|<|■|●|◆|▶|-\s|\*\s|\d+[.、]|[^\n]{1,16}[:：]))/;

const genres = [
    ['东幻', /^(?:东幻|东方(?:玄幻|奇幻|幻想)|修仙|仙侠|玄幻修仙|玄幻修真|修真|洪荒)$/, /修仙界|修真界|修仙世界|修真世界|修仙宗门|仙侠世界|玄幻大陆|修仙门派|修真门派|玄幻修仙|凡人修仙|武魂觉醒|斗气大陆/],
    ['西幻', /^(?:西幻|西方(?:玄幻|奇幻|幻想)|西式奇幻|剑与魔法|龙与地下城|DND)$/i, /剑与魔法|西幻世界|西式奇幻|费伦大陆|被遗忘的国度|魔法王国|精灵王国|魔法帝国|冒险者公会|魔法与以太|龙与地下城|以剑与魔法/],
    ['未来', /^(?:未来|近未来|星际|赛博朋克|太空歌剧|未来科幻|科幻未来|远未来)$/, /近未来|星际时代|星际文明|星际航行|星际联邦|星际殖民|星际舰队|银河帝国|赛博朋克|星际社会|殖民星球|深空殖民|宇宙飞船|星际飞船|星际联盟|公元[3-9]\d{3}年/],
    ['现代', /^(?:现代|都市|校园|职场|现代都市|都市日常|现代校园|现代日常|现代职场|现代架空)$/, /现代都市|当代都市|现代校园|现代社会|当代中国|当代日本|现代(?:豪门|日本|中国|韩国|地球|背景|世界|职场|城市)|现代架空|二十一世纪|二十世纪九十年代|女仆咖啡厅|网络主播|语音频道|电竞俱乐部|相亲节目|大学宿舍|豪门商战|理工大学|普通高中|重点高中|高考倒计时|高三班主任|地铁站|合租公寓|互联网公司|写字楼|20[012]\d年的(?:上海|北京|东京|首尔)/],
    ['古代', /^(?:古代|古风|架空古代|架空历史|古代宫廷|古代架空|历史古代|历史武侠|宫斗|三国|战国)$/, /古代架空|架空古代|大唐贞观|东汉末年|明朝末年|北宋年间|清朝末年|大夏女帝|隋末唐初|贞观年间|中世纪欧洲|古代王朝|春秋战国|大明王朝|盛唐长安|大清乾隆/]
];

// When the setting is unnamed, require independent clues from the same setting.
// A school, a spell, a spaceship, or a character's past life alone is ambiguous.
const settingClues = {
    '东幻': [/灵根|金丹|元婴|筑基/, /修士|剑修|散修|道侣/, /宗门|仙门|秘境|灵石/],
    '西幻': [/矮人|精灵族|半精灵|精灵王/, /魔法师|魔法公会|法师塔|魔导师/, /冒险者公会|勇者小队|魔王军/, /王国|公爵领|骑士团/],
    '未来': [/空间站|太空站|殖民星|星舰|星港/, /星际|跨星系|深空航行/, /义体|神经接口|赛博城市/, /仿生人|太空殖民|量子跃迁/],
    '现代': [/高中生|中学生|高三|班主任|高考|重点中学/, /大学生|大学同学|大学校园|大一新生|学生会主席|学校里|辅导功课|学校社团/,
        /地铁|公交车|出租车|便利店/, /手机|微信|短视频|直播间|社交软件|社交平台|网上|网红|粉丝|网恋|摄像头/, /合租|出租屋|单身公寓|小区物业|室友|高级公寓|租房/,
        /写字楼|上班族|打工人|加班到|程序员|娱乐圈|房地产|家族企业|公司破产/],
    '古代': [/御史|宰辅|县令|尚书|太尉/, /皇城|后宫嫔妃|坤宁宫|东宫太子/, /科举|殿试|藩王|节度使/]
};

function guessGenre(name, description, notes) {
    const tags = [...String(notes || '').matchAll(/#([^#\s]+)/g)].map(match => match[1]);
    // Multiple settings (e.g. a modern protagonist in a historical setting) need review.
    const exact = genres.filter(([label]) => tags.includes(label));
    if (exact.length) return exact.length === 1 ? exact[0][0] : null;
    const tagged = genres.filter(([, pattern]) => tags.some(tag => pattern.test(tag)));
    if (tagged.length) return tagged.length === 1 ? tagged[0][0] : null;
    const text = [name, description].filter(Boolean).join('\n');
    const inferred = genres.filter(([, , pattern]) => pattern.test(text));
    if (inferred.length) return inferred.length === 1 ? inferred[0][0] : null;
    const candidates = Object.entries(settingClues).filter(([, clues]) =>
        clues.filter(clue => clue.test(text)).length >= 2);
    return candidates.length === 1 ? candidates[0][0] : null;
}

function firstDefined(...values) {
    return values.find(value => value !== undefined);
}

function computeCardDiscovery(rawCard, name, description, notes) {
    let root = rawCard;
    if (typeof root === 'string') {
        try { root = JSON.parse(root); } catch { root = null; }
    }
    const data = root?.data && typeof root.data === 'object' ? root.data : root;
    const book = firstDefined(data?.character_book, data?.worldInfo, root?.character_book,
        root?.worldInfo, data?.extensions?.worldInfo, data?.extensions?.character_book);
    let entries = [];
    if (Array.isArray(book)) entries = book;
    else if (book?.entries && typeof book.entries === 'object') entries = Object.values(book.entries);
    else if (Array.isArray(book?.book?.entries)) entries = book.book.entries;
    let adult = 0;
    let total = 0;
    for (const entry of entries) {
        if (!entry || entry.enabled === false || entry.disable === true || entry.disabled === true) continue;
        const content = String(firstDefined(entry.content, entry.entry) || '');
        const title = String(firstDefined(entry.comment, entry.name, entry.title) || '');
        if (!content || SUPPORT_ENTRY_RE.test(title)) continue;
        if (ADULT_TITLE_RE.test(title)) {
            adult += content.length;
            total += content.length;
            continue;
        }
        for (const chunk of content.split(CHUNK_SPLIT_RE)) {
            total += chunk.length;
            const hits = chunk.match(ADULT_TERM_RE)?.length || 0;
            if (hits && (hits * 1000 >= chunk.length * 6 || hits >= 3)) adult += chunk.length;
        }
    }
    return { genre: guessGenre(name, description, notes), adult_chars: total ? adult : null, effective_chars: total || null };
}

// Existing reviewed classifications win, including an explicitly unknown genre.
const catalogGenreSql = 'CASE WHEN cd.card_id IS NULL THEN card_guess_genre(cc.name,cc.description,cc.creator_notes) ELSE cd.genre END';
module.exports = { computeCardDiscovery, guessGenre, catalogGenreSql };
