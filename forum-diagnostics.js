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

module.exports = { startDiagnostics };
