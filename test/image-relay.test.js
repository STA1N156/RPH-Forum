// 图片中转：名单里图床的图片地址，在卡片展示数据里换成带签名、最多两天就失效的中转地址；
// 中转带上站点来源去取图，只收图片。编辑时读的原文和下载的卡不改。
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const Database = require('better-sqlite3');
const { CARD_DETAIL_PREVIEW_VERSION } = require('../card-detail-preview');
const { isBlockedRelayAddress } = require('../image-relay-addresses');

const HOST = 'img.typhoon8191.uk';
const DAY = 86400000;
// 和服务器同样的算法，用来造过期或指向别处的地址。
function sign(expiry, host, pathname) {
    const key = crypto.createHmac('sha256', 'fixture-jwt-secret').update('image-relay-v1').digest();
    return crypto.createHmac('sha256', key).update(`${expiry}|${host}|${pathname}`).digest('base64url').slice(0, 22);
}

test('名单里图床的图经广场中转：带站点来源、地址限时、只收图片', async t => {
    const seen = [];
    const image = Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBPVP8 fixture-image', 'latin1');
    const upstream = http.createServer((req, res) => {
        seen.push({ url: req.url, referer: req.headers.referer || '' });
        if (req.url.startsWith('/zhanguoniang/')) {
            res.writeHead(200, { 'Content-Type': 'image/webp', 'Set-Cookie': 'track=1' });
            return res.end(image);
        }
        if (req.url === '/page.webp') {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            return res.end('<script>alert(1)</script>');
        }
        if (req.url === '/moved.png') {
            res.writeHead(302, { Location: 'http://127.0.0.1:1/' });
            return res.end();
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('missing');
    }).listen(0, '127.0.0.1');
    await once(upstream, 'listening');

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-relay-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: {
            DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: 'fixture-password',
            JWT_SECRET: 'fixture-jwt-secret', NODE_PATH: process.env.NODE_PATH || '',
            IMAGE_RELAY_TEST_UPSTREAM: 'http://127.0.0.1:' + upstream.address().port
        },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    let db, errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const exited = once(child, 'exit');
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        upstream.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline, 'Forum failed to start: ' + errors);
        await delay(50);
    }
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    // 已把广场加进白名单的这个图床，默认就在名单里。
    const hostsSetting = () => db.prepare("SELECT value FROM settings WHERE key = 'referer_image_hosts'").pluck().get();
    assert.equal(hostsSetting(), HOST);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('public_base_url', 'https://rphforum.sta1n.cn')").run();

    // 开场白像战国绘卷那样，把整页写在作者自己的 iframe 的 srcdoc 里（转义过）。
    const raw = `https://${HOST}/zhanguoniang/sengoku_opening.webp`;
    const firstMes = `<div style="display:none;">战国</div><iframe srcdoc="&lt;img src=&quot;${raw}&quot; alt=&quot;&quot;&gt;" sandbox="allow-scripts allow-same-origin"></iframe>`;
    const description = `<img src="https://${HOST}/zhanguoniang/map.webp?v=2"> <img src="https://i0.hdslb.com/bfs/a.png"> //${HOST}.evil.example/x.png`;
    db.prepare(`INSERT INTO character_cards (id, name, description, detail_preview, review_status, reviewed_at)
        VALUES ('sengoku', '战国绘卷', ?, ?, 'approved', ?)`).run(description,
        JSON.stringify({ version: CARD_DETAIL_PREVIEW_VERSION, name: '战国绘卷', description, first_mes: firstMes, uiTemplates: [] }),
        new Date().toISOString());

    const detail = await (await fetch(base + '/api/cards/sengoku')).json();
    const display = detail._display;
    assert.doesNotMatch(display.first_mes, /https:\/\/img\.typhoon8191\.uk/);
    const relayUrl = display.first_mes.match(/http:\/\/127\.0\.0\.1:\d+\/image-relay\/[^&"]+/)[0];
    assert.match(relayUrl, /\/image-relay\/\d+\.[A-Za-z0-9_-]{22}\/img\.typhoon8191\.uk\/zhanguoniang\/sengoku_opening\.webp$/);
    assert.match(display.first_mes, /&quot; alt=&quot;&quot;&gt;/);
    // 名单外的图床、只是名字开头一样的域名都不动；编辑时读的原文也不动。
    assert.match(display.description, /\/image-relay\/[^"]+\/zhanguoniang\/map\.webp\?v=2"/);
    assert.match(display.description, /"https:\/\/i0\.hdslb\.com\/bfs\/a\.png"/);
    assert.match(display.description, /\/\/img\.typhoon8191\.uk\.evil\.example\/x\.png$/);
    assert.equal(detail.description, description);

    const relayed = await fetch(relayUrl);
    assert.equal(relayed.status, 200);
    assert.equal(relayed.headers.get('content-type'), 'image/webp');
    assert.equal(relayed.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.equal(relayed.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(relayed.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(relayed.headers.get('set-cookie'), null);
    const maxAge = Number(relayed.headers.get('cache-control').match(/^public, max-age=(\d+)$/)[1]);
    assert.ok(maxAge >= 60 && maxAge <= 86400);
    assert.deepEqual(Buffer.from(await relayed.arrayBuffer()), image);
    assert.deepEqual(seen, [{ url: '/zhanguoniang/sengoku_opening.webp', referer: 'https://rphforum.sta1n.cn/' }]);
    // 半小时内再看同一张图，不再找图床。
    assert.equal((await fetch(relayUrl)).status, 200);
    assert.equal(seen.length, 1);
    // 原有的查询串留在地址上，但不带给图床。
    const mapUrl = display.description.match(/http:\/\/127\.0\.0\.1:\d+\/image-relay\/[^"]+/)[0];
    assert.equal((await fetch(mapUrl)).status, 200);
    assert.equal(seen.at(-1).url, '/zhanguoniang/map.webp');

    // 改过的签名、换了图、换了图床、过期，都不给。
    const signature = relayUrl.match(/\/image-relay\/\d+\.([A-Za-z0-9_-]{22})\//)[1];
    const forged = relayUrl.replace(signature, signature.slice(0, 21) + (signature[21] === 'A' ? 'B' : 'A'));
    assert.equal((await fetch(forged)).status, 403);
    assert.equal((await fetch(relayUrl.replace('sengoku_opening.webp', 'other.webp'))).status, 403);
    assert.equal((await fetch(relayUrl.replace(HOST, 'evil.example.com'))).status, 404);
    const today = Math.floor(Date.now() / DAY);
    const relayPath = (expiry, pathname) => `${base}/image-relay/${expiry}.${sign(expiry, HOST, pathname)}/${HOST}${pathname}`;
    assert.equal((await fetch(relayPath(today, '/zhanguoniang/sengoku_opening.webp'))).status, 410);
    assert.equal((await fetch(relayPath(today + 3, '/zhanguoniang/sengoku_opening.webp'))).status, 410);
    // 图床回的不是图片、要跳转或者没有这张图，都不转。
    const before = seen.length;
    assert.equal((await fetch(relayPath(today + 2, '/page.webp'))).status, 415);
    assert.equal((await fetch(relayPath(today + 2, '/moved.png'))).status, 502);
    assert.equal((await fetch(relayPath(today + 2, '/missing.png'))).status, 502);
    assert.equal(seen.length, before + 3);

    // 后台名单：只收域名，存成一行一个；清空后不再中转，展示数据恢复原地址。
    const adminLogin = await fetch(base + '/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'fixture-password' })
    });
    const cookie = adminLogin.headers.getSetCookie().map(c => c.split(';')[0]).find(c => c.startsWith('rph_admin_token='));
    const save = value => fetch(base + '/api/admin/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: base },
        body: JSON.stringify({ referer_image_hosts: value })
    });
    assert.equal((await save(`${HOST}\nhttps://img.example.com/`)).status, 400);
    assert.equal(hostsSetting(), HOST);
    assert.equal((await save(`IMG.typhoon8191.uk, img.example.com img.example.com`)).status, 200);
    assert.equal(hostsSetting(), `${HOST}\nimg.example.com`);
    assert.equal((await save('')).status, 200);
    assert.equal((await fetch(relayUrl)).status, 404);
    const plain = await (await fetch(base + '/api/cards/sengoku')).json();
    assert.equal(plain._display.first_mes, firstMes);
});

test('中转只拦内网、本机和保留地址，不误伤公网（包括 Cloudflare）', () => {
    for (const [address, family] of [['104.21.19.203', 4], ['172.67.190.45', 4], ['8.8.8.8', 4], ['2606:4700:3030::6815:13cb', 6]]) {
        assert.equal(isBlockedRelayAddress(address, family), false, address);
    }
    for (const [address, family] of [['127.0.0.1', 4], ['10.1.2.3', 4], ['172.16.5.5', 4], ['192.168.1.1', 4], ['169.254.169.254', 4],
        ['100.64.0.1', 4], ['198.18.0.1', 4], ['0.0.0.0', 4], ['::1', 6], ['fe80::1', 6], ['fd00::1', 6], ['::', 6],
        ['::ffff:127.0.0.1', 6], ['::ffff:10.0.0.1', 6]]) {
        assert.equal(isBlockedRelayAddress(address, family), true, address);
    }
});

