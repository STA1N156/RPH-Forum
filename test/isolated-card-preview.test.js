const { test } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { buildCardDetailPreviewJson } = require('../card-detail-preview');
const { buildIsolatedCardDetailPreviewJson: preview, PreviewBusyError } = require('../isolated-card-preview');

const card = {
    data: { first_mes: '<think>hidden</think>{{user}} finds token', personality: 'kind' },
    extensions: { regex_scripts: { legacy: { findRegex: 'token', replaceString: 'treasure' } } }
};

test('isolated render preserves legacy rules, macro order and display fields', async () => {
    const listing = { name: 'Example', description: 'Summary' };
    const actual = await preview(JSON.stringify(card), listing);
    assert.equal(actual, buildCardDetailPreviewJson(card, listing));
    assert.equal(JSON.parse(actual).first_mes, '玩家 finds treasure');
});

test('existing projections and cleared openings need no worker, even when the host is busy', async t => {
    const previous = { version: 1, first_mes: 'surviving opening' };
    const fork = t.mock.method(childProcess, 'fork', () => { throw new Error('unexpected fork'); });
    assert.equal(await preview({ ...previous, detail_ready: true }, {}, previous), null);
    assert.equal(JSON.parse(await preview({ first_mes: '' }, {}, previous)).first_mes, '');
    assert.equal(fork.mock.callCount(), 0);
});

test('fork and IPC failures release slots without returning a cacheable empty opening', async t => {
    const fork = t.mock.method(childProcess, 'fork', () => { throw new Error('unavailable'); });
    await assert.rejects(preview(card), PreviewBusyError);
    fork.mock.mockImplementation(() => {
        const child = new EventEmitter();
        child.pid = 1;
        child.kill = () => queueMicrotask(() => child.emit('close'));
        child.send = (_, done) => done(new Error('cannot send'));
        queueMicrotask(() => child.emit('spawn'));
        return child;
    });
    await assert.rejects(preview(card), PreviewBusyError);
    fork.mock.restore();
    assert.equal(await preview(card), buildCardDetailPreviewJson(card));
});

test('a burst uses at most two child processes, refuses overflow, and recovers', async t => {
    const fork = childProcess.fork;
    let running = 0, peak = 0;
    t.mock.method(childProcess, 'fork', (...args) => {
        const child = fork(...args);
        peak = Math.max(peak, ++running);
        child.once('close', () => running--);
        return child;
    });
    const jobs = Array.from({ length: 6 }, () => preview(card));
    await assert.rejects(preview(card), PreviewBusyError);
    const results = await Promise.all(jobs);
    assert.ok(results.every(value => JSON.parse(value).first_mes === '玩家 finds treasure'));
    assert.equal(peak, 2);
    assert.equal(running, 0);
    assert.equal(await preview(card), results[0]);
});

test('oversized output omits only the opening and does not retry in the parent', async () => {
    const data = { first_mes: 'x'.repeat(4 * 1024 * 1024 + 1), personality: 'retained' };
    const result = JSON.parse(await preview(data));
    assert.equal(result.first_mes, '');
    assert.equal(result.detail_ready, true);
    assert.equal(result.personality, data.personality);
});
