const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SqliteReadPool } = require('../sqlite-read-pool');

function fixture(t, { size = 1, missing = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-read-pool-'));
    const file = path.join(dir, 'empty.db');
    if (!missing) fs.writeFileSync(file, '');
    const previous = process.env.SQLITE_READ_WORKERS;
    let pool;
    t.after(async () => {
        await pool?.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    try {
        process.env.SQLITE_READ_WORKERS = String(size);
        pool = new SqliteReadPool(file);
    } finally {
        if (previous === undefined) delete process.env.SQLITE_READ_WORKERS;
        else process.env.SQLITE_READ_WORKERS = previous;
    }
    return { pool, file };
}

test('an unexpected exit settles every assigned read and the next read replaces only that worker', { timeout: 5000 }, async t => {
    const { pool } = fixture(t, { size: 2 });
    const [fast] = pool.fastWorkers;
    const [bulk] = pool.bulkWorkers;
    const originalFast = fast.worker;
    const originalBulk = bulk.worker;
    const exit = originalBulk.terminate();
    // Submit before the exit event reaches the parent thread.
    const interrupted = Promise.allSettled([pool.get('SELECT 1'), pool.all('SELECT 2')]);
    const healthy = pool.fastGet('SELECT 3 AS n');
    await exit;
    const results = await interrupted;
    assert.deepEqual(results.map(row => row.status), ['rejected', 'rejected']);
    assert.equal(bulk.pending, 0);
    assert.equal(bulk.worker, null);
    assert.deepEqual(await healthy, { n: 3 });
    assert.deepEqual(await pool.get('SELECT 4 AS n'), { n: 4 });
    assert.notEqual(bulk.worker, originalBulk);
    assert.equal(fast.worker, originalFast);
    assert.equal(pool.tasks.size, 0);
});

test('worker startup error rejects queued tasks and late exit cannot retire a replacement', { timeout: 5000 }, async t => {
    const { pool, file } = fixture(t, { missing: true });
    const first = pool.workers[0].worker;
    const results = await Promise.allSettled([pool.get('SELECT 1'), pool.fastAll('SELECT 2')]);
    assert.deepEqual(results.map(row => row.status), ['rejected', 'rejected']);
    assert.equal(pool.tasks.size, 0);
    fs.writeFileSync(file, '');
    assert.deepEqual(await pool.fastAll('SELECT 3 AS n'), [{ n: 3 }]);
    assert.notEqual(pool.workers[0].worker, first);
    assert.deepEqual(await pool.get('SELECT 4 AS n'), { n: 4 });
});

test('repeated startup failure backs off without a restart loop; reads recover after cooldown', { timeout: 5000 }, async t => {
    const { pool, file } = fixture(t, { missing: true });
    const [slot] = pool.workers;
    await assert.rejects(pool.get('SELECT 1'));
    await assert.rejects(pool.get('SELECT 2'));
    assert.equal(slot.worker, null);
    for (let i = 0; i < 4; i++) await assert.rejects(pool.fastGet('SELECT 3'), /unavailable/);
    assert.equal(pool.tasks.size, 0);
    assert.equal(slot.worker, null);
    fs.writeFileSync(file, '');
    slot.retryAt = 0;
    assert.deepEqual(await pool.all('SELECT 5 AS n'), [{ n: 5 }]);
});

test('ordinary SQL errors and synchronous postMessage failures leave the worker healthy', { timeout: 5000 }, async t => {
    const { pool } = fixture(t);
    const [slot] = pool.workers;
    const original = slot.worker;
    await assert.rejects(pool.get('SELECT * FROM missing_table'), /no such table/);
    await assert.rejects(pool.get('SELECT ?', [() => {}]), { name: 'DataCloneError' });
    assert.equal(slot.pending, 0);
    assert.equal(pool.tasks.size, 0);
    assert.deepEqual(await pool.fastGet('SELECT 6 AS n'), { n: 6 });
    assert.equal(slot.worker, original);
});

test('close settles in-flight reads, can be repeated and never restarts workers', { timeout: 5000 }, async t => {
    const { pool } = fixture(t);
    const pending = Promise.allSettled([pool.get('SELECT 1'), pool.fastGet('SELECT 2')]);
    const closing = pool.close();
    await assert.rejects(pool.get('SELECT 3'), /closed/);
    await closing;
    assert.equal((await pending).length, 2);
    await pool.close();
    await assert.rejects(pool.fastGet('SELECT 4'), /closed/);
    assert.equal(pool.tasks.size, 0);
    assert.equal(pool.workers[0].worker, null);
});
