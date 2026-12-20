// 外链封面只连公网地址：12/20 有人把待审卡的封面改成 0.0.0.0 的各个端口，借服务器扫自己的端口。
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const Database = require('better-sqlite3');
const { fetchPublicResource } = require('../remote-fetch');
const { isBlockedRelayAddress } = require('../image-relay-addresses');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const blocked = async (url, options) => {
    const error = await fetchPublicResource(url, options).then(() => null, e => e);
    assert.ok(error, url + ' should be refused');
    assert.equal(error.blocked, true, url + ': ' + error.message);
};

test('内网、本机和保留地址在连接之前就被拦下', async () => {
    for (const url of ['http://0.0.0.0:3000/', 'http://0.0.0.0:5000/x.png', 'http://127.0.0.1/x.png', 'http://[::1]/x.png',
        'http://169.254.169.254/latest/meta-data/', 'http://100.64.1.2/', 'http://[::ffff:127.0.0.1]/', 'http://10.1.2.3:8080/',
        'http://192.168.1.1/', 'https://172.16.0.9/']) {
        await blocked(url);
    }
    // 域名解析到内网，或者解析结果里混着内网地址，都不取。
    await blocked('http://evil.example/a.png', { resolve: async () => [{ address: '10.0.0.5', family: 4 }] });
    await blocked('http://evil.example/a.png', { resolve: async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }] });
});

test('跳转每一步都重新检查，连接只用检查过的地址', async t => {
    const seen = [];
    const server = http.createServer((req, res) => {
        seen.push({ url: req.url, host: req.headers.host });
        if (req.url === '/img') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png); }
        if (req.url === '/hop1') { res.writeHead(302, { Location: '/hop2' }); return res.end(); }
        if (req.url === '/hop2') { res.writeHead(301, { Location: '/img' }); return res.end(); }
        if (req.url === '/to-internal') { res.writeHead(302, { Location: 'http://10.0.0.7/secret' }); return res.end(); }
        if (req.url === '/loop') { res.writeHead(302, { Location: '/loop' }); return res.end(); }
        if (req.url === '/big') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.alloc(4096)); }
        if (req.url === '/broken') { res.writeHead(503); return res.end(); }
        if (req.url === '/slow') return;
        res.writeHead(404); res.end();
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections?.(); server.close(); });
    const port = server.address().port;
    // 测试里把本机当成「公网」，其余规则不变；img.test 解析到本机。
    const options = {
        isBlocked: (address, family) => address !== '127.0.0.1' && isBlockedRelayAddress(address, family),
        resolve: async host => host === 'img.test' ? [{ address: '127.0.0.1', family: 4 }] : [{ address: '10.9.9.9', family: 4 }],
        timeoutMs: 600,
        maxBytes: 1024
    };
    const base = `http://img.test:${port}`;

    const direct = await fetchPublicResource(base + '/img', options);
    assert.deepEqual(direct.buffer, png);
    assert.equal(seen.at(-1).host, `img.test:${port}`);

    const followed = await fetchPublicResource(base + '/hop1', options);
    assert.deepEqual(followed.buffer, png);
    assert.deepEqual(seen.slice(-3).map(s => s.url), ['/hop1', '/hop2', '/img']);

    await blocked(base + '/to-internal', options);
    const loop = await fetchPublicResource(base + '/loop', options).then(() => null, e => e);
    assert.match(loop.message, /跳转次数太多/);
    const big = await fetchPublicResource(base + '/big', options).then(() => null, e => e);
    assert.match(big.message, /体积过大/);
    const broken = await fetchPublicResource(base + '/broken', options).then(() => null, e => e);
    assert.equal(broken.status, 503);
    assert.equal(broken.retryable, true);
    const slow = await fetchPublicResource(base + '/slow', options).then(() => null, e => e);
    assert.equal(slow.retryable, true);
});

test('作品封面写成 0.0.0.0 的端口，服务器不去连，也不会崩', async t => {
    const hits = [];
    const internal = http.createServer((req, res) => {
        hits.push(req.url);
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(png);
    }).listen(0, '127.0.0.1');
    await once(internal, 'listening');

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'forum-cover-'));
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address();
    await new Promise(resolve => probe.close(resolve));
    const base = 'http://127.0.0.1:' + port;
    const child = spawn(process.execPath, [require.resolve('../server')], {
        env: { DATA_DIR: dir, HOST: '127.0.0.1', PORT: String(port), ADMIN_PASSWORD: 'fixture-password', JWT_SECRET: 'fixture-jwt-secret', NODE_PATH: process.env.NODE_PATH || '' },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    let db;
    const exited = once(child, 'exit');
    t.after(async () => {
        child.kill();
        await exited;
        db?.close();
        internal.close();
        await fs.rm(dir, { recursive: true, force: true });
    });
    const deadline = Date.now() + 10000;
    while (!await fetch(base + '/health').then(res => res.ok, () => false)) {
        assert.ok(child.exitCode === null && Date.now() < deadline, 'Forum failed to start: ' + output);
        await delay(50);
    }
    db = new Database(path.join(dir, 'forum.db'), { fileMustExist: true });
    db.prepare(`INSERT INTO character_cards (id, name, avatar_url, review_status, reviewed_at) VALUES ('probe', '探测卡', ?, 'approved', ?)`)
        .run(`http://0.0.0.0:${internal.address().port}/cover.png`, new Date().toISOString());

    await fetch(base + '/api/cards/probe/thumbnail').then(res => res.arrayBuffer());
    await fetch(base + '/api/cards/probe/preview-image').then(res => res.arrayBuffer());
    assert.deepEqual(hits, []);
    assert.equal((await fetch(base + '/health')).status, 200);
    assert.match(output, /\[RemoteCover\] blocked 0\.0\.0\.0:\d+/);
});
