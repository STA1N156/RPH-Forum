// Artwork and rules for the first official Typhon Cup.
const TyphonCup = {
    emits: ['leave'],
    setup() {
        const tracks = [
            { art: 'romance', name: '心动纯爱', theme: '纯爱、陪伴与双向奔赴' },
            { art: 'sandbox', name: '万象沙盒', theme: '多角色、多势力的自由探索' },
            { art: 'wildcard', name: '脑洞大开', theme: '非常规视角与特殊互动规则' }
        ];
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
        const showEntry = () => {
            entry.value.focus({ preventScroll: true });
            entry.value.scrollIntoView({ block: 'start' });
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
        return { tracks, awards, email, poster, posterDialog, copyStatus, copyEmail, showPoster, entry, showEntry };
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
                    <button class="cup-jump" @click="showEntry">查看投稿方式 <span aria-hidden="true">↓</span></button>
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
                    <p>邮件标题用「【提丰杯】＋赛区＋作品名」。发送成功即正式交稿，请仅投递一次。</p>
                </div>
                <div class="cup-ticket-foot">赛事交流 QQ 群 <b>1135775596</b></div>
            </aside>
            <section class="cup-prizes" aria-labelledby="prize-title">
                <h2 id="prize-title">全赛事奖池</h2>
                <div class="cup-prize-values"><p><b>4 万+</b> 饼干</p><p><b>2,100</b> 元京东 E 卡</p></div>
                <p>另设五项全场单人奖，发放 KFC 礼品卡。排名奖与一项全场单人奖可兼得。</p>
                <details><summary>各赛区排名奖</summary><table><thead><tr><th>每赛区名次</th><th>饼干 / 人</th><th>京东 E 卡 / 人</th></tr></thead><tbody>
                    <tr v-for="row in awards" :key="row[0]"><td v-for="(value, i) in row" :key="i">{{ value }}</td></tr>
                </tbody></table></details>
            </section>
            <section class="cup-schedule" aria-labelledby="schedule-title">
                <h2 id="schedule-title">发布与开奖</h2>
                <dl><dt>评委评分结束</dt><dd>收到通知后，即可自行将参赛卡发布至广场。</dd>
                    <dt>2027 年 2 月 14 日</dt><dd>公布最终排名并发奖。感谢 sta1n 提供奖品支持。</dd></dl>
            </section>
        </div>
        <dialog class="cup-lightbox" ref="posterDialog" aria-labelledby="cup-poster-title" @click.self="$event.currentTarget.close()">
            <div v-if="poster"><header><strong id="cup-poster-title">{{ poster.title }}</strong><button autofocus aria-label="关闭海报" @click="$refs.posterDialog.close()">×</button></header><img :src="poster.url" :alt="poster.title"></div>
        </dialog>
    </main>`
};
