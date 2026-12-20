// 作者写的开场白、模板、带前端的简介只在沙箱框里跑。广场和工作台的框必须是同一套权限，
// 而且永远没有站点身份（allow-same-origin）、不能把整页跳走、弹窗不能逃出沙箱、不能读剪贴板。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', 'public', file), 'utf8');
const words = text => text.trim().split(/\s+/).sort();
const features = text => text.split(';').map(item => item.trim()).filter(Boolean).sort();

test('工作台和广场的作品框权限一致，且没有危险权限', () => {
    const plaza = read('square-frame.js');
    const studio = read('studio-core.js');
    const plazaSandbox = plaza.match(/sandbox="([^"]+)"/)[1];
    const plazaAllow = plaza.match(/credentialless allow="([^"]+)"/)[1];
    const studioSandbox = studio.match(/const htmlIframeSandbox = '([^']+)'/)[1];
    const studioAllow = studio.match(/const htmlIframeAllow = '([^']+)'/)[1];
    assert.deepEqual(words(studioSandbox), words(plazaSandbox));
    assert.deepEqual(features(studioAllow), features(plazaAllow));
    for (const flag of ['allow-same-origin', 'allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-popups-to-escape-sandbox']) {
        assert.ok(!words(plazaSandbox).includes(flag), flag);
    }
    for (const feature of ['clipboard-read', 'clipboard-write', 'camera', 'microphone', 'geolocation']) {
        assert.ok(!features(plazaAllow).includes(feature), feature);
    }
    assert.match(studio, /setAttribute\('credentialless', ''\)/);
    assert.match(studio, /setAttribute\('referrerpolicy', 'no-referrer'\)/);
});
