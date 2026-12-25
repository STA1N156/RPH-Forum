// 脚本检查结果怎么摆：队列卡面上一两行（brief），作品详情和投稿窗口里是完整的一份（report）。
// 检查本身在 card-scan.js。这里只提醒，不替人做决定。
const ScanView = (() => {
  const VERDICT = {
    text: ["CircleCheck", "纯文字，没有脚本"],
    page: ["PanelsTopLeft", "有界面，没有脚本"],
    script: ["CodeXml", "有脚本，没看到要留意的动作"],
  };

  const brief = {
    name: "scan-brief",
    props: { scan: Object, free: Boolean },
    computed: {
      verdict() { return VERDICT[this.scan.kind] || VERDICT.script; },
      // 无收益区的卡没直接上架，总有原因：敏感词、感叹号，或者别的查出来的东西。
      lines() {
        const { alerts, words = [], why = [] } = this.scan;
        const lines = alerts.map((alert) => ({ text: alert.title, more: alert.sites.slice(0, 2).join("、") + (alert.sites.length > 2 ? " 等 " + alert.sites.length + " 个网站" : "") }));
        if (words.length) lines.unshift({ text: "碰到了要留意的词", more: words.join("、") });
        if (!lines.length && this.free) for (const item of why) lines.push({ text: item.reason, more: item.where });
        return lines;
      },
    },
    template: `
      <div class="scan-brief" role="note">
        <p v-if="!scan" class="scan-busy"><st-icon name="LoaderCircle"></st-icon>正在检查有没有脚本…</p>
        <p v-else-if="scan.failed"><st-icon name="CircleHelp"></st-icon>脚本没有查成，点开作品会再查一次</p>
        <template v-else-if="lines.length">
          <p v-for="line in lines.slice(0, 3)" :key="line.text" class="is-alert">
            <st-icon name="TriangleAlert"></st-icon><span>{{ line.text }}<b v-if="line.more">{{ line.more }}</b></span>
          </p>
          <p v-if="lines.length > 3">还有 {{ lines.length - 3 }} 条，点开看</p>
        </template>
        <p v-else :class="'is-' + scan.kind"><st-icon :name="verdict[0]"></st-icon>{{ verdict[1] }}</p>
      </div>`,
  };

  const report = {
    name: "scan-report",
    // result 是现成的结果；没有就用 load 去取。
    props: { result: Object, load: Function, open: Boolean },
    data() { return { fetched: null, error: "", shown: this.open }; },
    computed: {
      scan() { return this.result || this.fetched; },
      verdict() { return VERDICT[this.scan.kind] || VERDICT.script; },
      // words 只有无收益区的卡才有。
      flagged() { return Boolean(this.scan && (this.scan.alerts.length || (this.scan.words && this.scan.words.length + this.scan.why.length))); },
      head() {
        if (this.error) return "没有查成";
        if (!this.scan) return "正在检查…";
        const n = this.scan.alerts.length + (this.scan.words?.length ? 1 : 0);
        return n ? n + " 条要留意" : this.scan.words && this.scan.why.length ? "没有直接上架" : this.verdict[1];
      },
    },
    mounted() { if (!this.result) this.read(); },
    methods: {
      async read() {
        this.error = "";
        try { this.fetched = await this.load(); }
        catch (error) { this.error = error instanceof TypeError ? "网络不通" : error.message; }
      },
    },
    template: `
      <details class="scan-report" :open="shown" @toggle="shown = $event.target.open">
        <summary :class="{ 'scan-busy': !scan && !error }">
          <st-icon :name="error ? 'CircleHelp' : !scan ? 'LoaderCircle' : flagged ? 'TriangleAlert' : verdict[0]" :class="{ 'is-alert': flagged }"></st-icon>
          <strong>脚本检查</strong><span>{{ head }}</span><st-icon name="ChevronDown"></st-icon>
        </summary>
        <p v-if="error" class="scan-tip">{{ error }}。<button type="button" @click="read">再查一次</button></p>
        <div v-else-if="scan" class="scan-body">
          <template v-if="scan.words && scan.why.length">
            <h4>为什么没有直接上架</h4>
            <dl class="scan-sites"><div v-for="item in scan.why" :key="item.where + item.reason"><dt>{{ item.reason }}</dt><dd>{{ item.where }}</dd></div></dl>
          </template>
          <template v-if="scan.words?.length">
            <h4>碰到了要留意的词</h4>
            <ul class="scan-words"><li v-for="hit in scan.words" :key="hit.group + hit.word"><b>{{ hit.word }}</b><span>{{ hit.group }} · {{ hit.where }}{{ hit.count > 1 ? ' · 出现 ' + hit.count + ' 次' : '' }}</span><q>{{ hit.around }}</q></li></ul>
          </template>
          <ul v-if="scan.alerts.length" class="scan-alerts">
            <li v-for="alert in scan.alerts" :key="alert.key">
              <strong><st-icon name="TriangleAlert"></st-icon>{{ alert.title }}</strong>
              <p v-if="alert.sites.length" class="scan-from">{{ alert.key === 'send' || alert.key === 'apikey' ? '同一段里的网站' : '来自' }}<b v-for="site in alert.sites" :key="site">{{ site }}</b></p>
              <p>{{ alert.advice }}</p>
              <details v-if="alert.places.length">
                <summary>看代码 · {{ alert.places.map(place => place.where).join('、') }}</summary>
                <div v-for="place in alert.places" :key="place.where"><small>{{ place.where }}</small><code>{{ place.code }}</code></div>
              </details>
            </li>
          </ul>
          <template v-if="scan.sites?.length">
            <h4>会连这些网站</h4>
            <dl class="scan-sites"><div v-for="site in scan.sites" :key="site.host"><dt>{{ site.host }}</dt><dd>{{ site.uses.join('、') }}</dd></div></dl>
          </template>
          <p v-if="scan.notes.length" class="scan-tip">另外{{ scan.notes.map(note => note.title).join('，') }}。这些很常见。</p>
          <slot><p class="scan-tip">检查只作提醒，藏得很深的可能查不出来。拿不准就问作者，或者找别的审核员一起看。</p></slot>
        </div>
      </details>`,
  };

  return { brief, report };
})();
