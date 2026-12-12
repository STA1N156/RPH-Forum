const childProcess = require('node:child_process');
const { render, getOpeningScripts } = require('./public/card-opening-preview');
const { parseCardPreviewSource, parseStoredCardData, buildCardDetailPreviewJson } = require('./card-detail-preview');

const TIMEOUT_MS = 1500;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_OPENING_BYTES = 4 * 1024 * 1024;
const MAX_ACTIVE = 2;
const MAX_WAITING = 4;
const waiting = [];
const children = new Set();
let active = 0;
const counters = { started: 0, timeouts: 0, skipped: 0, busy: 0, unavailable: 0 };
const recent = [];

function previewDiagnostics() {
    return { ...counters, active, waiting: waiting.length, timeoutMs: TIMEOUT_MS, recent: recent.slice() };
}

class PreviewBusyError extends Error {
    constructor() {
        super('开场白预览繁忙，请稍后重试');
    }
}

// A JS timeout in the renderer cannot interrupt a synchronous RegExp match.
// Only pass the opening and its rules to a disposable process.
if (require.main === module && process.send) {
    process.once('message', payload => {
        const text = render(JSON.parse(payload));
        const result = Buffer.byteLength(text) <= MAX_OPENING_BYTES ? { text } : { error: 'output limit' };
        process.send(result, () => process.disconnect());
    });
} else {
    // A background backfill can still be rendering during a server restart.
    process.once('exit', () => {
        for (const child of children) child.kill('SIGKILL');
    });
}

function skipOpening(context, reason) {
    counters.skipped++;
    if (reason === 'timeout') counters.timeouts++;
    // Only record the authenticated submitter on a write. A reader who triggered
    // backfill is neither the author nor evidence of a bad upload.
    const event = {
        at: new Date().toISOString(), cardId: context.id, operation: context.operation,
        actorType: context.actorType, actorId: context.actorId, reason
    };
    recent.unshift(event);
    if (recent.length > 30) recent.pop();
    console.warn('[CardDetailPreview] skipped opening', JSON.stringify(event));
    context.onSkipped?.(event);
    return '';
}

function renderIsolated(payload, context) {
    const { id } = context;
    if (Buffer.byteLength(payload) > MAX_INPUT_BYTES) return skipOpening(context, 'input limit');
    counters.started++;
    return new Promise((resolve, reject) => {
        let child;
        try {
            child = childProcess.fork(__filename, [], {
                execArgv: ['--max-old-space-size=96'],
                env: { NODE_OPTIONS: process.env.NODE_OPTIONS },
                stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
                serialization: 'advanced'
            });
        } catch (err) {
            counters.unavailable++;
            console.warn('[CardDetailPreview] cannot start renderer', { id, code: err.code });
            return reject(new PreviewBusyError());
        }
        children.add(child);
        let opening;
        let failure;
        function stop(reason) {
            if (failure) return;
            failure = reason;
            if (child.pid && !child.killed) child.kill('SIGKILL');
        }
        const deadline = setTimeout(() => stop('timeout'), TIMEOUT_MS);
        child.once('message', result => {
            if (typeof result?.text === 'string') opening = result.text;
            else stop('output limit');
        });
        child.on('error', () => stop('process error'));
        // Keep the slot occupied until the OS has reclaimed the process.
        child.once('close', () => {
            clearTimeout(deadline);
            children.delete(child);
            if (!failure && opening !== undefined) return resolve(opening);
            // Temporary host failures must not permanently blank a good cached preview.
            if (!child.pid || failure === 'process error' || failure === 'send failed') {
                counters.unavailable++;
                console.warn('[CardDetailPreview] renderer unavailable', { id, reason: failure });
                return reject(new PreviewBusyError());
            }
            resolve(skipOpening(context, failure || 'renderer exited'));
        });
        child.once('spawn', () => {
            try {
                child.send(payload, err => { if (err) stop('send failed'); });
            } catch {
                stop('send failed');
            }
        });
    });
}

async function buildIsolatedCardDetailPreviewJson(data, fallback = {}, previousPreview = null) {
    const raw = parseStoredCardData(data);
    if (previousPreview && !parseCardPreviewSource(raw)) return null;
    const first_mes = (raw?.data || raw)?.first_mes;
    let opening = '';
    if (first_mes) {
        if (active < MAX_ACTIVE) active++;
        else if (waiting.length < MAX_WAITING) await new Promise(resolve => waiting.push(resolve));
        else {
            counters.busy++;
            throw new PreviewBusyError();
        }
        try {
            const payload = JSON.stringify({ first_mes, regex_scripts: getOpeningScripts(raw) });
            opening = await renderIsolated(payload, fallback);
        } finally {
            if (waiting.length) waiting.shift()();
            else active--;
        }
    }
    // An empty string is a completed preview. Never retry on the HTTP thread.
    return buildCardDetailPreviewJson(raw, fallback, previousPreview, opening);
}

module.exports = { buildIsolatedCardDetailPreviewJson, PreviewBusyError, previewDiagnostics };
