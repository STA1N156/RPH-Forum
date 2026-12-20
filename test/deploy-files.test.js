// 线上镜像只拷贝 Dockerfile 里列出的根目录文件（public/ 整个拷）。服务器顺着 require 用到的本地模块
// 必须都在里面，漏一个线上一启动就会崩。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('服务器用到的本地模块都会拷进线上镜像', () => {
    const root = path.join(__dirname, '..');
    const copied = new Set(fs.readFileSync(path.join(root, 'Dockerfile'), 'utf8').split('\n')
        .filter(line => /^COPY\s/.test(line))
        .flatMap(line => line.trim().split(/\s+/).slice(1, -1)));
    const missing = [];
    const seen = new Set();
    const visit = file => {
        if (seen.has(file)) return;
        seen.add(file);
        if (file.startsWith('public/') ? !copied.has('public/') : !copied.has(file)) missing.push(file);
        const source = fs.readFileSync(path.join(root, file), 'utf8');
        for (const [, name] of source.matchAll(/require\(['"]\.\/([^'"]+)['"]\)/g)) {
            const resolved = path.relative(root, require.resolve(path.join(root, path.dirname(file), name)));
            visit(resolved);
        }
    };
    visit('server.js');
    assert.deepEqual(missing, []);
    assert.ok(seen.has('image-relay-addresses.js'));
});
