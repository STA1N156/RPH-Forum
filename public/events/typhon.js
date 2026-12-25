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
        const requested = new URLSearchParams(location.search).get('track');
        const selectedTrack = Vue.ref(tracks.find(t => t.art === requested) || tracks[0]);
        const awards = [
            ['第 1 名', '5,000', '300 元'],
            ['第 2 名', '3,000', '200 元'],
            ['第 3 名', '2,000', '100 元'],
            ['第 4–5 名', '1,000', '50 元'],
            ['第 6–10 名', '500', '—']
        ];
        const solo = [
            ['最佳 RP 卡奖', '100 元'], ['最佳文风奖', '50 元'], ['最具创新奖', '50 元'], ['最佳人设奖', '50 元'], ['老大偏爱奖', '每名 50 元']
        ];
        // 赛程按北京时间判断现在走到哪一步：已过的变灰，当前这一步标「进行中」。
        const phases = [
            { at: '2026 年 11 月 28 日', start: '2026-11-28T00:00:00+08:00', text: '开放投稿，按赛区分批盲审。每个赛区满 8 件或满 14 天开评一批，7 天内出分。' },
            { at: '评委评分结束后', start: '2026-11-28T00:00:00+08:00', text: '收到放行通知，即可用自己的账号把参赛卡发布到广场。', rolling: true },
            { at: '2027 年 1 月 31 日 23:59', start: '2027-02-01T00:00:00+08:00', text: '截止投稿，以邮件发送时间为准。' },
            { at: '2 月 1 日至 9 日', start: '2027-02-01T00:00:00+08:00', text: '完成收尾评分、仲裁与单项奖合议。' },
            { at: '2 月 10 日至 13 日', start: '2027-02-10T00:00:00+08:00', text: '统分，拟获奖名单公示 3 天。' },
            { at: '2027 年 2 月 14 日', start: '2027-02-14T00:00:00+08:00', text: '公布最终排名并发奖。获奖卡按第 1–3、4–6、7–10 名分批推荐，每批间隔 2 天；未进赛区前十的单人奖作品进入第一批。感谢 sta1n 提供奖品支持。' }
        ];
        const now = Date.now();
        const deadline = Date.parse('2027-01-31T23:59:00+08:00');
        // 按整天算还剩几天；最后一天显示「今天截稿」。
        const daysLeft = Math.max(0, Math.floor((deadline - now) / 86400000));
        const leftText = daysLeft ? '还有 ' + daysLeft + ' 天' : '今天截稿';
        const open = now >= Date.parse(phases[0].start) && now <= deadline;
        const current = phases.reduce((at, p, i) => (!p.rolling && now >= Date.parse(p.start) ? i : at), 0);
        const phaseState = i => (i === current || (phases[i].rolling && open) ? 'now' : i < current ? 'past' : 'next');
        const status = now > Date.parse('2027-02-14T00:00:00+08:00') ? '已出榜' : open ? '进行中' : now > deadline ? '评审中' : '即将开始';
        const art = name => '/events/typhon/' + name + '.webp?v=12';
        const email = '819167238@qq.com';
        const standalone = document.documentElement.dataset.eventPage === 'cup';
        const posters = [
            { art: 'cup', title: '提丰杯赛事总海报' },
            ...tracks.map(t => ({ art: t.art, title: t.name + '赛区海报' }))
        ];
        const posterSrc = p => art(p.art + '-poster');
        const poster = Vue.ref(null);
        const posterDialog = Vue.ref(null);
        const posterBody = Vue.ref(null);
        const enlarged = Vue.ref(false);
        const copyStatus = Vue.ref('');
        const copied = Vue.ref(false);
        let feedbackTimer;

        // 换赛区、换海报：内容从点的那一侧滑进来；高度不同就跟着变，下面的正文不会猛地跳一下。
        const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
        const ease = 'cubic-bezier(.2,.8,.25,1)';
        const slide = (el, step) => {
            if (calm.matches || !el?.animate) return;
            el.animate([{ opacity: 0, transform: 'translateX(' + 22 * step + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: ease });
        };
        const ruleSheet = Vue.ref(null);
        const ruleBody = Vue.ref(null);
        const selectTrack = async track => {
            const step = Math.sign(tracks.indexOf(track) - tracks.indexOf(selectedTrack.value));
            if (!step) return;
            const sheet = ruleSheet.value;
            const before = sheet?.offsetHeight;
            selectedTrack.value = track;
            // 分享链接和刷新都停在当前赛区。
            if (standalone) {
                const url = new URL(location.href);
                url.searchParams.set('track', track.art);
                history.replaceState(history.state, '', url);
            }
            await Vue.nextTick();
            slide(ruleBody.value, step);
            const after = sheet?.offsetHeight;
            if (!calm.matches && sheet?.animate && before && after && before !== after)
                sheet.animate([{ height: before + 'px', overflow: 'clip' }, { height: after + 'px', overflow: 'clip' }], { duration: 240, easing: ease });
        };
        const stepTrack = step => {
            const next = tracks[tracks.indexOf(selectedTrack.value) + step];
            if (next) selectTrack(next);
        };
        // 手机上左右划：规则卡换赛区，海报换下一张。竖着滑照常滚动。
        let touch = null;
        const swipeStart = event => { touch = event.touches.length === 1 ? event.touches[0] : null; };
        const swipeEnd = (event, move) => {
            if (!touch) return;
            const dx = event.changedTouches[0].clientX - touch.clientX;
            const dy = event.changedTouches[0].clientY - touch.clientY;
            touch = null;
            if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.8) move(dx < 0 ? 1 : -1);
        };

        const preload = art => { const image = new Image(); image.decoding = 'async'; image.src = posterSrc({ art }); };
        const neighbour = step => posters[(posters.findIndex(p => p.art === poster.value.art) + step + posters.length) % posters.length];
        const showPoster = async (art, step = 0) => {
            poster.value = posters.find(p => p.art === art);
            enlarged.value = false;
            await Vue.nextTick();
            if (!posterDialog.value) return;
            if (!posterDialog.value.open) posterDialog.value.showModal();
            posterBody.value.scrollTo(0, 0);
            if (step) slide(posterBody.value.querySelector('img'), step);
            // 前后两张先取好，切过去不用等。
            for (const near of [1, -1]) preload(neighbour(near).art);
        };
        const stepPoster = step => showPoster(neighbour(step).art, step);
        // 等关闭动画放完再清空，画面不会先空一下。
        const clearPoster = () => setTimeout(() => { if (!posterDialog.value?.open) poster.value = null; }, 220);
        // 目录条标出正在看的那一段。
        const section = Vue.ref('');
        let spy;
        Vue.onMounted(() => {
            if (typeof IntersectionObserver !== 'function') return;
            const seen = new Map();
            spy = new IntersectionObserver(entries => {
                for (const e of entries) seen.set(e.target.id, e.isIntersecting || e.boundingClientRect.top < 0);
                const passed = [...document.querySelectorAll('.cup-page h2[id]')].filter(h => h.getBoundingClientRect().top < window.innerHeight * .42);
                section.value = passed.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0]?.id || '';
            }, { rootMargin: '0px 0px -58% 0px', threshold: [0, 1] });
            document.querySelectorAll('.cup-page h2[id]').forEach(h => spy.observe(h));
        });
        Vue.onUnmounted(() => spy?.disconnect());
        const copyEmail = async () => {
            try {
                await navigator.clipboard.writeText(email);
                copied.value = true;
                copyStatus.value = '';
            } catch {
                copied.value = false;
                copyStatus.value = '请选中上方邮箱复制';
            }
            clearTimeout(feedbackTimer);
            feedbackTimer = setTimeout(() => { copyStatus.value = ''; copied.value = false; }, 2600);
        };
        Vue.onUnmounted(() => clearTimeout(feedbackTimer));
        return {
            standalone, tracks, selectedTrack, awards, solo, phases, phaseState, leftText, open, status, art, email,
            copyStatus, copied, copyEmail, poster, posterDialog, posterBody, enlarged, showPoster, stepPoster, clearPoster, posterSrc,
            ruleSheet, ruleBody, selectTrack, stepTrack, swipeStart, swipeEnd, section
        };
    },
    template: `
    <main class="cup-page">
        <a v-if="!standalone" class="cup-back" href="/" @click.exact.prevent="$emit('leave')">← 返回广场</a>
        <section class="cup-hero" aria-labelledby="cup-title">
            <img class="cup-hero-art" src="/events/typhon/key-v3.webp" width="1472" height="704" fetchpriority="high" alt="">
            <div class="cup-hero-copy">
                <p class="cup-organizer"><span class="cup-status" :class="{ live: open }">{{ status }}</span>RP Hub 官方赛事 · 第一届</p>
                <h1 id="cup-title">提丰杯</h1>
                <p class="cup-subtitle">RP 卡创作大奖赛</p>
                <p class="cup-hero-meta">三个赛区独立评审，各取前十 · 奖池 4 万+ 饼干与 2,100 元京东 E 卡</p>
                <div class="cup-hero-actions">
                    <a class="cup-jump" href="#entry-title">报名与交稿</a>
                    <button class="cup-poster-link" type="button" @click="showPoster('cup')">看赛事海报</button>
                </div>
            </div>
        </section>
        <nav class="cup-nav" aria-label="提丰杯目录">
            <a v-for="[id, name] in [['cup-rules-title', '赛区与规则'], ['entry-title', '投稿方式'], ['prize-title', '奖池'], ['schedule-title', '赛程']]"
                :key="id" :href="'#' + id" :aria-current="section === id ? 'true' : null">{{ name }}</a>
            <p class="cup-countdown" v-if="open"><time datetime="2027-01-31T23:59+08:00">1 月 31 日截稿</time><b>{{ leftText }}</b></p>
        </nav>
        <div class="cup-layout">
            <section class="cup-rules" aria-labelledby="cup-rules-title">
                <h2 tabindex="-1" id="cup-rules-title">赛区与规则</h2>
                <p class="cup-lede">每人限选一个赛区，提交一件活动期间新创的作品。三个赛区独立评审，各取前十。</p>
                <div class="cup-rule-selector" role="group" aria-label="查看各赛区规则">
                    <button v-for="t in tracks" :key="t.art" type="button" class="cup-track" :data-track="t.art"
                        :aria-pressed="selectedTrack.art === t.art" aria-controls="track-rules" @click="selectTrack(t)">
                        <img :src="art(t.art)" width="630" height="788" alt="" decoding="async">
                        <span class="cup-track-name"><strong>{{ t.name }}</strong><small>{{ t.theme }}</small></span>
                    </button>
                </div>
                <section id="track-rules" class="cup-rule-sheet" aria-labelledby="track-title" ref="ruleSheet"
                    @touchstart.passive="swipeStart" @touchend.passive="swipeEnd($event, stepTrack)">
                  <div ref="ruleBody">
                    <div class="cup-track-head">
                        <h3 id="track-title" aria-live="polite">{{ selectedTrack.name }}<small>{{ selectedTrack.theme }}</small></h3>
                        <button class="cup-track-open" type="button" :aria-label="'查看' + selectedTrack.name + '赛区海报'"
                             @click="showPoster(selectedTrack.art)">赛区海报</button>
                    </div>
                    <dl class="cup-track-facts">
                        <div><dt>写什么</dt><dd>{{ selectedTrack.direction }}</dd></div>
                        <div><dt>注意</dt><dd>{{ selectedTrack.note }}</dd></div>
                        <div><dt>建议字数</dt><dd><b>{{ selectedTrack.length }}</b>（{{ selectedTrack.scope }}）<small>只用来判断基础完成度，排名按下表评分。</small></dd></div>
                    </dl>
                    <details class="cup-rubric" open>
                        <summary>{{ selectedTrack.name }}评分表 <span>满分 100 分</span></summary>
                        <table :aria-label="selectedTrack.name + '评分表'">
                            <thead><tr><th scope="col">评分项</th><th scope="col">分值</th><th scope="col">评审看点</th></tr></thead>
                            <tbody>
                                <tr v-for="row in selectedTrack.scores" :key="row[0]">
                                    <th scope="row">{{ row[0] }}</th><td><span class="cup-weight" :style="{ '--w': row[1] }">{{ row[1] }}</span></td><td>{{ row[2] }}</td>
                                </tr>
                            </tbody>
                        </table>
                    </details>
                  </div>
                </section>
                <h3 class="cup-common-title">通用规则</h3>
                <p class="cup-lede">三个赛区都适用。请在收到本批放行通知后再公开发布。</p>
                <div class="cup-common-rules">
                    <details><summary>参赛资格与定稿</summary><p>群内成员可参加，评委须回避参赛。以第一封邮件的赛区、作品和版本为准，后续重复投递无效。发出后不得改稿、换区或撤回。仅在核实附件损坏、无法导入时，可重传同一版本。</p></details>
                    <details><summary>原创、内容与合规</summary><p>三赛区均禁 R18。广场已发布的旧卡、抄袭盗卡、洗稿套壳、未授权搬运或改编、未经打磨的一键生成卡、低质量批量模板、缺少核心设定或无法互动的作品，均不进入评分。作品与投稿材料不得攻击他人或恶意引战。</p><p>违规一经核实将取消资格，已发布作品予以下架；严重违规可影响后续赛季参赛资格。评审期间以红包或利益交换接触评委，也会被取消资格。</p></details>
                    <details><summary>盲审、仲裁与同分处理</summary><p>每个赛区满 8 件或满 14 天开评一批，7 天内出分。每件作品由两位评委匿名独立评分，取平均分。分差超过 10 分时由第三位评委补评，取最接近的两个分数的平均值。</p><p>同分时先比本赛区权重最高的两项，同权重按评分表顺序；再比较「互动体验与可玩性」「创意与综合印象」中尚未比较的项目。仍相同，由管理组盲评裁决。各赛区独立排名。</p></details>
                    <details><summary>什么时候能发广场？</summary><p>收到通知前公开作品会破坏盲审，取消评奖资格。放行后用自己的账号发布，在简介注明「第一届提丰杯参赛作品」及匿名编号。可调整卡名、封面和简介，正文、角色设定和世界书须与交稿版本一致。</p><p>放行后 7 天内未发布视为放弃赛季内公开发布，仍保留评奖资格。放行通知仅告知可发布，分数和点评随最终榜单公布。</p></details>
                </div>
            </section>
            <aside class="cup-entry" aria-labelledby="entry-title">
                <h2 id="entry-title" tabindex="-1">报名与交稿</h2>
                <div class="cup-ticket-date">
                    <span>投稿截止</span>
                    <time datetime="2027-01-31T23:59+08:00">2027.01.31 <small>23:59</small></time>
                    <em v-if="open">{{ leftText }}</em>
                </div>
                <div class="cup-ticket-main">
                    <p class="cup-label">投稿邮箱</p>
                    <p class="cup-email">{{ email }}</p>
                    <button class="cup-copy" type="button" @click="copyEmail">
                        <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/></svg>
                        {{ copied ? '已复制' : '复制投稿邮箱' }}
                    </button>
                    <small role="status">{{ copyStatus }}</small>
                    <ol class="cup-steps">
                        <li><b>选好赛区</b>每人一个赛区、一件作品，发出后不能改。</li>
                        <li><b>写好标题</b>「【提丰杯】＋赛区＋作品名」，例如：<span class="cup-subject">【提丰杯】脑洞大开-午夜便利店守则</span></li>
                        <li><b>附上作品</b>平台导出的 JSON 或 PNG，发送前确认能正常导入、开场白显示正常。</li>
                    </ol>
                    <details><summary>邮件正文要写的内容</summary>
                        <ul><li>作者昵称与 ID、参赛赛区、作品名、作品简介。</li>
                            <li>赛区补充说明、推荐模型与实测表现；注明非自制素材来源，IP 二创写明原作、角色出处与时间线。</li>
                            <li>原创与合规声明：作品为活动期间新创、仅投一区一件、素材已获所需授权，并同意赛事规则。</li>
                        </ul>
                    </details>
                </div>
                <div class="cup-ticket-foot"><span>赛事交流 QQ 群</span><b>1135775596</b></div>
            </aside>
            <section class="cup-prizes" aria-labelledby="prize-title">
                <h2 tabindex="-1" id="prize-title">全赛事奖池</h2>
                <div class="cup-rewards">
                    <div class="cup-prize-values">
                        <p><small>饼干</small><b>4 万+</b></p>
                        <p><small>京东 E 卡</small><b>2,100 元</b></p>
                        <p class="cup-prize-note">另设五项全场单人奖，发放 KFC 礼品卡。排名奖与一项全场单人奖可以兼得。</p>
                    </div>
                    <img :src="art('trophy')" width="630" height="786" alt="" loading="lazy">
                </div>
                <details open><summary>各赛区排名奖 <span>每个赛区各取前十</span></summary><table class="cup-award-table"><thead><tr><th>名次</th><th>饼干 / 人</th><th>京东 E 卡 / 人</th></tr></thead><tbody>
                    <tr v-for="row in awards" :key="row[0]"><th scope="row">{{ row[0] }}</th><td>{{ row[1] }}</td><td>{{ row[2] }}</td></tr>
                </tbody></table></details>
                <details><summary>全场单人奖 <span>KFC 礼品卡</span></summary><table class="cup-award-table"><thead><tr><th>奖项</th><th>KFC 礼品卡 / 人</th></tr></thead><tbody>
                    <tr v-for="row in solo" :key="row[0]"><th scope="row">{{ row[0] }}</th><td>{{ row[1] }}</td></tr>
                </tbody></table><p>老大偏爱奖名额由主办方确定，可空缺或增发。每件作品最多获一项单人奖，本届不设参与奖。</p></details>
            </section>
            <section class="cup-schedule" aria-labelledby="schedule-title">
                <h2 tabindex="-1" id="schedule-title">赛程</h2>
                <ol>
                    <li v-for="(p, i) in phases" :key="p.at" :class="phaseState(i)">
                        <b>{{ p.at }}<small v-if="phaseState(i) === 'now'">进行中</small></b>
                        <p>{{ p.text }}</p>
                    </li>
                </ol>
            </section>
        </div>
        <footer class="event-footer" v-if="standalone">
            <a href="/" @click.exact.prevent="$emit('leave')">← 返回广场</a>
            <a href="/events/archive.html">往届赛事 →</a>
            <a href="#top">回到顶部 ↑</a>
        </footer>
        <dialog class="cup-lightbox" ref="posterDialog" aria-labelledby="cup-poster-title"
            @keydown.left.prevent="stepPoster(-1)" @keydown.right.prevent="stepPoster(1)"
            @click.self="posterDialog.close()" @close="clearPoster">
            <div v-if="poster">
                <header>
                    <strong id="cup-poster-title" aria-live="polite">{{ poster.title }}</strong>
                    <a class="cup-save" :href="posterSrc(poster)" :download="poster.title + '.webp'">保存图片</a>
                    <button type="button" aria-label="上一张海报" @click="stepPoster(-1)">‹</button>
                    <button type="button" aria-label="下一张海报" @click="stepPoster(1)">›</button>
                    <button type="button" autofocus aria-label="关闭海报" @click="posterDialog.close()">×</button>
                </header>
                <div class="cup-poster-body" ref="posterBody" @touchstart.passive="swipeStart" @touchend.passive="enlarged || swipeEnd($event, stepPoster)">
                    <button type="button" :aria-label="enlarged ? '缩小海报' : '放大海报'" :aria-pressed="enlarged" @click="enlarged = !enlarged">
                        <img :key="poster.art" :src="posterSrc(poster)" :alt="poster.title" width="1200" height="2040">
                    </button>
                </div>
                <p class="cup-poster-tip">点海报放大，左右滑动或按左右键切换。四张：总海报和三个赛区。</p>
            </div>
        </dialog>
    </main>`
};
