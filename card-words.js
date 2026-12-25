// 无收益区不经人看就上架之前查的词。碰到了不等于违规，只是改由审核员看一眼。
// 只在服务器上用，不发到浏览器，也不告诉作者碰到了哪个词。
// 名单编码后存放：仓库是公开的，原文不直接写在这里。
// 看名单：node card-words.js　改名单：存成 JSON 文件改好，node card-words.js 文件名，把打印出来的一行贴回 LISTS，再把 VERSION 加一。
const VERSION = 1; // 加一以后，存着的旧结果会重查。
const LISTS = 'eyJncm91cHMiOlt7Im5hbWUiOiJSMThHIiwibGF0aW4iOiIoPzwhW2EtejAtOV0pKD86ci0/MTgtP2d8Z3VybykoPyFbYS16MC05XSkiLCJsaW1pdCI6Niwib25jZSI6IueMjuWlh+WQkSDlhrDmgYsg5aW45bC4IOaBi+WwuCDlsLjlpbgg5Lq65b2YIOiCouinoyDnoo7lsLgg5YiG5bC4IOiZkOadgCDlvIDohpvnoLTogpog5byA6Iab5YmW6IW5IOWJpeearuaKveetiyDmtLvliaUg55Sf5YmlIOWJpeS4iy57MCw0feeariDlkIPkurrogokg5Lq66IKJ5a60IOaMluWHui57MCw2feecvCDliZzlh7ouezAsNn3nnLwg5o6P5Ye6LnswLDZ9KD865YaF6ISPfOiCoOWtkHzlv4PohI8pIOaJr+WHui57MCw2fSg/OuWGheiEj3zogqDlrZApIOegjeaWrS57MCw0fSg/OuWbm+iConzmiYvohJopIOaWqeaWrS57MCw0feWbm+iCoiDmiKrmlq3lm5vogqIg5rS75L2T6Kej5YmWIOiZkOWwuCDpo5/nsqog5ZaC5bGOIOibhuiZqy57MCw4fSg/OuS8pOWPo3zogonkvZN86Lqr5L2TKSIsIm9mdGVuIjoi6KGA6IKJ5qih57OKIOWGheiEjyDmrovogqIg5pat6IKiIOaWqemmliDlh4zov58g6ISR5rWGIOWwuOWdlyDogqDlrZAg6ISP5ZmoIOiFkOWwuCDnoo7ogokg6aOf5Lq6KD8hW+iKsemxvOmtlOaXj+msvOWmluagkeiagV0pIn0seyJuYW1lIjoi5pS/5YWa5ZKM5oSP6K+G5b2i5oCBIiwib25jZSI6IuWFseS6p+WFmiDlhbHnlKLpu6gg5Lit5YWxKD895Lit5aSufOWFmnzpoJjlsI586aKG5a+8fOaUv+W6nHzlvZPlsYB85pS/5p2DfOW7uuaUvykg5Zu95rCR5YWaIOWci+awkem7qCDmsJHov5vlhZog5rCR6YCy6buoIOWFsemdkuWboiDnuqLljavlhbUg57SF6KGb5YW1IOaWh+WMluWkp+mdqeWRvSAoPzwhW+ivreS6uuS9nOWkqV0p5paH6Z2pKD8hW+aWsOWRvemZpOiBjF0pIOWkp+i3g+i/myDlj43lj7Pov5Dliqgg5YWt5Zub5LqL5Lu2IOWFreWbm+i/kOWKqCDlpKnlronpl6jkuovku7Yg5aSp5a6J6ZaA5LqL5Lu2IOWFq+S5neWtpui/kCDms5Xova7lip8g5rOV6Lyq5YqfIOWPsOeLrCDoh7rnjagg5riv54usIOiXj+eLrCDnlobni6wg5Lic56qBKD8957uE57uHfOWIhuWtkHzlir/lipspIOi+vui1luWWh+WYmyDmsJHov5Dkurrlo6sg5Lmg6L+R5bmzIOe/kui/keW5syDmr5vms73kuJwg5q+b5r6k5p2xIOavm+S4u+W4rSDpgpPlsI/lubMg6YSn5bCP5bmzIOaxn+azveawkSDmsZ/mvqTmsJEg6IOh6ZSm5rabIOiDoemMpua/pCDmuKnlrrblrp0g6JKL5LuL55+zIOiUo+S7i+efsyDokovnu4/lm70g6JSh6Iux5paHIOi1lua4heW+tyDph5HmraPmgakg5pmu5LqsIOazvei/nuaWr+WfuiDnibnmnJfmma4gKD88IeWbmynlt53mma4oPyFb6YCa5rSxXSkgKD88IeekvCnmi5znmbsoPyFb6Zeo5aCC5bGxXSkg5YWa5Lit5aSuIOm7qOS4reWkriDmlL/msrvlsYDluLjlp5Qg5YWx5Lqn5Li75LmJIOWFseeUouS4u+e+qSDnpL7kvJrkuLvkuYkg56S+5pyD5Li7576pIOmprOWFi+aAnSDppqzlhYvmgJ0g5YiX5a6BKD8h5qC85YuSfOaWr+WFiykg5YiX5a+nIOaWr+Wkp+aelyg/IeagvOWLkikg5biD5bCU5LuA57u05YWLIOiLj+e7tOWfgyg/IeiMqOWFiykg5q+b5Li75LmJIOazleilv+aWryDnurPnsrkg57SN57K5IOW4jOeJueWLkiDloqjntKLph4zlsLwg5peg5pS/5bqc5Li75LmJIOWGm+WbveS4u+S5iSDmnoHmnYPkuLvkuYkg5qW15qyK5Li7576pIOenjeaXj+S4u+S5iSDnmb3kurroh7PkuIog5rCR57K55Li75LmJIOWIhuijguS4u+S5iSDpopzoibLpnanlkb0g5rCR5Li75YWaIOWFseWSjOWFmiDloZTliKnnj60g5Z+65Zyw57uE57uHIOS8iuaWr+WFsOWbvSDlk4jpqazmlq8ifV0sImFkdWx0Ijoi6IKJ5qOSIOWwj+eptCDonJznqbQg6aqa56m0IOa3q+eptCDpmLTojI4g6Zmw6I6WIOmYtOmBkyDpmbDpgZMg6Zi06JKCIOm+n+WktCAoPzwhW+WupOWbvemmhuWcuuWig10p5YaF5bCEKD8hW+WHu+eUtemXqOeureeoi+aJi+eBr+WFpee6v10pIOmrlOWFp+WwhOeyviAoPzwhW+i3r+eql+a4r+WHuui/m+mXqOWFs+a4oeaOpeerr+e8uuS6uuaIt+W3t+esvF0p5Y+j5LqkKD8hW+S6jOaOpeS7o+aNouaYk+iwiOa1geaxh+e7meeUseWPieeVjF0pIOiCm+S6pCAoPzwh5rC0KeS5s+S6pCg/IeiejSkgKD88IVvmu6HkuI3miYtdKei2s+S6pCg/IVvmmJPmjaLpgJrku5jlvoBdKSDnsr7mtrIg5rer5rC0IOiCieS+v+WZqCDmgKflpbQg6Ieq5oWwIOaJi+a3qyIsIm1pbm9yIjoi5bm85aWzIOW5vOerpSDlpbPnq6Ug55S356ulIOiQneiOiSDomL/ojokg5q2j5aSqIOWwj+WtpueUnyDlsI/lrbjnlJ8g5Yid5Lit55SfIOacquaIkOW5tCDlubzpvb8iLCJhbHdheXMiOiLmgYvnq6Ug5oiA56ulIOeCvOmTnCDlhL/nq6XoibLmg4UifQ==';

