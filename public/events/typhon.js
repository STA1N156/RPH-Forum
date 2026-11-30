// Artwork and rules for the first official Typhon Cup.
const TyphonCup = {
    emits: ['leave'],
    setup() {
        const tracks = [
            {
                art: 'romance',
                name: '心动纯爱',
                theme: '纯爱、陪伴与双向奔赴',
                scope: '正文＋角色设定',
                length: '2 万字',
                direction: '围绕两人的相处写出可信的情感递进。允许误会与波折，主结局须走向互相理解与治愈的 HE。',
                note: '排除 NTR、恶性虐恋和重度血腥暴力。投稿时写明情感主线与 HE 走向。',
                scores: [
                    ["世界书质量", 15, "关系阶段与共同记忆条目跟得上情感推进；日常事件与细节触发自然；结构清晰，token 占用合理"],
                    ["角色与剧情设计", 25, "情感升温逻辑递进可信；人设鲜活立体、有记忆点；长期对话性格稳定、不 OOC"],
                    ["UI 与视觉呈现", 10, "界面干净克制、不打断阅读与对话沉浸感；视觉风格与作品纯爱氛围匹配，素材合规"],
                    ["技术完成度", 10, "开场白有画面感与代入感；日常对话长短句与语气稳定；排版格式整洁无报错"],
                    ["互动体验与可玩性", 25, "日常相处细腻耐聊、不寡淡；情感互动回应多样、有拉扯或陪伴张力；让人有持续聊下去的动力"],
                    ["创意与综合印象", 15, "有令人印象深刻的名场面、相处细节或台词；双向奔赴与 HE 落点圆满自然；整体感染力"],
                ]
            },
            {
                art: 'sandbox',
                name: '万象沙盒',
                theme: '多角色、多势力的自由探索',
                scope: '正文＋世界书',
                length: '20 万字',
                direction: '给玩家明确的开局身份、多条探索路线或阶段目标。行动应能改变局面，各阵营要有自己的立场和行动逻辑。',
                note: '世界书按地域、势力、人物或事件分层。投稿时说明世界架构与路线，有数值、背包、状态栏或事件机制时写明核心规则。',
                scores: [
                    ["世界书质量", 25, "地域、势力、人物与事件分层清晰；常驻与按需触发分配得当、关键词命中准确；前后设定严密自洽无冲突"],
                    ["角色与剧情设计", 20, "各方阵营或登场角色立场鲜明、不脸谱化；主支线脉络与世界运转逻辑立得住；多轮交互不崩人设"],
                    ["UI 与视觉呈现", 10, "状态栏／地图／面板等界面清晰直观，手机端适配正常；整体美术风格统一，素材来源合规"],
                    ["技术完成度", 15, "开局切入顺畅、身份与目标引导清楚；变量、正则或状态更新稳定可靠；长对话下上下文控制良好"],
                    ["互动体验与可玩性", 20, "行动选择自由度高、玩家决策能产生真实反馈；可探索支线与随机交互丰富；中后期不枯燥、耐玩度高"],
                    ["创意与综合印象", 10, "世界观题材或沙盒机制有辨识度、不套模板；整体沉浸感与史诗／探索氛围"],
                ]
            },
            {
                art: 'wildcard',
                name: '脑洞大开',
                theme: '非常规视角与特殊互动规则',
                scope: '正文＋角色设定＋世界书',
                length: '2 万字',
                direction: '让玩家从开场就知道自己能做什么、受什么限制。特殊设定应在后续对话中持续产生反馈。',
                note: '用一两句话讲清核心点子和特殊规则。排除只有猎奇开场、后续退化为普通陪聊的作品，以及恶意玩梗、冒犯他人的内容。',
                scores: [
                    ["世界书质量", 15, "特殊规则、异常现象或隐藏信息条目化清晰；触发时机贴合玩法节点；体量精炼不冗余"],
                    ["角色与剧情设计", 20, "非常规前提下角色反应或叙事口吻立得住；特殊规则前后逻辑自洽、不吃书；节奏紧凑有悬念或包袱"],
                    ["UI 与视觉呈现", 10, "界面或排版巧思能为特殊设定增色（如档案、终端、通告单等，不强制炫技），阅读清晰且素材合规"],
                    ["技术完成度", 15, "开场白迅速建立奇特情境并给出清晰的互动入口；特殊交互规则在主流模型下稳定生效；格式整洁"],
                    ["互动体验与可玩性", 15, "好点子真正变成好玩的互动博弈或解谜／整活体验；十轮以上仍能维持设定乐趣、不退化成普通闲聊"],
                    ["创意与综合印象", 25, "核心脑洞切入点新颖独特、让人眼前一亮；反转、幽默感或规则巧思令人拍案；整体记忆点"],
                ]
            },
        ];
        const selectedTrack = Vue.ref(tracks[0]);
        const awards = [
            ['第 1 名', '5,000', '300 元'],
            ['第 2 名', '3,000', '200 元'],
            ['第 3 名', '2,000', '100 元'],
            ['第 4–5 名', '1,000', '50 元'],
            ['第 6–10 名', '500', '—']
        ];
        const email = '819167238@qq.com';
        const poster = Vue.ref(null);
        const posterDialog = Vue.ref(null);
        const copyStatus = Vue.ref('');
        const entry = Vue.ref(null);
        const rules = Vue.ref(null);
        const jumpTo = (heading) => {
            heading.focus({ preventScroll: true });
            heading.scrollIntoView({ block: 'start' });
        };
        const showPoster = async (art, title) => {
            poster.value = { url: '/events/typhon/' + art + '-poster.webp', title };
            await Vue.nextTick();
            posterDialog.value.showModal();
            posterDialog.value.scrollTop = 0;
        };
        const copyEmail = async () => {
            try {
                await navigator.clipboard.writeText(email);
                copyStatus.value = '邮箱已复制';
            } catch {
                copyStatus.value = '请选中上方邮箱复制';
            }
        };
        return { tracks, awards, email, poster, posterDialog, copyStatus, copyEmail, showPoster, entry, rules, jumpTo, selectedTrack };
    },
    template: `
    <main class="cup-page">
        <a class="cup-back" href="/" @click.exact.prevent="$emit('leave')">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 5-7 7 7 7M3 12h18"/></svg>
            返回广场
        </a>
        <section class="cup-hero" aria-labelledby="cup-title">
            <div class="cup-orbit" aria-hidden="true"></div>
            <div class="cup-hero-copy">
                <p class="cup-organizer">RP HUB 官方赛事 <span>第一届</span></p>
                <h1 id="cup-title">提丰杯</h1>
                <p class="cup-subtitle">RP 卡创作大奖赛</p>
                <div class="cup-hero-actions">
                    <button class="cup-jump" @click="jumpTo(rules)">比赛规则 <span aria-hidden="true">↓</span></button>
                    <button class="cup-poster-link" @click="jumpTo(entry)">投稿方式</button>
                    <button class="cup-poster-link" @click="showPoster('cup', '提丰杯赛事总海报')">赛事总海报 <span aria-hidden="true">↗</span></button>
                </div>
            </div>
            <img class="cup-hero-art" src="/events/typhon/cup.webp" fetchpriority="high" alt="">
        </section>
        <div class="cup-layout">
            <section class="cup-divisions" aria-labelledby="tracks-title">
                <h2 id="tracks-title">参赛赛区</h2>
                <p class="cup-lede">每人限选一个赛区，提交一件作品。三个赛区独立评审，各取前十。</p>
                <div class="cup-tracks">
                    <button v-for="t in tracks" :key="t.art" class="cup-track" :class="'is-' + t.art"
                            :aria-label="'查看' + t.name + '赛区海报'" @click="showPoster(t.art, t.name + '赛区海报')">
                        <img :src="'/events/typhon/'+t.art+'.webp'" alt="">
                        <span class="cup-track-body"><strong>{{ t.name }}</strong><span>{{ t.theme }}</span></span>
                        <span class="cup-track-arrow" aria-hidden="true">↗</span>
                    </button>
                </div>
            </section>
            <aside class="cup-entry" aria-labelledby="entry-title">
                <h2 id="entry-title" ref="entry" tabindex="-1">报名与交稿</h2>
                <div class="cup-ticket-date">
                    <div><small>投稿截止</small><span>2027 年</span></div>
                    <p><time datetime="2027-01-31T23:59">01.31 <small>23:59</small></time></p>
                </div>
                <div class="cup-ticket-main">
                    <p class="cup-email">{{ email }}</p>
                    <button class="cup-copy" @click="copyEmail"><svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>复制投稿邮箱</button>
                    <small role="status" v-if="copyStatus">{{ copyStatus }}</small>
                    <p>以邮件发送时间为准，投稿即报名。标题写「【提丰杯】＋赛区＋作品名」，例如：</p>
                    <p class="cup-subject">【提丰杯】脑洞大开-午夜便利店守则</p>
                    <details><summary>邮件正文与附件</summary>
                        <ul><li>作者昵称与 ID、参赛赛区、作品名、作品简介。</li>
                            <li>赛区补充说明、推荐模型与实测表现；注明非自制素材来源，IP 二创写明原作、角色出处与时间线。</li>
                            <li>附原创与合规声明，确认作品为活动期间新创、仅投一区一件、素材已获所需授权并同意赛事规则。</li>
                            <li>附上平台导出的 JSON 或 PNG。发送前确认能正常导入、开场白显示正常。</li>
                        </ul>
                    </details>
                </div>
                <div class="cup-ticket-foot">赛事交流 QQ 群 <b>1135775596</b></div>
            </aside>
            <section class="cup-rules" aria-labelledby="cup-rules-title">
                <header class="cup-rule-heading"><h2 ref="rules" tabindex="-1" id="cup-rules-title">比赛规则</h2><span>第一届 · RP Hub 运营组</span></header>
                <p class="cup-rule-intro">每人选一个赛区，交一件活动期间新创的作品。请在收到本批放行通知后再公开发布。</p>
                <div class="cup-rule-selector" role="group" aria-label="查看各赛区规则">
                    <button v-for="t in tracks" :key="t.art" type="button" :aria-pressed="selectedTrack.art === t.art" @click="selectedTrack = t">{{ t.name }}</button>
                </div>
                <div class="cup-rule-sheet" :class="'sheet-' + selectedTrack.art">
                    <div class="cup-rule-overview"><div><h3>{{ selectedTrack.name }}赛区</h3><p>{{ selectedTrack.direction }}</p></div>
                        <div class="cup-rule-length"><small>建议完成度参考线</small><strong>{{ selectedTrack.length }}</strong><span>{{ selectedTrack.scope }}</span></div>
                    </div>
                    <p>{{ selectedTrack.note }}</p>
                    <p class="cup-rule-footnote">字数仅供判断基础完成度，排名按下表评分。</p>
                    <details class="cup-rubric"><summary>查看{{ selectedTrack.name }}评分表 <span>满分 100 分</span></summary>
                        <table><caption class="sr-only">{{ selectedTrack.name }}评分表</caption><thead><tr><th scope="col">评分项</th><th scope="col">分值</th><th scope="col">评审看点</th></tr></thead>
                        <tbody><tr v-for="row in selectedTrack.scores" :key="row[0]"><th scope="row">{{ row[0] }}</th><td>{{ row[1] }}</td><td>{{ row[2] }}</td></tr></tbody></table>
                    </details>
                </div>
                <div class="cup-common-rules">
                    <details><summary>参赛资格与定稿</summary><p>群内成员可参加，评委须回避参赛。以第一封邮件的赛区、作品和版本为准，后续重复投递无效。发出后不得改稿、换区或撤回。仅在核实附件损坏、无法导入时，可重传同一版本。</p></details>
                    <details><summary>原创、内容与合规</summary><p>三赛区均禁 R18。广场已发布的旧卡、抄袭盗卡、洗稿套壳、未授权搬运或改编、未经打磨的一键生成卡、低质量批量模板、缺少核心设定或无法互动的作品，均不进入评分。作品与投稿材料不得攻击他人或恶意引战。</p><p>违规一经核实将取消资格，已发布作品予以下架；严重违规可影响后续赛季参赛资格。评审期间以红包或利益交换接触评委，也会被取消资格。</p></details>
                    <details><summary>盲审、仲裁与同分处理</summary><p>每个赛区满 8 件或满 14 天开评一批，7 天内出分。每件作品由两位评委匿名独立评分，取平均分。分差超过 10 分时由第三位评委补评，取最接近的两个分数的平均值。</p><p>同分时先比本赛区权重最高的两项，同权重按评分表顺序；再比较「互动体验与可玩性」「创意与综合印象」中尚未比较的项目。仍相同，由管理组盲评裁决。各赛区独立排名。</p></details>
                    <details><summary>什么时候能发广场？</summary><p>收到通知前公开作品会破坏盲审，取消评奖资格。放行后用自己的账号发布，在简介注明「第一届提丰杯参赛作品」及匿名编号。可调整卡名、封面和简介，正文、角色设定和世界书须与交稿版本一致。</p><p>放行后 7 天内未发布视为放弃赛季内公开发布，仍保留评奖资格。放行通知仅告知可发布，分数和点评随最终榜单公布。</p></details>
                </div>
            </section>
            <section class="cup-prizes" aria-labelledby="prize-title">
                <h2 id="prize-title">全赛事奖池</h2>
                <div class="cup-prize-values"><p><b>4 万+</b> 饼干</p><p><b>2,100</b> 元京东 E 卡</p></div>
                <p>另设五项全场单人奖，发放 KFC 礼品卡。排名奖与一项全场单人奖可兼得。</p>
                <details><summary>全场单人奖</summary><p>最佳 RP 卡奖为 100 元 KFC 礼品卡；最佳文风奖、最具创新奖、最佳人设奖各 50 元。老大偏爱奖每名 50 元，名额由主办方确定，可空缺或增发。每件作品最多获一项单人奖，本届不设参与奖。</p></details>
                <details><summary>各赛区排名奖</summary><table><thead><tr><th>每赛区名次</th><th>饼干 / 人</th><th>京东 E 卡 / 人</th></tr></thead><tbody>
                    <tr v-for="row in awards" :key="row[0]"><td v-for="(value, i) in row" :key="i">{{ value }}</td></tr>
                </tbody></table></details>
            </section>
            <section class="cup-schedule" aria-labelledby="schedule-title">
                <h2 id="schedule-title">发布与开奖</h2>
                <dl><dt>2026 年 11 月 28 日</dt><dd>开放投稿，按赛区分批盲审。</dd><dt>评委评分结束</dt><dd>收到通知后，即可自行将参赛卡发布至广场。</dd>
                    <dt>2 月 1 日至 9 日</dt><dd>完成收尾评分、仲裁与单项奖合议。</dd><dt>2 月 10 日至 13 日</dt><dd>统分，拟获奖名单公示 3 天。</dd><dt>2027 年 2 月 14 日</dt><dd>公布最终排名并发奖。获奖卡按第 1–3、4–6、7–10 名分批推荐，每批间隔 2 天；未进赛区前十的单人奖作品进入第一批。感谢 sta1n 提供奖品支持。</dd></dl>
            </section>
        </div>
        <dialog class="cup-lightbox" ref="posterDialog" aria-labelledby="cup-poster-title" @click.self="$event.currentTarget.close()">
            <div v-if="poster"><header><strong id="cup-poster-title">{{ poster.title }}</strong><button autofocus aria-label="关闭海报" @click="$refs.posterDialog.close()">×</button></header><img :src="poster.url" :alt="poster.title"></div>
        </dialog>
    </main>`
};
