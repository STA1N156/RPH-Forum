// 投稿第一步：先选投到哪个区，再选写给谁看。编辑还没公开的作品时也用它换区。
const UploadZone = (() => {
  const ZONES = [
    ["revenue", "收益区", "Wallet", "审得比较严，看安全也看质量",
      ["过审就能上推荐和榜单，热度能换收益", "界面、脚本、UI 模板都能带", "质量要求在下一步，投之前先对照一遍"]],
    ["free", "无收益区", "Gift", "想发就发，基本都能过！",
      ["没有恶意代码、恶意脚本、R18G 和敏感题材就行", "没带脚本和外部资源的，查完马上上架", "没有收益，只在无收益区里展示"]],
  ];
  const AUDIENCES = [
    ["male", "男性向", "主要写给男生"],
    ["female", "女性向", "主要写给女生"],
    ["general", "全性向", "谁来都能玩"],
  ];
  const nameOf = (list, key) => list.find((item) => item[0] === key)?.[1] || "";
  const zoneName = (key) => nameOf(ZONES, key);
  const audienceName = (key) => nameOf(AUDIENCES, key);

  // 上次选的记在这台设备上，下次投稿先帮着选好。从广场的无收益区点进来的，直接选好那个区。
  const KEY = "upload-place:", HINT = "upload-zone";
  function last(user) {
    let saved = {}, hint = "";
    try {
      saved = JSON.parse(localStorage.getItem(KEY + user)) || {};
      hint = sessionStorage.getItem(HINT);
      sessionStorage.removeItem(HINT);
    } catch {}
    const zone = hint || saved.zone;
    return { zone: zoneName(zone) && zone, audience: audienceName(saved.audience) && saved.audience };
  }
  function remember(user, { zone, audience }) {
    try { localStorage.setItem(KEY + user, JSON.stringify({ zone, audience })); } catch {}
  }

  const picker = {
    name: "zone-picker",
    // brief：编辑窗口里地方小，只留名字和一句话。locked：已经公开的作品不能换区，只能改给谁看。
    props: { zone: String, audience: String, brief: Boolean, locked: Boolean },
    emits: ["update:zone", "update:audience"],
    data: () => ({ zones: ZONES, audiences: AUDIENCES }),
    template: `
      <div class="zone-picker" :class="{ 'is-brief': brief }">
        <fieldset v-if="!locked" class="zone-pick">
          <legend>想投到哪个区？</legend>
          <label v-for="[key, name, icon, lead, points] in zones" :key="key" :class="{ 'is-on': zone === key }">
            <input type="radio" :name="'zone-' + $.uid" :value="key" :checked="zone === key" @change="$emit('update:zone', key)">
            <b><st-icon :name="icon"></st-icon>{{ name }}<st-icon name="Check"></st-icon></b>
            <span>{{ lead }}</span>
            <ul v-if="!brief"><li v-for="point in points" :key="point">{{ point }}</li></ul>
          </label>
        </fieldset>
        <fieldset class="zone-audience" :disabled="!zone">
          <legend>写给谁看？<small>玩家会按这个找作品</small></legend>
          <label v-for="[key, name, note] in audiences" :key="key" :class="{ 'is-on': audience === key }">
            <input type="radio" :name="'audience-' + $.uid" :value="key" :checked="audience === key" @change="$emit('update:audience', key)">
            <b>{{ name }}</b><span v-if="!brief">{{ note }}</span>
          </label>
        </fieldset>
      </div>`,
  };

  const rules = {
    name: "free-zone-rules",
    template: `
      <section class="author-upload-rules free-zone-rules">
        <p>欢迎来无收益区！想分享就分享，不挑文笔，也不限字数。守住下面几条，基本都能过。</p>
        <h3>这几条不能碰</h3>
        <ol>
          <li><strong>不放恶意代码和恶意脚本。</strong>普通的界面、正则、UI 模板和脚本都欢迎。</li>
          <li><strong>不写 R18G，不碰敏感题材。</strong>真实人物、政党、意识形态都别写，发现会直接封号。</li>
          <li><strong>有 R18 内容要标 #R18。</strong>标签要和内容对得上。</li>
          <li><strong>自己写的，或者拿到了授权。</strong>用了别人的技术或世界书骨架，写明参考了谁的哪部作品。</li>
        </ol>
        <h3>怎么上架</h3>
        <ul>
          <li><strong>查完马上上架：</strong>没带脚本和外部资源，也没碰到敏感词的。</li>
          <li><strong>先进快审：</strong>带了这些的，审核员看过没问题就放行。</li>
          <li>没有收益，不进首页、探索和榜单。玩家下载不用花次数。</li>
          <li>每周 3 个名额，和收益区一起算。</li>
        </ul>
      </section>`,
  };

  // 选好文件后先在本机查一遍，让作者知道会马上上架还是先进快审。敏感词只在服务器上查。
  const verdict = {
    name: "free-zone-verdict",
    props: { scan: Object },
    template: `
      <section class="free-zone-verdict" :class="{ 'is-waiting': scan && !scan.clean }" role="status">
        <p v-if="!scan" class="scan-busy"><st-icon name="LoaderCircle"></st-icon>正在看有没有脚本…</p>
        <p v-else-if="scan.clean"><st-icon name="CircleCheck"></st-icon>没带脚本，也没连外面的网站！交上来再查一遍敏感词，没问题就马上上架。</p>
        <template v-else>
          <p><st-icon name="ShieldCheck"></st-icon>查到了这些，会先让审核员看一眼，没问题就放行：</p>
          <ul><li v-for="item in scan.why.slice(0, 5)" :key="item.where + item.reason"><b>{{ item.where }}</b>{{ item.reason }}</li></ul>
          <small>{{ scan.why.length > 5 ? '还有 ' + (scan.why.length - 5) + ' 处。' : '' }}想马上上架的话，去掉它们再传就行。</small>
        </template>
      </section>`,
  };

  return { picker, rules, verdict, zoneName, audienceName, last, remember };
})();