// groups：once 出现一次就要看；often 在战斗和恐怖故事里也常见，出现 limit 次才要看；latin 是英文写法。
// adult：自己没标 R18 却写了这些，要让人看一眼，免得没登录的人也看得到。minor：和 R18 内容一起出现才算。always：出现就算。
const lists = JSON.parse(Buffer.from(LISTS, 'base64').toString('utf8'));
const any = text => new RegExp(text.trim().split(/\s+/).join('|'), 'g');
const RULES = lists.groups.map(group => ({ ...group, latin: group.latin && new RegExp(group.latin, 'g'), once: any(group.once), often: group.often && any(group.often) }));
const adult = any(lists.adult), minor = any(lists.minor), always = any(lists.always);
// 「禁止 R18G」「不要出现血腥描写」这类要求本身不算。
const FORBID = /(?:禁止|严禁|禁写|禁用|不要|不得|不许|不可|不写|不含|不涉及|不包含|避免|切勿|请勿|拒绝|杜绝)[^。！？\n]{0,18}$/;
// 用空格、星号、零宽字符隔开的词，合起来再看。
const tidy = text => text.normalize('NFKC').toLowerCase().replace(/[\s*_~`·•.\-|\u200b-\u200f\u2060\ufeff]+/g, '');

function* hits(rule, text) {
    rule.lastIndex = 0;
    for (let hit; (hit = rule.exec(text));) {
        if (!hit[0]) { rule.lastIndex++; continue; }
        if (!FORBID.test(text.slice(Math.max(0, hit.index - 30), hit.index))) yield { word: hit[0], around: text.slice(Math.max(0, hit.index - 24), hit.index + hit[0].length + 24).replace(/^[^<>]{0,24}>|<[^<>]*(?:>|$)/g, '') };
    }
}

// pieces 是 { where, text } 一段段的内容。返回要人看的词，写明在哪、前后文是什么。
function check(pieces, { r18 = false } = {}) {
    const found = new Map(), add = (group, where, hit) => {
        const key = group + '/' + hit.word;
        if (!found.has(key)) found.set(key, { group, word: hit.word, where, around: hit.around, count: 0 });
        found.get(key).count++;
    };
    const often = new Map();
    let sexual = null, young = null;
    for (const { where, text: raw } of pieces) {
        const text = tidy(raw), spaced = raw.normalize('NFKC').toLowerCase();
        for (const rule of RULES) {
            // 英文词看原文，合起来看会和乱码、别的单词连成一片。
            if (rule.latin) for (const hit of hits(rule.latin, spaced)) add(rule.name, where, hit);
            for (const hit of hits(rule.once, text)) add(rule.name, where, hit);
            if (rule.often) for (const hit of hits(rule.often, text)) { const list = often.get(rule) || []; list.push([where, hit]); often.set(rule, list); }
        }
        for (const hit of hits(always, text)) add('涉及未成年人', where, hit);
        if (!sexual) for (const hit of hits(adult, text)) { sexual = [where, hit]; break; }
        if (!young) for (const hit of hits(minor, text)) { young = [where, hit]; break; }
    }
    for (const [rule, list] of often) if (list.length >= rule.limit) for (const [where, hit] of list) add(rule.name, where, hit);
    if (sexual && !r18) add('有 R18 内容但没标 R18', ...sexual);
    if (young && (sexual || r18)) add('涉及未成年人', ...young);
    return [...found.values()].sort((a, b) => b.count - a.count).slice(0, 12);
}
module.exports = { check, VERSION, lists };

if (require.main === module) {
    const file = process.argv[2];
    console.log(file ? Buffer.from(JSON.stringify(JSON.parse(require('node:fs').readFileSync(file, 'utf8')))).toString('base64') : JSON.stringify(lists, null, 2));
}
