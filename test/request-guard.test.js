const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const express = require('express');
const { guardAsync } = require('../forum-diagnostics');

test('异步拒绝只终止本次请求，日志标记卡号且不输出 URL、请求体或异常内容', async t => {
    const messages = [];
    t.mock.method(console, 'warn', msg => messages.push(msg));
    const app = express();
    app.use(express.json());
    app.post('/api/cards/:id/check', guardAsync(async () => {
        await Promise.resolve();
        throw Object.assign(new Error('private message'), { code: 'TEST_FAILED' });
    }));
    app.get('/health', guardAsync(async (req, res) => res.json({ ok: true })));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = 'http://127.0.0.1:' + server.address().port;
    const response = await fetch(base + '/api/cards/coast/check?extra=private', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"description":"private"}'
    });
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.doesNotMatch(await response.text(), /private|TEST_FAILED/);
    assert.deepEqual(messages, ['[RequestFailure] POST /api/cards/:id/check cardId=coast reason=async-handler type=TEST_FAILED']);
    assert.deepEqual(await (await fetch(base + '/health')).json(), { ok: true });
});

test('传输开始后失败只关闭未完成的响应，已经结束的请求不再发送', async t => {
    t.mock.method(console, 'warn', () => {});
    const guard = guardAsync(async () => { throw new Error('stopped'); });
    const req = { method: 'GET', route: { path: '/api/cards/:cardId/comments' }, params: { cardId: 'coast' } };
    let closed = 0;
    const res = { headersSent: true, destroy() { closed++; } };
    await guard(req, res);
    assert.equal(closed, 1);
    await guard(req, { ...res, writableEnded: true });
    await guard(req, { ...res, destroyed: true });
    assert.equal(closed, 1);
});

test('Express 4 的异步路由必须接住 Promise，包含投稿和下载的命名处理器', () => {
    const source = readFileSync(require.resolve('../server'), 'utf8');
    assert.doesNotMatch(source, /^app\.(?:get|post|put|delete|patch|use)\(.*?,\s*async\b/m);
    assert.match(source, /readCardSubmission, guardAsync\(createCharacterCard\)/);
    assert.equal(source.match(/guardAsync\(sendCardDownloadFile\)/g)?.length, 2);
    assert.match(source, /const parseCardForm = guardAsync\(/);
});
