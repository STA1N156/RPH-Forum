// 投稿选区：记住上次选的；从无收益区点进来的先选好那个区；存坏了也不影响投稿。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = name => readFileSync(join(__dirname, '../public', name), 'utf8');
function load(blocked = false) {
    const box = () => { const kept = new Map(); const check = () => { if (blocked) throw new Error('存储被浏览器拦下'); };
        return { kept, getItem: k => (check(), kept.get(k) ?? null), setItem: (k, v) => (check(), kept.set(k, v)), removeItem: k => (check(), kept.delete(k)) }; };
    const ctx = vm.createContext({ localStorage: box(), sessionStorage: box() });
    return { ctx, zone: vm.runInContext(read('upload-zone.js') + '\nUploadZone', ctx) };
}

test('选区和选向：各账号分开记，提示只用一次，不认识的值当没选', () => {
    const { ctx, zone } = load();
    const last = user => JSON.parse(JSON.stringify(zone.last(user)));
    assert.deepEqual(last(1), { zone: '', audience: '' });
    zone.remember(1, { zone: 'revenue', audience: 'female', extra: 1 });
    assert.deepEqual(last(1), { zone: 'revenue', audience: 'female' });
    assert.deepEqual(last(2), { zone: '', audience: '' }, '别的账号不受影响');
    ctx.sessionStorage.setItem('upload-zone', 'free');
    assert.deepEqual(last(1), { zone: 'free', audience: 'female' }, '从无收益区进来的先选好这个区');
    assert.deepEqual(last(1), { zone: 'revenue', audience: 'female' }, '提示只用一次');
    ctx.localStorage.setItem('upload-place:1', '{"zone":"vip","audience":9}');
    assert.deepEqual(last(1), { zone: '', audience: '' });
    ctx.localStorage.setItem('upload-place:1', '{坏的');
    assert.deepEqual(last(1), { zone: '', audience: '' });
    const off = load(true).zone;
    assert.doesNotThrow(() => off.remember(1, { zone: 'free', audience: 'male' }));
    assert.deepEqual(JSON.parse(JSON.stringify(off.last(1))), { zone: '', audience: '' });
    assert.deepEqual([zone.zoneName('free'), zone.audienceName('general')], ['无收益区', '全性向']);
});

test('页面里真的用上了：先选区再选向，公开的作品不能换区，审核台写明来自哪个网站', async () => {
    const Vue = vm.runInNewContext(read('vue.global.js') + '\nVue');
    const { zone } = load();
    const scan = vm.runInNewContext(read('scan-view.js') + '\nScanView');
    const { data, template, ...picker } = zone.picker;
    const render = (component, props, extra = {}) => {
        const fn = Vue.compile(component.template, { decodeEntities: s => s, isCustomElement: tag => tag === 'st-icon' });
        const state = { ...Object.fromEntries(Object.keys(component.props).map(key => [key, undefined])), ...component.data?.call(props), ...props, ...extra, $: { uid: 1 }, $emit() {}, $slots: {} };
        for (const [key, get] of Object.entries(component.computed || {})) Object.defineProperty(state, key, { get });
        const out = []; const walk = node => { if (typeof node === 'string') out.push(node); else if (Array.isArray(node)) node.forEach(walk); else if (node?.children) walk(node.children); };
        walk(fn(state, [])); return out.join('|');
    };
    assert.ok(picker.props.locked);
    const open = render(zone.picker, { zone: '', audience: '' });
    assert.match(open, /投到哪个区.*收益区.*审得比较严.*无收益区.*基本都能过.*恶意代码、恶意脚本、R18G 和敏感题材.*写给谁看.*男性向.*女性向.*全性向/);
    assert.doesNotMatch(render(zone.picker, { zone: 'free', audience: 'male', locked: true, brief: true }), /投到哪个区/);
    const brief = render(scan.brief, { scan: { kind: 'script', alerts: [{ key: 'remote', title: '会从外面加载脚本', sites: ['assets.a.example'] }] } });
    assert.match(brief, /会从外面加载脚本.*assets\.a\.example/);
    assert.match(render(scan.brief, { scan: { kind: 'text', alerts: [] } }), /纯文字，没有脚本/);
    const why = [{ where: '开场白', reason: '有外部资源：pic.example' }];
    assert.match(render(scan.brief, { free: true, scan: { kind: 'page', alerts: [], words: [], why } }), /有外部资源：pic\.example.*开场白/);
    assert.match(render(scan.brief, { free: true, scan: { kind: 'text', alerts: [], words: ['R18G'], why: [] } }), /碰到了要留意的词.*R18G/);
    const { zone: fresh } = load();
    assert.match(render(fresh.verdict, { scan: { clean: true, why: [] } }), /没问题就马上上架/);
    assert.match(render(fresh.verdict, { scan: { clean: false, why } }), /先让审核员看一眼.*开场白.*pic\.example/);
    const page = read('studio.html');
    assert.match(page, /<scan-brief v-if="isReviewQueue" :scan="card\.scan" :free="card\.free_zone">/);
    assert.match(page, /<zone-picker v-if="editingAsAuthor" brief :locked="isPublishedCard\(editingCard\)/);
});
