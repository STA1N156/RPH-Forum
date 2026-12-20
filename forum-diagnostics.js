const fs = require('node:fs');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const INTERVAL_MS = 250;
const now = () => Math.floor(performance.now());

function warn(message) {
    // A worker's ordinary stderr is forwarded via the potentially blocked main thread.
    try { fs.writeSync(2, `[ForumWatchdog] ${message}\n`); } catch {}
}

if (!isMainThread && workerData?.forumHeartbeat) {
    const heartbeat = workerData.forumHeartbeat;
    let phase = 'startup';
    let nextWarning = 0;
    parentPort.on('message', name => { phase = name; });
    setInterval(() => {
        const lastTick = Number(Atomics.load(heartbeat, 0));
        const time = now();
        const lagMs = time - lastTick - INTERVAL_MS;
        if (lagMs < 5000) {
            nextWarning = 0;
        } else if (time >= nextWarning) {
            warn(`phase=${phase} lagMs=${lagMs}`);
            nextWarning = time + 30000;
        }
    }, INTERVAL_MS);
}

function startDiagnostics() {
    let current = 'startup';
    let since = now();
    const durations = Object.create(null);
    let lastTick = since;
    let lag = 0;
    let peak = 0;
    let worker, heartbeat;
    try {
        heartbeat = new BigInt64Array(new SharedArrayBuffer(8));
        Atomics.store(heartbeat, 0, BigInt(lastTick));
        worker = new Worker(__filename, { workerData: { forumHeartbeat: heartbeat }, env: {}, execArgv: [] });
        worker.on('error', () => warn('unavailable'));
        worker.unref();
    } catch {
        warn('unavailable');
    }
    setInterval(() => {
        const time = now();
        lag = Math.max(0, time - lastTick - INTERVAL_MS);
        peak = Math.max(peak, lag);
        lastTick = time;
        if (heartbeat) Atomics.store(heartbeat, 0, BigInt(time));
    }, INTERVAL_MS).unref();

    function phase(name) {
        const time = now();
        durations[current] = time - since;
        since = time;
        current = name;
        worker?.postMessage(current);
    }

    function snapshot() {
        const time = now();
        const eventLoopLagMs = Math.max(lag, time - lastTick - INTERVAL_MS);
        return {
            phase: current, phaseElapsedMs: time - since, phaseDurationsMs: { ...durations },
            uptimeMs: Math.floor(process.uptime() * 1000), rssBytes: process.memoryUsage.rss(),
            eventLoopLagMs, eventLoopMaxLagMs: Math.max(peak, eventLoopLagMs)
        };
    }
    return { phase, snapshot };
}

// 只记录路由模板和卡号。原始 URL、请求体和异常消息可能带有私有信息。
function reportRequestFailure(req, reason, error) {
    const route = typeof req.route?.path === 'string' ? req.route.path : 'unknown';
    const id = route.startsWith('/api/cards/') ? req.params?.id || req.params?.cardId : null;
    const card = typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id) ? ' cardId=' + id : '';
    const code = error?.cause?.code || error?.code || error?.name;
    const kind = typeof code === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(code) ? ' type=' + code : '';
    console.warn('[RequestFailure] ' + req.method + ' ' + route + card + ' reason=' + reason + kind);
}

// Express 4 不会接收异步处理器返回的拒绝。只结束当前请求，已开始传输时不能再写 JSON。
function guardAsync(handler) {
    return async function guarded(req, res, next) {
        try {
            return await handler(req, res, next);
        } catch (error) {
            reportRequestFailure(req, 'async-handler', error);
            if (res.writableEnded || res.destroyed) return;
            if (res.headersSent) return res.destroy();
            return res.status(500).set('Cache-Control', 'private, no-store').json({ error: '请求处理失败，请稍后重试' });
        }
    };
}

module.exports = { startDiagnostics, guardAsync, reportRequestFailure };
