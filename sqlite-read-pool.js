const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { availableParallelism } = require('os');

if (!isMainThread && workerData?.sqliteReadWorker) {
    const Database = require('better-sqlite3');
    const database = new Database(workerData.dbPath, { readonly: true, fileMustExist: true });
    database.pragma('query_only = ON');
    database.pragma('busy_timeout = 30000');
    // A seed follows a browsing session, giving every page the same shuffle.
    const { createHash } = require('node:crypto');
    database.function('card_shuffle_key', { deterministic: true }, (id, seed) =>
        createHash('sha256').update(seed + ':' + id).digest().readUIntBE(0, 6));
    database.function('comment_is_hidden', { deterministic: true }, (content, blockWordsJson) => {
        const text = String(content ?? '').normalize('NFKC').toLowerCase();
        if (!text) return 0;
        let blockWords = [];
        try { blockWords = JSON.parse(blockWordsJson || '[]'); } catch {}
        const trimmed = text.trim();
        const compact = trimmed.replace(/\s+/g, '');
        return /^\d+$/.test(compact)
            || /^[a-z]+$/.test(trimmed)
            || /^已[\p{L}\p{N}]{0,8}下载(?:成功|完成|了)?[!！。.]*$/u.test(compact)
            || blockWords.some(word => text.includes(String(word).normalize('NFKC').toLowerCase()))
            ? 1 : 0;
    });
    database.function('card_guess_genre', {deterministic:true}, require('./discovery-classifier').guessGenre);
    // 检查一张卡有几兆文字，放在这里算，不占着处理请求的主线程。
    // tags 只有投无收益区时才传，这时顺带查敏感词。
    const CardScan = require('./public/card-scan'), CardWords = require('./card-words');
    const parse = text => { try { return JSON.parse(text || '{}'); } catch { return {}; } };
    database.function('scan_card', { deterministic: true }, (data, extra, tags) => {
        const card = parse(data), more = parse(extra), result = CardScan.scan(card, more);
        if (tags != null) result.words = CardWords.check(CardScan.texts(card, more), { r18: /(?:^| )r18(?: |$)/i.test(tags) });
        return JSON.stringify(result);
    });
    const rank = database.transaction(require('./recommendations').createRanker(database));
    const statements = new Map();

    parentPort.on('message', ({ id, method, sql, params }) => {
        try {
            if (method === 'recommend') {
                parentPort.postMessage({id,result:rank(params)});
                return;
            }
            if (!statements.has(sql)) statements.set(sql, database.prepare(sql));
            const statement = statements.get(sql);
            const result = method === 'get' ? statement.get(...params) : statement.all(...params);
            parentPort.postMessage({ id, result });
        } catch (error) {
            parentPort.postMessage({ id, error: { message: error.message, code: error.code } });
        }
    });
} else {
    class SqliteReadPool {
        constructor(dbPath) {
            const configured = Number.parseInt(process.env.SQLITE_READ_WORKERS || '', 10);
            this.size = Number.isFinite(configured)
                ? Math.min(Math.max(configured, 1), 32)
                : Math.min(Math.max(availableParallelism() - 1, 2), 8);
            this.dbPath = dbPath;
            this.nextId = 1;
            this.tasks = new Map();
            this.closing = null;
            this.workers = Array.from({ length: this.size }, () => this.createWorker());
            this.fastSize = this.size > 1 ? Math.min(2, this.size - 1) : 1;
            this.fastWorkers = this.workers.slice(0, this.fastSize);
            this.bulkWorkers = this.workers.slice(this.fastSize);
            if (this.bulkWorkers.length === 0) this.bulkWorkers = this.fastWorkers;
        }

        createWorker() {
            const state = { pending: 0, worker: null, retryAt: 0 };
            this.startWorker(state);
            return state;
        }

        startWorker(state) {
            const worker = new Worker(__filename, {
                workerData: { sqliteReadWorker: true, dbPath: this.dbPath }
            });
            state.worker = worker;
            worker.on('message', message => {
                const task = this.tasks.get(message.id);
                if (state.worker !== worker || task?.state !== state) return;
                this.tasks.delete(message.id);
                task.state.pending -= 1;
                if (message.error) {
                    const error = new Error(message.error.message);
                    error.code = message.error.code;
                    task.reject(error);
                } else {
                    task.resolve(message.result);
                }
            });
            const retire = error => {
                // An error is usually followed by exit. A replacement may already own this slot.
                if (state.worker !== worker) return;
                state.worker = null;
                if (!this.closing) console.warn('[SQLite] read worker stopped', { pending: state.pending, code: error.code || 'EXIT' });
                for (const [id, task] of this.tasks) {
                    if (task.state !== state) continue;
                    this.tasks.delete(id);
                    task.reject(error);
                }
                state.pending = 0;
            };
            worker.on('error', retire);
            worker.once('exit', code => retire(new Error(`SQLite read worker exited (code ${code})`)));
        }

        run(method, sql, params = [], fast = false) {
            if (this.closing) return Promise.reject(new Error('SQLite read pool closed'));
            const now = Date.now();
            const workers = (fast ? this.fastWorkers : this.bulkWorkers)
                .filter(state => state.worker || now >= state.retryAt);
            if (!workers.length) return Promise.reject(new Error('SQLite read workers unavailable'));
            const state = method === 'recommend'
                ? workers[(params.seed >>> 0) % workers.length]
                : workers.reduce((best, item) => item.pending < best.pending ? item : best);
            const id = this.nextId++;
            return new Promise((resolve, reject) => {
                if (!state.worker) {
                    // Only a new read can restart a slot. Bound retries if the database stays unavailable.
                    state.retryAt = now + 5000;
                    this.startWorker(state);
                }
                // An uncloneable argument can throw synchronously. Only track dispatched reads.
                state.worker.postMessage({ id, method, sql, params });
                state.pending += 1;
                this.tasks.set(id, { resolve, reject, state });
            });
        }

        all(sql, params) {
            return this.run('all', sql, params);
        }

        get(sql, params) {
            return this.run('get', sql, params);
        }

        fastAll(sql, params) {
            return this.run('all', sql, params, true);
        }

        fastGet(sql, params) {
            return this.run('get', sql, params, true);
        }

        close() {
            if (!this.closing) {
                this.closing = Promise.all(this.workers.map(state => state.worker?.terminate()));
            }
            return this.closing;
        }
    }

    module.exports = { SqliteReadPool };
}
