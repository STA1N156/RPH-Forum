const express = require('express');
const path = require('path');
const { performance } = require('perf_hooks');
const fs = require('fs');
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const https = require('https');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const zlib = require('zlib');
let sharp = null;
try {
    sharp = require('sharp');
} catch (err) {
    console.warn('[Server] sharp unavailable, image compression disabled:', err.message);
}
const { startDiagnostics, guardAsync, reportRequestFailure } = require('./forum-diagnostics');
const diagnostics = startDiagnostics();
diagnostics.phase('open-database');
const { db, DB_PATH, initDatabase, cleanupLoginAttempts, cleanupOldLogs } = require('./database');
const { PNG_SIGNATURE, buildCardPng } = require('./card-png');
const { buildIsolatedCardDetailPreviewJson, PreviewBusyError, previewDiagnostics } = require('./isolated-card-preview');
const { CARD_DETAIL_PREVIEW_VERSION, parseCardDetailPreview,
    clonePlainObject, parseStoredCardData, stripTemplateCodeFence } = require('./card-detail-preview');
const { read: readListCopy } = require('./public/card-list-copy');
const CardListRules = require('./public/card-list-rules');
const CardScan = require('./public/card-scan');
const CardWords = require('./card-words');
const bannedPage = require('./banned-page');
const { readCardPng } = require('./public/card-file');
const { SqliteReadPool } = require('./sqlite-read-pool');
const { isBlockedRelayAddress } = require('./image-relay-addresses');
const { fetchPublicResource } = require('./remote-fetch');
const { computeCardDiscovery, guessGenre, catalogGenreSql } = require('./discovery-classifier');

const app = express();
let sqliteReadPool = null;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const PORT = parseInt(process.env.PORT) || 9191;
const HOST = process.env.HOST || '0.0.0.0';
const SERVER_DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const recommendations = require('./recommendations');
const releaseHistory = require('./release-notice.json');
const [latestRelease] = releaseHistory;
const noticeSection = (notice) => '### ' + notice.title + '\n\n' + notice.content;
// Several updates published under one day's heading keep their original bodies for matching old admin posts.
const releaseContent = releaseHistory.map((notice, i) => {
    if (!i) return notice.content;
    if (notice.title === releaseHistory[i - 1].title) return '\n\n' + notice.content;
    return '\n\n---\n\n' + noticeSection(notice);
}).join('');
const archivedBodies = new Set(releaseHistory.map(notice => notice.content.trim()));

function getReleaseNotice(settings) {
    const notice = { title: latestRelease.title, version: latestRelease.version, content: releaseContent };
    if (settings.announcement_enabled !== 'true') return notice;
    const sections = (settings.announcement_content || '').replace(/\r\n/g, '\n').trim().split(/\n[ \t]*---[ \t]*\n/);
    const additions = sections.map(section => section.trim()).filter(section =>
        section && !archivedBodies.has(section.replace(/^#{1,6}[^\n]*\n+/, '').trim()) && !archivedBodies.has(section)
    );
    if (additions.length) {
        notice.content += '\n\n---\n\n' + noticeSection({ title: settings.announcement_title || '网站公告', content: additions.join('\n\n---\n\n') });
        notice.version += '/' + settings.announcement_version;
    }
    return notice;
}
const TRUST_PROXY_SETTING = process.env.TRUST_PROXY === 'false'
    ? false
    : (process.env.TRUST_PROXY === 'true' || !process.env.TRUST_PROXY ? true : process.env.TRUST_PROXY);
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || (IS_PRODUCTION ? '' : '123456');
const EXPLICIT_JWT_SECRET = (process.env.JWT_SECRET || '').trim();
// 没有显式配置时，用一份存在数据目录里的随机密钥。以前由管理员密码派生：仓库公开，
// 任何人拿自己的令牌就能离线猜管理员密码，猜中后可以伪造任意账号的令牌。
// 「全员重新登录」会换掉这份密钥，所有令牌和未用的邮箱验证码随之失效。
const JWT_SECRET_FILE = path.join(SERVER_DATA_DIR, 'jwt-secret');
function readStoredJwtSecret() {
    try {
        const value = fs.readFileSync(JWT_SECRET_FILE, 'utf8').trim();
        return /^[a-f0-9]{64,}$/.test(value) ? value : '';
    } catch {
        return '';
    }
}
function storeNewJwtSecret() {
    const secret = crypto.randomBytes(48).toString('hex');
    fs.mkdirSync(SERVER_DATA_DIR, { recursive: true });
    const temp = `${JWT_SECRET_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, secret, { mode: 0o600 });
    fs.renameSync(temp, JWT_SECRET_FILE);
    return secret;
}
let JWT_SECRET = EXPLICIT_JWT_SECRET || readStoredJwtSecret() || storeNewJwtSecret();
function rotateJwtSecret() {
    if (EXPLICIT_JWT_SECRET) return false;
    JWT_SECRET = storeNewJwtSecret();
    return true;
}
const RESEND_API_KEY = (process.env.RESEND_API_KEY || '').trim();
const RESEND_FROM = (process.env.RESEND_FROM || process.env.EMAIL_FROM || '').trim();
const RESEND_EMAIL_ENDPOINT = 'https://api.resend.com/emails';
const TURNSTILE_SITE_KEY = (process.env.TURNSTILE_SITE_KEY || '').trim();
const TURNSTILE_SECRET_KEY = (process.env.TURNSTILE_SECRET_KEY || '').trim();
const TURNSTILE_VERIFY_ENDPOINT = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const ADMIN_NOTIFICATION_EMAILS = (process.env.ADMIN_NOTIFICATION_EMAILS || process.env.ADMIN_EMAILS || '').trim();
const NEWAPI_BASE_URL = (process.env.NEWAPI_BASE_URL || '').trim();
const NEWAPI_ADMIN_TOKEN = (process.env.NEWAPI_ADMIN_TOKEN || process.env.NEWAPI_ACCESS_TOKEN || '').trim();
const NEWAPI_ADMIN_USER_ID = (process.env.NEWAPI_ADMIN_USER_ID || process.env.NEWAPI_USER_ID || '').trim();
const EMAIL_CODE_TTL_MINUTES = Math.max(1, parseInt(process.env.EMAIL_CODE_TTL_MINUTES || '10', 10));
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const EMAIL_CODE_COOLDOWN_SECONDS = Math.max(1, parseInt(process.env.EMAIL_CODE_COOLDOWN_SECONDS || '30', 10));
const EMAIL_CODE_IP_WINDOW_MS = 60 * 1000;
const EMAIL_CODE_IP_MAX_PER_WINDOW = 3;
const EMAIL_SEND_TIMEOUT_MS = Math.max(5000, parseInt(process.env.EMAIL_SEND_TIMEOUT_MS || '15000', 10) || 15000);
const EMAIL_SEND_RETRIES = Math.max(0, parseInt(process.env.EMAIL_SEND_RETRIES || '1', 10) || 1);
const HEAT_EMAIL_STEP = 500;
const NEWAPI_HEAT_PER_COOKIE = Math.max(1, parseInt(process.env.NEWAPI_HEAT_PER_COOKIE || '5', 10));
const NEWAPI_QUOTA_PER_COOKIE = Math.max(1, parseInt(process.env.NEWAPI_QUOTA_PER_COOKIE || '50000', 10));
const VIEW_HEAT_WEIGHT = 1.0;
const COMMENT_HEAT_WEIGHT = 2;
const DOWNLOAD_HEAT_WEIGHT = 2.5;
const RANKING_FAVORITE_WEIGHT = 6;
const REGISTRATION_DOWNLOAD_CREDITS = 2;
const COMMENT_REWARD_CREDITS = 2;
const DAILY_CREDIT_COMMENT_LIMIT = 3;
const COMMENT_RATE_WINDOW_MS = 60 * 1000;
const COMMENT_RATE_MAX_PER_WINDOW = 3;
const VIEW_HEAT_ACCOUNT_WINDOW_HOURS = Math.max(1, parseInt(process.env.VIEW_HEAT_ACCOUNT_WINDOW_HOURS || '24', 10) || 24);
const VIEW_HEAT_ACCOUNT_MAX_PER_ITEM = Math.max(1, parseInt(process.env.VIEW_HEAT_ACCOUNT_MAX_PER_ITEM || '1', 10) || 1);
const NEWAPI_USER_STATUS_ENABLED = 1;
const DEFAULT_COMMENT_EMAIL_BLOCK_WORDS = ['已严肃', '严肃', '12345'];
const PERF_LOG_ALL_API = process.env.PERF_LOG_ALL_API !== 'false';
const PERF_SLOW_REQUEST_MS = Math.max(50, parseInt(process.env.PERF_SLOW_REQUEST_MS || '300', 10) || 300);
const DB_HEALTH_QUICK_CHECK = process.env.DB_HEALTH_QUICK_CHECK === 'true';
const CARD_UI_SUMMARY_BACKFILL = process.env.CARD_UI_SUMMARY_BACKFILL !== 'false';
const CARD_DETAIL_PREVIEW_BACKFILL = process.env.CARD_DETAIL_PREVIEW_BACKFILL !== 'false';
const CARD_DATA_AVATAR_CLEANUP = process.env.CARD_DATA_AVATAR_CLEANUP !== 'false';

if (!JWT_SECRET) {
    throw new Error('[FATAL] JWT_SECRET must be set in production');
}

if (IS_PRODUCTION && !EXPLICIT_JWT_SECRET) {
    console.warn('[Security] JWT_SECRET is not set. Using the random secret stored in DATA_DIR/jwt-secret.');
}

app.set('trust proxy', TRUST_PROXY_SETTING);

// ============== Brute Force Config ==============
const LOGIN_WINDOW_MINUTES = 1;
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 1;
const USER_LOGIN_RATE_WINDOW_MS = Math.max(10 * 1000, parseInt(process.env.USER_LOGIN_RATE_WINDOW_MS || String(60 * 1000), 10) || 60 * 1000);
const USER_LOGIN_RATE_MAX_PER_IP = Math.max(3, parseInt(process.env.USER_LOGIN_RATE_MAX_PER_IP || '20', 10) || 20);
const USER_LOGIN_RATE_MAX_PER_NAME = Math.max(3, parseInt(process.env.USER_LOGIN_RATE_MAX_PER_NAME || '6', 10) || 6);
const userLoginRateMap = new Map();

// ============== Admin Export Downloads ==============
const adminExportDownloads = new Map(); // token -> prepared backup download
const ADMIN_EXPORT_DOWNLOAD_TTL_MS = 5 * 60 * 1000;
const ADMIN_AUTH_COOKIE = 'rph_admin_token';
const ADMIN_AUTH_COOKIE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// ============== Upload Rate Limiting ==============
const MAX_UPLOAD_SIZE_BYTES = 30 * 1024 * 1024; // 30 MB
const MAX_UI_TEMPLATE_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB text template
const UPLOAD_RATE_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_UPLOADS_PER_WINDOW = 2;
const uploadRateMap = new Map(); // key (userId or ip) -> [timestamp, ...]

function checkUploadRate(key) {
    const now = Date.now();
    let timestamps = uploadRateMap.get(key) || [];
    timestamps = timestamps.filter(t => now - t < UPLOAD_RATE_WINDOW_MS);
    uploadRateMap.set(key, timestamps);
    if (timestamps.length >= MAX_UPLOADS_PER_WINDOW) {
        return false;
    }
    return true;
}

function recordUpload(key) {
    const now = Date.now();
    let timestamps = uploadRateMap.get(key) || [];
    timestamps = timestamps.filter(t => now - t < UPLOAD_RATE_WINDOW_MS);
    timestamps.push(now);
    uploadRateMap.set(key, timestamps);
}

// Periodic cleanup of stale upload rate entries
setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of uploadRateMap) {
        const active = timestamps.filter(t => now - t < UPLOAD_RATE_WINDOW_MS);
        if (active.length === 0) uploadRateMap.delete(key);
        else uploadRateMap.set(key, active);
    }
}, 5 * 60 * 1000);

function cleanupAdminExportDownload(token) {
    const record = adminExportDownloads.get(token);
    if (!record) return;
    adminExportDownloads.delete(token);
    if (record.path) {
        fs.unlink(record.path, (err) => {
            if (err && err.code !== 'ENOENT') {
                console.warn('[Backup] temp cleanup failed:', err.message);
            }
        });
    }
}

setInterval(() => {
    const now = Date.now();
    for (const [token, record] of adminExportDownloads) {
        if (!record || record.expiresAt <= now) cleanupAdminExportDownload(token);
    }
}, 60 * 1000);

// ============== Middleware ==============
app.use(helmet({
    contentSecurityPolicy: false, // Allow CDN scripts in frontend
    crossOriginEmbedderPolicy: false,
    frameguard: false // Allow embedding in iframe from other sites
}));
app.use(compression());
app.use(cookieParser());
app.use('/api', (req, res, next) => {
    if (!req.cookies?.[ADMIN_AUTH_COOKIE] || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        return next();
    }
    const expectedOrigin = `${req.protocol}://${req.get('host')}`;
    if (String(req.get('origin') || '') !== expectedOrigin) {
        return res.status(403).json({ error: '请求来源无效' });
    }
    next();
});

function formatDuration(ms) {
    return `${Number(ms || 0).toFixed(1)}ms`;
}

function formatPerfExtra(extra) {
    if (!extra || typeof extra !== 'object') return '';
    const safe = {};
    Object.entries(extra).forEach(([key, value]) => {
        if (value === undefined) return;
        if (typeof value === 'string' && value.length > 120) safe[key] = `${value.slice(0, 120)}...`;
        else safe[key] = value;
    });
    try {
        return ` ${JSON.stringify(safe)}`;
    } catch {
        return '';
    }
}

function markPerf(req, step, extra) {
    if (!req.perf) return;
    const now = performance.now();
    req.perf.marks.push({
        step,
        total: now - req.perf.start,
        delta: now - req.perf.last,
        extra
    });
    req.perf.last = now;
}

app.use((req, res, next) => {
    const start = performance.now();
    req.perf = { start, last: start, marks: [] };
    req.markPerf = (step, extra) => markPerf(req, step, extra);

    res.on('finish', () => {
        const total = performance.now() - start;
        const pathName = req.path || '';
        const shouldLog = res.statusCode >= 500
            || total >= PERF_SLOW_REQUEST_MS
            || (PERF_LOG_ALL_API && pathName.startsWith('/api/'));
        if (!shouldLog) return;

        const viewer = req.admin
            ? `admin:${req.admin.id}`
            : (req.user ? `user:${req.user.id}` : 'guest');
        const renderedMarks = req.perf.marks.map((mark) => `${mark.step}+${formatDuration(mark.delta)}@${formatDuration(mark.total)}${formatPerfExtra(mark.extra)}`);
        const responseFinishGap = total - req.perf.last;
        if (responseFinishGap >= 50) {
            renderedMarks.push(`response-finish+${formatDuration(responseFinishGap)}@${formatDuration(total)}`);
        }
        const marks = renderedMarks.length ? ` marks=${renderedMarks.join(' | ')}` : '';
        // Native file links may contain a short-lived download ticket.
        const loggedUrl = pathName.endsWith('/download/file') ? pathName : req.originalUrl;
        console.info(`[Perf] ${req.method} ${loggedUrl} status=${res.statusCode} total=${formatDuration(total)} viewer=${viewer} ip=${req.realIp || '-'}${marks}`);
    });
    next();
});

// ============== Real IP & Ban Helpers ==============
function normalizeIp(value) {
    if (!value) return '';
    let ip = String(value).split(',')[0].trim();
    if (!ip) return '';
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    if (ip.startsWith('[')) {
        const end = ip.indexOf(']');
        if (end > 0) ip = ip.slice(1, end);
    }
    const ipv4WithPort = ip.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
    if (ipv4WithPort) ip = ipv4WithPort[1];
    return net.isIP(ip) ? ip : '';
}

function getRequestIp(req) {
    return normalizeIp(req.realIp)
        || normalizeIp(req.headers['cf-connecting-ip'])
        || normalizeIp(req.headers['true-client-ip'])
        || normalizeIp(req.headers['x-real-ip'])
        || normalizeIp(req.headers['x-forwarded-for'])
        || normalizeIp(req.ip)
        || normalizeIp(req.socket?.remoteAddress)
        || 'unknown';
}

function ipv4ToInt(ip) {
    const parts = ip.split('.').map(part => Number(part));
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    return parts.reduce((acc, part) => ((acc << 8) + part) >>> 0, 0);
}

function ipMatchesPattern(ip, pattern) {
    const normalizedIp = normalizeIp(ip);
    const normalizedPattern = String(pattern || '').trim();
    if (!normalizedIp || !normalizedPattern) return false;
    if (!normalizedPattern.includes('/')) return normalizedIp === normalizeIp(normalizedPattern);

    const [base, bitsRaw] = normalizedPattern.split('/');
    const bits = Number(bitsRaw);
    const baseIp = normalizeIp(base);
    if (net.isIP(normalizedIp) !== 4 || net.isIP(baseIp) !== 4 || !Number.isInteger(bits) || bits < 0 || bits > 32) {
        return false;
    }
    const ipInt = ipv4ToInt(normalizedIp);
    const baseInt = ipv4ToInt(baseIp);
    if (ipInt === null || baseInt === null) return false;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (ipInt & mask) === (baseInt & mask);
}

function findActiveIpBan(ip) {
    try {
        const bans = db.prepare(
            `SELECT * FROM ip_bans
             WHERE is_active = 1 AND (expires_at IS NULL OR expires_at > datetime('now'))
             ORDER BY created_at DESC`
        ).all();
        return bans.find(ban => ipMatchesPattern(ip, ban.ip_pattern)) || null;
    } catch (err) {
        console.error('IP ban check error:', err);
        return null;
    }
}

app.use((req, res, next) => {
    req.realIp = getRequestIp(req);
    const ban = findActiveIpBan(req.realIp);
    markPerf(req, 'ip-ban-check', { banned: Boolean(ban) });
    if (ban) {
        return res.status(403).json({ error: '当前 IP 已被封禁', reason: ban.reason || '' });
    }
    next();
});

// 封禁账号：不只是登不上。被封的账号登录过的浏览器会存下一个记号，之后继续用、退出登录当游客、
// 或者在这里另外注册，打开的都只有一页说明。解除封禁后自动恢复。
// 记号存在账号上，没有用登录密钥签：「全员重新登录」会换掉密钥，记号不能跟着失效。
const BANNED_COOKIE = 'rph_banned';
const bannedCookieOptions = {
    path: '/', httpOnly: true, secure: IS_PRODUCTION,
    // The plaza also runs in an RP-Hub iframe.
    sameSite: IS_PRODUCTION ? 'none' : 'lax', partitioned: IS_PRODUCTION
};
const BANNED_USER = 'SELECT id, username, ban_reason, banned_at, ban_mark FROM users WHERE is_banned = 1 AND ';

function bannedVisitor(req) {
    const mark = req.cookies?.[BANNED_COOKIE];
    const marked = typeof mark === 'string' && db.prepare(BANNED_USER + 'ban_mark = ?').get(mark);
    if (marked) return marked;
    const token = getBearerToken(req);
    if (!token) return null;
    try {
        // 封禁时已经把所有设备踢下线，旧令牌的版本对不上。这里只认出是谁，不看版本。
        const { id, role } = jwt.verify(token, JWT_SECRET);
        return role === 'user' ? db.prepare(BANNED_USER + 'id = ?').get(id) : null;
    } catch {
        return null;
    }
}

function markBannedBrowser(res, user) {
    // 浏览器最多存 400 天，每次打开都续上。
    if (user.ban_mark) res.cookie(BANNED_COOKIE, user.ban_mark, { ...bannedCookieOptions, maxAge: 400 * 86400000 });
    return res.status(403).set('Cache-Control', 'no-store');
}

function refuseBanned(res, user) {
    return markBannedBrowser(res, user).json({
        error: user.ban_reason ? `账号已被封禁：${user.ban_reason}` : '账号已被封禁', code: 'USER_BANNED'
    });
}

app.use((req, res, next) => {
    const isApi = /^\/api\//i.test(req.path);
    // 脚本、样式和图标里没有广场的内容，不用拦。管理后台也不拦：管理员可能在自己的浏览器里登过这个账号，拦了就没法解封。
    if (!isApi && !['', '.html'].includes(path.extname(req.path))) return next();
    if (/^\/(?:health|admin(?:\.html)?\/?|api\/(?:admin|auth)\/.*)$/.test(req.path)) return next();
    const user = bannedVisitor(req);
    if (!user && req.cookies?.[BANNED_COOKIE]) res.clearCookie(BANNED_COOKIE, bannedCookieOptions);
    if (!user || adminFromCookie(req)) return next();
    return isApi ? refuseBanned(res, user) : markBannedBrowser(res, user).type('html').send(bannedPage(user));
});
// 页面收到「账号已被封禁」会转到这里。有记号的上面已经拦下；浏览器不让存记号的，也看到同一页。
app.get('/banned', (req, res) => req.cookies?.[BANNED_COOKIE] ? res.redirect('/')
    : res.status(403).set('Cache-Control', 'no-store').type('html').send(bannedPage()));

// Authorize new submissions before accepting either a JSON card or a PNG form.
const readJsonBody = express.json({ limit: '50mb' });
const readFormBody = express.urlencoded({ extended: true, limit: '50mb' });
app.post('/api/cards', requireUserOrAdmin, requireCardSubmissionAccess, readJsonBody, readFormBody, readCardSubmission, guardAsync(createCharacterCard));
app.use(readJsonBody, readFormBody);

const htmlAssetCache = new Map();
const publicAssetCache = new Map();
const CACHED_PUBLIC_ASSETS = new Set([
    'card-import.js', 'card-import.css', 'cover-hand.css', 'card-scan.js', 'scan-view.js', 'scan-view.css', 'upload-zone.js', 'upload-zone.css', 'card-list-rules.js', 'square-lists.js', 'square-lists.css', 'forum-links.js',
    'square-polish.css', 'square-remote.css', 'square-onboard.css', 'square-onboard.js',
    'square-remote.js', 'square-notice.js', 'square-motion.js', 'square-mate.js',
    'square-catalog.js', 'square-collections.js', 'square-discovery.js', 'square-draw.css', 'square-draw.js', 'square-frame.css', 'square-frame.js', 'square-hub.css', 'square-hub.js', 'square-reader.css', 'square-reader.js', 'square-reading.js', 'square-sections.css', 'square-sections.js', 'square-tools.css', 'square.css', 'square.js', 'studio-core.js', 'studio-shell.js', 'studio.css', 'admin-modern.css', 'lucide.min.js', 'lucide-plaza.js',
    'app.css', 'modern.css', 'theme.js', 'card-list-copy.js', 'discovery-history.js', 'discovery-front.js',
    'vue.global.js', 'marked.min.js', 'purify.min.js',
    'plaza-discovery.css', 'plaza-refresh.css', 'card-opening-preview.js', 'ui-template-preview.js', 'preview-frame.js',
    'card-file.js', 'rejection-dialog.js', 'rejection-dialog.css',
    'card-cover-tone.js', 'shelf-entrance.js', 'author-upload-gate.js', 'author-upload-rules.js'
]);

// Keep first-request CPU bounded during cold starts. Both variants stay cached.
function compressAsset(body) {
    return {
        gzip: zlib.gzipSync(body, { level: 6 }),
        br: zlib.brotliCompressSync(body, {
            params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length }
        })
    };
}

function sendPrecompressed(req, res, asset) {
    const accepted = String(req.headers['accept-encoding'] || '');
    const [encoding, body] = /\bbr\b/i.test(accepted) ? ['br', asset.br]
        : /\bgzip\b/i.test(accepted) ? ['gzip', asset.gzip]
            : ['', asset.body];
    if (encoding) res.set('Content-Encoding', encoding);
    res.set('Content-Length', body.length);
    return res.end(body);
}

// The page links the cached static files with their content hash, so browsers can keep them for a year
// and still fetch a changed file right after a deploy.
function versionPublicAssetUrls(html) {
    return html.replace(/(["'])\/([\w.-]+\.(?:css|js))(?:\?v=[^"']*)?\1/g, (match, quote, fileName) => {
        const asset = getCachedPublicAsset(fileName);
        return asset ? `${quote}/${fileName}?v=${asset.hash}${quote}` : match;
    });
}

// 首页引用四十来个脚本和样式，一个文件一个请求，第一次来的人光取这些就要发四十多次。
// 发首页时把挨着的拼在一起，先后不变。源文件照旧分开写，单独访问每个文件也照常。
// 没登记在 CACHED_PUBLIC_ASSETS 里的不拼，留在原来的位置。
// 只在线上拼，本机仍是一个个文件，方便看报错在哪一行。HOME_BUNDLES 设成 0 或 1 可以强制关或开。
const BUNDLE_HOME = process.env.HOME_BUNDLES ? process.env.HOME_BUNDLES !== '0' : IS_PRODUCTION;
const homeBundles = new Map();
function bundleHomeAssets(html) {
    const end = html.indexOf('</head>');
    const bundles = [];
    const gather = (head, type, pattern) => {
        let current = null, count = 0;
        return head.replace(pattern, (tag, attributes, file) => {
            const asset = getCachedPublicAsset(file);
            if (!asset) { current = null; return tag; }
            const opened = !current;
            if (opened) bundles.push(current = { name: `plaza-${++count}.${type}`, type, parts: [], attributes: new Set() });
            const bundle = current;
            bundle.parts.push({ file, asset });
            for (const [name] of attributes.matchAll(/[\w-]+(?:="[^"]*")?/g)) bundle.attributes.add(name);
            // 带这个标记的脚本一执行就去取第一栏作品。到它为止先成一份，不用等后面的都下载完。
            if (bundle.attributes.has('data-preload-newest')) current = null;
            return opened ? `<!--${bundle.name}-->\n    ` : '';
        });
    };
    let head = gather(html.slice(0, end), 'css', /<link rel="stylesheet"() href="\/([\w./-]+)(?:\?v=[^"]*)?"\s*\/?>\s*/g);
    head = gather(head, 'js', /<script defer((?: [\w-]+(?:="[^"]*")?)*?) src="\/([\w./-]+)(?:\?v=[^"]*)?"><\/script>\s*/g);
    homeBundles.clear();
    for (const { name, type, parts, attributes } of bundles) {
        const body = Buffer.concat(parts.flatMap(({ file, asset }) =>
            [Buffer.from(`/* ${file} */\n`), asset.body, Buffer.from(type === 'js' ? '\n;\n' : '\n')]));
        const hash = crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
        homeBundles.set(name, {
            body, ...compressAsset(body), hash,
            etag: `"asset-${hash}"`,
            lastModified: new Date(Math.max(...parts.map(({ asset }) => asset.mtimeMs))).toUTCString(),
            contentType: parts[0].asset.contentType
        });
        const url = `/${name}?v=${hash}`;
        head = head.replace(`<!--${name}-->`, type === 'css' ? `<link rel="stylesheet" href="${url}">`
            : `<script defer${[...attributes].map(attribute => ' ' + attribute).join('')} src="${url}"></script>`);
    }
    return head + html.slice(end);
}

function getCachedHtmlAsset(fileName) {
    const cached = htmlAssetCache.get(fileName);
    if (cached && IS_PRODUCTION) return cached;
    const filePath = path.join(PUBLIC_DIR, fileName);
    const stat = fs.statSync(filePath);
    const rulesPath = fileName === 'studio.html' ? path.join(PUBLIC_DIR, 'recommendation-rules.html') : null;
    const rulesStat = rulesPath && fs.statSync(rulesPath);
    const assetSignature = [...CACHED_PUBLIC_ASSETS].map(name => getCachedPublicAsset(name)?.hash || '').join(',');
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.assetSignature === assetSignature && cached.rulesMtime === rulesStat?.mtimeMs) return cached;

    let html = fs.readFileSync(filePath, 'utf8');
    if (rulesPath) {
        // The standalone rulebook and the in-page reader share the same authored article.
        const article = fs.readFileSync(rulesPath, 'utf8').match(/<article>[\s\S]*?<\/article>/);
        if (!article) throw new Error('Missing recommendation rules article');
        html = html.replace('<!-- recommendation-rules-article -->', () => article[0]);
    }
    html = versionPublicAssetUrls(html);
    if (BUNDLE_HOME && fileName === 'index.html') html = bundleHomeAssets(html);
    const body = Buffer.from(html);
    const etag = `"html-${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
    const nextCache = {
        body,
        ...compressAsset(body),
        etag,
        lastModified: new Date(Math.max(stat.mtimeMs, rulesStat?.mtimeMs || 0)).toUTCString(),
        rulesMtime: rulesStat?.mtimeMs,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        assetSignature
    };
    htmlAssetCache.set(fileName, nextCache);
    return nextCache;
}

function sendCachedHtml(req, res, fileName) {
    try {
        const asset = getCachedHtmlAsset(fileName);
        res.set('Content-Type', 'text/html; charset=utf-8');
        // Only these two HTML shells are shared across accounts. Data still comes from live APIs.
        const shell = IS_PRODUCTION && (fileName === 'index.html' || fileName === 'studio.html');
        res.set('Cache-Control', shell ? 'private, max-age=30, must-revalidate' : 'no-cache, max-age=0, must-revalidate');
        // 工作台页面的内容和网址参数无关。告诉浏览器：提前取的那一份，换个 ?open= 也能用。
        if (fileName === 'studio.html') res.set('No-Vary-Search', 'params');
        res.set('ETag', asset.etag);
        res.set('Last-Modified', asset.lastModified);
        res.set('Vary', 'Accept-Encoding');
        markPerf(req, 'html-cache-ready', { fileName, bytes: asset.body.length, gzipBytes: asset.gzip.length });

        if (String(req.headers['if-none-match'] || '').split(',').map(value => value.trim()).includes(asset.etag)) {
            markPerf(req, 'html-cache-not-modified');
            return res.status(304).end();
        }
        return sendPrecompressed(req, res, asset);
    } catch (err) {
        console.error('Send cached HTML error:', err);
        return res.status(500).send('Failed to load page');
    }
}

function getCachedPublicAsset(fileName) {
    const cached = publicAssetCache.get(fileName);
    if (cached && IS_PRODUCTION) return cached;
    if (!CACHED_PUBLIC_ASSETS.has(fileName)) return null;
    const filePath = path.join(PUBLIC_DIR, fileName);
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) return cached;

    const body = fs.readFileSync(filePath);
    const hash = crypto.createHash('sha1').update(body).digest('hex').slice(0, 16);
    const nextCache = {
        body,
        ...compressAsset(body),
        hash,
        etag: `"asset-${hash}"`,
        lastModified: stat.mtime.toUTCString(),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        contentType: fileName.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/javascript; charset=utf-8'
    };
    publicAssetCache.set(fileName, nextCache);
    return nextCache;
}

function sendCachedPublicAsset(req, res, fileName, readAsset = getCachedPublicAsset) {
    try {
        const asset = readAsset(fileName);
        if (!asset) return res.status(404).end();
        res.set('Content-Type', asset.contentType);
        res.set('Cache-Control', req.query.v === asset.hash
            ? 'public, max-age=31536000, immutable' : 'no-cache');
        res.set('ETag', asset.etag);
        res.set('Last-Modified', asset.lastModified);
        res.set('Vary', 'Accept-Encoding');
        markPerf(req, 'public-asset-cache-ready', { fileName, bytes: asset.body.length, gzipBytes: asset.gzip.length });

        if (String(req.headers['if-none-match'] || '').split(',').map(value => value.trim()).includes(asset.etag)) {
            markPerf(req, 'public-asset-cache-not-modified');
            return res.status(304).end();
        }
        return sendPrecompressed(req, res, asset);
    } catch (err) {
        console.error('Send cached public asset error:', err);
        return res.status(500).end();
    }
}

// Serve static files (no cache for HTML, allow cache for assets).
// Skip this middleware for API requests so they do not wait on filesystem stats
// when image generation/cache writes are busy.
app.get('/', (req, res) => sendCachedHtml(req, res, 'index.html'));
app.get('/index.html', (req, res) => sendCachedHtml(req, res, 'index.html'));
// Shared addresses of a card, a UI template or an author page; the page opens the item from the path.
app.get(['/card/:id', '/template/:id', '/author/:id'], (req, res) => sendCachedHtml(req, res, 'index.html'));
// 旧分享地址直达赛事，不必先加载整套广场。浏览器会沿用原链接的章节锚点。
app.get('/events/typhon', (req, res) => {
    const query = req.originalUrl.indexOf('?');
    res.redirect(302, '/events/typhon.html' + (query < 0 ? '' : req.originalUrl.slice(query)));
});
// Sandboxed card frames have an opaque origin. The exception applies only to
// this public, pinned library. Card assets and APIs retain the same-origin policy.
app.get('/jquery-3.7.1.min.js', (req, res) => {
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile(path.join(PUBLIC_DIR, 'jquery-3.7.1.min.js'));
});
// 图片中转：给防盗链只认广场来源的图床用。开场白和带前端的简介跑在没有站点身份的沙箱里，浏览器一律不带来源，
// 这类图床会拒绝。后台名单里的图床，卡片展示数据里的图片地址会换成带签名的中转地址，最多两天就失效；
// 中转由广场带上站点来源去取图。地址会失效，别的网站抄走也只能用一两天，图床的防盗链照样有效。
// 只换卡片详情里展示用的 _display：下载的卡片文件、编辑时读的原文（含模板详情，模板编辑会读它）都不改。
const IMAGE_RELAY_PATH = '/image-relay/';
const IMAGE_RELAY_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const IMAGE_RELAY_MAX_BYTES = 15 * 1024 * 1024;
const IMAGE_RELAY_TIMEOUT_MS = 15000;
const IMAGE_RELAY_DAY_MS = 86400000;
const IMAGE_RELAY_CACHE_MS = 30 * 60000;
const IMAGE_RELAY_CACHE_BYTES = 48 * 1024 * 1024;
const IMAGE_RELAY_MAX_HOSTS = 50;
// 只在非正式环境的测试里把取图改到本机的假图床。
const IMAGE_RELAY_TEST_UPSTREAM = IS_PRODUCTION ? '' : String(process.env.IMAGE_RELAY_TEST_UPSTREAM || '');
const imageRelayCache = new Map();
const imageRelayInFlight = new Map();
let imageRelayCacheBytes = 0;

const isImageRelayHost = host => /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host);
function parseImageRelayHosts(value) {
    return [...new Set(String(value || '').toLowerCase().split(/[\s,，、]+/).filter(Boolean))];
}
function imageRelayHosts() {
    return parseImageRelayHosts(getSettingValue('referer_image_hosts')).filter(isImageRelayHost).slice(0, IMAGE_RELAY_MAX_HOSTS);
}
function imageRelaySignature(expiry, host, pathname) {
    const key = crypto.createHmac('sha256', JWT_SECRET).update('image-relay-v1').digest();
    return crypto.createHmac('sha256', key).update(`${expiry}|${host}|${pathname}`).digest('base64url').slice(0, 22);
}
function requestOrigin(req) {
    const protocol = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
    return `${protocol}://${host}`;
}
let imageRelayPattern = null;
let imageRelayPatternHosts = '';
// 地址遇到引号、尖括号、括号、空白、& 或中文标点就停，所以 HTML 转义过的地址（例如作者写在 srcdoc 里的）也能换。
// 后面原有的查询串留在原处，中转取图时不带它。
function imageRelayRegExp(hosts) {
    const key = hosts.join('|');
    if (key !== imageRelayPatternHosts) {
        imageRelayPatternHosts = key;
        const names = hosts.map(host => host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        imageRelayPattern = new RegExp(`(?:https?:)?//(${names})(/[A-Za-z0-9\\-._~!$*+,;=:@%/\\u00a1-\\u1fff\\u2070-\\u2fff\\u3040-\\ufefe]*)`, 'gi');
    }
    return imageRelayPattern;
}
function relayImageUrls(text, origin, hosts, now = Date.now()) {
    if (typeof text !== 'string' || !text || !hosts.length) return text;
    const expiry = Math.floor(now / IMAGE_RELAY_DAY_MS) + 2;
    return text.replace(imageRelayRegExp(hosts), (match, hostText, rawPath) => {
        const host = hostText.toLowerCase();
        let pathname;
        try { pathname = new URL(`https://${host}${rawPath}`).pathname; } catch { return match; }
        return `${origin}${IMAGE_RELAY_PATH}${expiry}.${imageRelaySignature(expiry, host, pathname)}/${host}${pathname}`;
    });
}
function relayImageUrlsDeep(value, origin, hosts, now = Date.now()) {
    if (typeof value === 'string') return relayImageUrls(value, origin, hosts, now);
    if (Array.isArray(value)) return value.map(item => relayImageUrlsDeep(item, origin, hosts, now));
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, relayImageUrlsDeep(item, origin, hosts, now)]));
    }
    return value;
}
function imageRelayError(status, message) {
    return Object.assign(new Error(message), { status });
}
function fetchRelayImage(target, referer) {
    return new Promise((resolve, reject) => {
        const start = async () => {
            let upstream = target;
            let client = https;
            let lookup;
            if (IMAGE_RELAY_TEST_UPSTREAM) {
                upstream = new URL(target.pathname, IMAGE_RELAY_TEST_UPSTREAM);
                client = upstream.protocol === 'http:' ? http : https;
            } else {
                // 名单里的域名解析到内网、本机或保留地址时一律不取。
                const addresses = await dns.lookup(target.hostname, { all: true, verbatim: true });
                if (!addresses.length || addresses.some(({ address, family }) => isBlockedRelayAddress(address, family))) {
                    throw imageRelayError(502, '图床地址不可用');
                }
                const [{ address, family }] = addresses;
                // 连接时只用上面检查过的地址，不再重新解析。
                lookup = (hostname, options, callback) => options && options.all
                    ? callback(null, [{ address, family }])
                    : callback(null, address, family);
            }
            const request = client.get(upstream, {
                headers: {
                    Referer: referer,
                    'User-Agent': 'RPH-Forum-Image-Relay/1.0',
                    Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1'
                },
                lookup,
                timeout: IMAGE_RELAY_TIMEOUT_MS
            }, response => {
                const type = String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
                if (response.statusCode !== 200) {
                    response.resume();
                    return reject(imageRelayError(502, `图床返回 ${response.statusCode}`));
                }
                if (!IMAGE_RELAY_TYPES.has(type)) {
                    response.resume();
                    return reject(imageRelayError(415, '这个地址不是图片'));
                }
                if (Number(response.headers['content-length'] || 0) > IMAGE_RELAY_MAX_BYTES) {
                    response.destroy();
                    return reject(imageRelayError(413, '图片太大'));
                }
                const chunks = [];
                let size = 0;
                response.on('data', chunk => {
                    size += chunk.length;
                    if (size > IMAGE_RELAY_MAX_BYTES) {
                        response.destroy();
                        return reject(imageRelayError(413, '图片太大'));
                    }
                    chunks.push(chunk);
                });
                response.on('end', () => resolve({ type, body: Buffer.concat(chunks) }));
                response.on('error', reject);
            });
            const deadline = setTimeout(() => request.destroy(imageRelayError(504, '图床响应太慢')), IMAGE_RELAY_TIMEOUT_MS);
            request.on('timeout', () => request.destroy(imageRelayError(504, '图床响应太慢')));
            request.on('close', () => clearTimeout(deadline));
            request.on('error', reject);
        };
        start().catch(reject);
    });
}
// 同一张图半小时内只向图床取一次，同时到的请求共用一次。
function relayImage(target, referer) {
    const key = target.hostname + target.pathname;
    const cached = imageRelayCache.get(key);
    if (cached && Date.now() - cached.at < IMAGE_RELAY_CACHE_MS) return Promise.resolve(cached);
    if (imageRelayInFlight.has(key)) return imageRelayInFlight.get(key);
    const pending = fetchRelayImage(target, referer).then(image => {
        const previous = imageRelayCache.get(key);
        if (previous) {
            imageRelayCache.delete(key);
            imageRelayCacheBytes -= previous.body.length;
        }
        image.at = Date.now();
        imageRelayCache.set(key, image);
        imageRelayCacheBytes += image.body.length;
        for (const [oldKey, old] of imageRelayCache) {
            if (imageRelayCacheBytes <= IMAGE_RELAY_CACHE_BYTES) break;
            imageRelayCache.delete(oldKey);
            imageRelayCacheBytes -= old.body.length;
        }
        return image;
    }).finally(() => imageRelayInFlight.delete(key));
    imageRelayInFlight.set(key, pending);
    return pending;
}
app.get(/^\/image-relay\//, guardAsync(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const fail = (status, message) => res.status(status).type('text/plain; charset=utf-8').send(message);
    const match = /^\/image-relay\/(\d{1,9})\.([A-Za-z0-9_-]{22})\/([A-Za-z0-9.-]{1,253})(\/[^?#]*)$/
        .exec(req.originalUrl.split('?')[0]);
    if (!match) return fail(404, '图片地址无效');
    const [, expiryText, signature, hostText, rawPath] = match;
    const host = hostText.toLowerCase();
    if (!imageRelayHosts().includes(host)) return fail(404, '图片地址无效');
    const expiry = Number(expiryText);
    const today = Math.floor(Date.now() / IMAGE_RELAY_DAY_MS);
    if (expiry <= today || expiry > today + 2) return fail(410, '图片地址已过期，请刷新页面');
    let target;
    try { target = new URL(`https://${host}${rawPath}`); } catch { return fail(404, '图片地址无效'); }
    if (target.hostname !== host || target.port || target.username || target.password) return fail(404, '图片地址无效');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(imageRelaySignature(expiry, host, target.pathname)))) {
        return fail(403, '图片地址无效');
    }
    let image;
    try {
        image = await relayImage(target, buildSiteUrl(req, '/'));
    } catch (err) {
        return fail(err.status || 502, err.status ? err.message : '图片暂时取不到');
    }
    const maxAge = Math.max(60, Math.min(86400, Math.floor((expiry * IMAGE_RELAY_DAY_MS - Date.now()) / 1000)));
    res.set({
        'Content-Type': image.type,
        'Content-Length': String(image.body.length),
        'Cache-Control': `public, max-age=${maxAge}`,
        // 沙箱没有站点身份，取广场的图算跨站，这里单独放行。
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox"
    });
    res.end(image.body);
}));
app.get(/^\/plaza-\d+\.(?:js|css)$/, (req, res) => sendCachedPublicAsset(req, res, req.path.slice(1), name => {
    getCachedHtmlAsset('index.html');
    return homeBundles.get(name);
}));
app.get('/studio.html', (req, res) => sendCachedHtml(req, res, 'studio.html'));
app.get('/admin', (req, res) => sendCachedHtml(req, res, 'admin.html'));
CACHED_PUBLIC_ASSETS.forEach(fileName => {
    app.get(`/${fileName}`, (req, res) => sendCachedPublicAsset(req, res, fileName));
});

const publicStaticMiddleware = express.static(PUBLIC_DIR, {
    index: false,
    etag: true,
    maxAge: '7d',
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html') || filePath.endsWith('.css')) {
            res.set('Cache-Control', 'no-cache, max-age=0, must-revalidate');
        } else {
            res.set('Cache-Control', 'public, max-age=604800');
        }
    }
});
app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/health') return next();
    return publicStaticMiddleware(req, res, next);
});

// 在实际入口核对运行中的服务端版本，不依赖托管平台的部署状态。
const serverBuild = crypto.createHash('sha256')
    .update(fs.readFileSync(__filename))
    .update(fs.readFileSync(require.resolve('./forum-diagnostics')))
    .digest('hex').slice(0, 16);
app.get('/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-RPH-Build', serverBuild);
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ============== Auth Helpers ==============
function generateAdminToken(user) {
    return jwt.sign(
        { id: user.id, username: user.username, role: 'admin', token_version: user.token_version || 0 },
        JWT_SECRET,
        { expiresIn: '24h' }
    );
}

// Image elements and native download links cannot send bearer headers. Their scoped
// credential expires with the login that issued it.
const CARD_ASSET_COOKIE = 'rph_card_asset';
const cardAssetCookieOptions = {
    path: '/api/cards/', httpOnly: true, secure: IS_PRODUCTION,
    // The plaza also runs in an RP-Hub iframe.
    sameSite: IS_PRODUCTION ? 'none' : 'lax', partitioned: IS_PRODUCTION
};

function setCardAssetCookie(res, token) {
    const { id, username, token_version, exp } = jwt.decode(token);
    const credential = jwt.sign({ id, username, token_version, exp, role: 'card-asset' }, JWT_SECRET);
    res.cookie(CARD_ASSET_COOKIE, credential, { ...cardAssetCookieOptions, expires: new Date(exp * 1000) });
}

function generateUserToken(user, res) {
    const token = jwt.sign(
        { id: user.id, username: user.username, role: 'user', token_version: user.token_version || 0 },
        JWT_SECRET,
        { expiresIn: '7d' }
    );
    setCardAssetCookie(res, token);
    return token;
}

function getBearerToken(req) {
    const authHeader = String(req.headers.authorization || '');
    return authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
}

function getAdminAuthToken(req) {
    return String(req.cookies?.[ADMIN_AUTH_COOKIE] || '').trim();
}

function getRequestAuthToken(req) {
    return getBearerToken(req) || String(req.cookies?.[ADMIN_AUTH_COOKIE] || '').trim();
}

function isAdminCookieToken(req, token) {
    const cookieToken = getAdminAuthToken(req);
    return Boolean(cookieToken && token === cookieToken);
}

function setAdminAuthCookie(res, token) {
    res.cookie(ADMIN_AUTH_COOKIE, token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: IS_PRODUCTION,
        maxAge: ADMIN_AUTH_COOKIE_MAX_AGE_MS,
        path: '/'
    });
}

function clearAdminAuthCookie(res) {
    res.clearCookie(ADMIN_AUTH_COOKIE, {
        httpOnly: true,
        sameSite: 'strict',
        secure: IS_PRODUCTION,
        path: '/'
    });
}

function validateAdminPassword(password) {
    const input = String(password || '');
    if (!ADMIN_PASSWORD || !input) return false;
    const inputBuffer = Buffer.from(input);
    const expectedBuffer = Buffer.from(ADMIN_PASSWORD);
    return inputBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(inputBuffer, expectedBuffer);
}

function validateAdminTokenPayload(decoded) {
    if (!decoded || decoded.role !== 'admin') return null;
    const admin = db.prepare('SELECT id, username, token_version FROM admin_users WHERE id = ?').get(decoded.id);
    if (!admin || admin.username !== decoded.username || Number(admin.token_version || 0) !== Number(decoded.token_version || 0)) {
        return null;
    }
    return { id: admin.id, username: admin.username, role: 'admin', token_version: admin.token_version || 0 };
}

function adminFromCookie(req) {
    const token = getAdminAuthToken(req);
    if (!token) return null;
    try {
        return validateAdminTokenPayload(jwt.verify(token, JWT_SECRET));
    } catch {
        return null;
    }
}

function validateUserTokenPayload(decoded, { allowPasswordChange = false } = {}) {
    if (!decoded || decoded.role !== 'user') return null;
    const user = db.prepare('SELECT id, username, email, email_verified, download_credits, token_version, is_moderator, is_certified_author, is_banned, ban_reason, comment_email_notifications, must_change_password FROM users WHERE id = ?').get(decoded.id);
    if (!user || user.username !== decoded.username || Number(user.token_version || 0) !== Number(decoded.token_version || 0)) {
        return null;
    }
    if (user.is_banned) {
        const err = new Error(user.ban_reason ? `账号已被封禁：${user.ban_reason}` : '账号已被封禁');
        err.code = 'USER_BANNED';
        throw err;
    }
    // 要求重设密码的账号，登录后只能先改密码。
    if (user.must_change_password && !allowPasswordChange) {
        const err = new Error('为了账号安全，请先设置新密码');
        err.code = 'PASSWORD_CHANGE_REQUIRED';
        err.statusCode = 403;
        throw err;
    }
    return {
        id: user.id,
        username: user.username,
        email: user.email || '',
        email_verified: Number(user.email_verified || 0),
        is_moderator: Number(user.is_moderator || 0),
        is_certified_author: user.is_certified_author === 1,
        comment_email_notifications: Number(user.comment_email_notifications || 0),
        must_change_password: Number(user.must_change_password || 0),
        role: 'user',
        token_version: user.token_version || 0
    };
}

// 被要求更换密码、但还没绑邮箱的账号：先用这次登录绑定邮箱，再用邮箱验证码更换密码。
function authenticateUserForBinding(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return res.status(401).json({ error: '请先登录' });
    try {
        const user = validateUserTokenPayload(jwt.verify(authHeader.split(' ')[1], JWT_SECRET), { allowPasswordChange: true });
        if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
        if (user.must_change_password && user.email_verified && user.email) {
            return res.status(403).json({ error: '为了广场安全，请先用已绑定的邮箱更换新密码', code: 'PASSWORD_CHANGE_REQUIRED' });
        }
        req.user = user;
        next();
    } catch (err) {
        if (err.code === 'USER_BANNED') return res.status(403).json({ error: err.message, code: err.code });
        return res.status(401).json({ error: '令牌无效或已过期' });
    }
}

function isModeratorUser(user) {
    return Number(user?.is_moderator || 0) === 1;
}

function isPublicCardStatus(status) {
    return status === 'approved' || status === 'unreviewed';
}

function authenticateAdmin(req, res, next) {
    markPerf(req, 'auth-admin-start');
    const token = getAdminAuthToken(req);
    if (!token) {
        return res.status(401).json({ error: '未授权' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const admin = validateAdminTokenPayload(decoded);
        if (!admin) return res.status(403).json({ error: '权限不足或登录状态已失效' });
        req.admin = admin;
        markPerf(req, 'auth-admin-ok', { adminId: admin.id });
        next();
    } catch (err) {
        if (err.code === 'USER_BANNED' || err.code === 'PASSWORD_CHANGE_REQUIRED') return res.status(403).json({ error: err.message, code: err.code });
        return res.status(401).json({ error: '令牌无效或已过期' });
    }
}

function authenticateUser(req, res, next) {
    markPerf(req, 'auth-user-start');
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: '请先登录' });
    }
    try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.verify(token, JWT_SECRET);
        const user = validateUserTokenPayload(decoded);
        if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
        if (!userEmailBound(user)) return rejectUnboundEmail(req, res);
        req.user = user;
        markPerf(req, 'auth-user-ok', { userId: user.id });
        next();
    } catch (err) {
        if (err.code === 'USER_BANNED' || err.code === 'PASSWORD_CHANGE_REQUIRED') return res.status(403).json({ error: err.message, code: err.code });
        return res.status(401).json({ error: '令牌无效或已过期' });
    }
}

function authenticateUserAllowUnbound(req, res, next) {
    markPerf(req, 'auth-user-unbound-start');
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: '请先登录' });
    }
    try {
        const token = authHeader.split(' ')[1];
        const decoded = jwt.verify(token, JWT_SECRET);
        const user = validateUserTokenPayload(decoded);
        if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
        req.user = user;
        markPerf(req, 'auth-user-unbound-ok', { userId: user.id });
        next();
    } catch (err) {
        if (err.code === 'USER_BANNED' || err.code === 'PASSWORD_CHANGE_REQUIRED') return res.status(403).json({ error: err.message, code: err.code });
        return res.status(401).json({ error: '令牌无效或已过期' });
    }
}

function optionalUserAuth(req, res, next) {
    markPerf(req, 'auth-optional-start');
    const token = getRequestAuthToken(req);
    if (!token) {
        req.user = null;
        markPerf(req, 'auth-optional-guest');
        return next();
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role === 'user') {
            req.user = validateUserTokenPayload(decoded);
            markPerf(req, 'auth-optional-user', { userId: req.user?.id || null });
        }
        else if (decoded.role === 'admin') {
            if (!isAdminCookieToken(req, token)) {
                req.user = null;
                markPerf(req, 'auth-optional-rejected-admin-bearer');
                return next();
            }
            req.admin = validateAdminTokenPayload(decoded);
            req.user = null;
            markPerf(req, 'auth-optional-admin', { adminId: req.admin?.id || null });
        }
        else {
            req.user = null;
            markPerf(req, 'auth-optional-unknown-role');
        }
        next();
    } catch (err) {
        req.user = null;
        markPerf(req, 'auth-optional-failed');
        next();
    }
}

function requireUserOrAdmin(req, res, next) {
    markPerf(req, 'auth-user-or-admin-start');
    const token = getRequestAuthToken(req);
    if (!token) {
        return res.status(401).json({ error: '请先登录后再操作' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role === 'user') {
            const user = validateUserTokenPayload(decoded);
            if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            if (!userEmailBound(user)) return rejectUnboundEmail(req, res);
            req.user = user;
            markPerf(req, 'auth-user-or-admin-user', { userId: user.id });
        } else if (decoded.role === 'admin') {
            if (!isAdminCookieToken(req, token)) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            const admin = validateAdminTokenPayload(decoded);
            if (!admin) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            req.admin = admin;
            markPerf(req, 'auth-user-or-admin-admin', { adminId: admin.id });
        } else {
            return res.status(403).json({ error: '权限不足' });
        }
        next();
    } catch (err) {
        if (err.code === 'USER_BANNED' || err.code === 'PASSWORD_CHANGE_REQUIRED') return res.status(403).json({ error: err.message, code: err.code });
        return res.status(401).json({ error: '令牌无效或已过期' });
    }
}

function requireModeration(req, res, next) {
    markPerf(req, 'auth-moderation-start');
    const token = getRequestAuthToken(req);
    if (!token) {
        return res.status(401).json({ error: '请先登录' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role === 'admin') {
            if (!isAdminCookieToken(req, token)) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            const admin = validateAdminTokenPayload(decoded);
            if (!admin) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            req.admin = admin;
            markPerf(req, 'auth-moderation-admin', { adminId: admin.id });
            return next();
        }
        if (decoded.role === 'user') {
            const user = validateUserTokenPayload(decoded);
            if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            if (!userEmailBound(user)) return rejectUnboundEmail(req, res);
            if (!isModeratorUser(user)) return res.status(403).json({ error: '权限不足' });
            req.user = user;
            markPerf(req, 'auth-moderation-user', { userId: user.id });
            return next();
        }
        return res.status(403).json({ error: '权限不足' });
    } catch (err) {
        if (err.code === 'USER_BANNED' || err.code === 'PASSWORD_CHANGE_REQUIRED') return res.status(403).json({ error: err.message, code: err.code });
        return res.status(401).json({ error: '令牌无效或已过期' });
    }
}

// ============== Operation Logging ==============
function logOperation({ userType, userId, username, action, targetType, targetId, ip, details }) {
    try {
        db.prepare(
            `INSERT INTO operation_logs (user_type, user_id, username, action, target_type, target_id, ip_address, details, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(userType || 'anonymous', userId || null, username || null, action,
              targetType || null, targetId || null, ip || null,
              details ? JSON.stringify(details) : null, new Date().toISOString());
    } catch (err) {
        console.error('Log operation error:', err);
    }
}

// Persist the exception even if a concurrent edit wins or the server restarts.
// A detail read or a migration has no submitting account.
function logSkippedOpening({ cardId, operation, actorType, actorId, reason }) {
    logOperation({
        userType: actorType || 'system', userId: actorId, action: 'card_preview_skipped',
        targetType: 'card', targetId: cardId, details: { operation, reason }
    });
}

function getModerationActor(req) {
    if (req.admin) {
        return {
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username || 'admin',
            reviewerType: 'admin'
        };
    }
    return {
        userType: 'user',
        userId: req.user.id,
        username: req.user.username,
        reviewerType: 'moderator'
    };
}

// ============== Brute Force Protection ==============
function checkBruteForce(ip, username) {
    const cutoff = new Date(Date.now() - LOGIN_WINDOW_MINUTES * 60 * 1000).toISOString();
    const attempts = db.prepare(
        `SELECT COUNT(*) as count FROM login_attempts
         WHERE ip_address = ? AND attempt_time > ? AND success = 0`
    ).get(ip, cutoff);

    if (attempts.count >= MAX_LOGIN_ATTEMPTS) {
        return { blocked: true, reason: `IP 登录尝试过多，请 ${LOCKOUT_MINUTES} 分钟后再试` };
    }

    if (username) {
        const userAttempts = db.prepare(
            `SELECT COUNT(*) as count FROM login_attempts
             WHERE username = ? AND attempt_time > ? AND success = 0`
        ).get(username, cutoff);
        if (userAttempts.count >= MAX_LOGIN_ATTEMPTS) {
            return { blocked: true, reason: `该账户登录尝试过多，请 ${LOCKOUT_MINUTES} 分钟后再试` };
        }
    }

    return { blocked: false };
}

function recordLoginAttempt(ip, username, success) {
    db.prepare(
        'INSERT INTO login_attempts (ip_address, username, attempt_time, success) VALUES (?, ?, ?, ?)'
    ).run(ip, username, new Date().toISOString(), success ? 1 : 0);
}

function touchUserLoginRate(key, now) {
    const timestamps = (userLoginRateMap.get(key) || [])
        .filter(time => now - time < USER_LOGIN_RATE_WINDOW_MS);
    timestamps.push(now);
    userLoginRateMap.set(key, timestamps);
    return timestamps.length;
}

function checkUserLoginRate(ip, username) {
    const now = Date.now();
    const safeIp = ip || 'unknown';
    const safeName = String(username || '').trim().toLowerCase();
    const ipKey = `ip:${safeIp}`;
    const nameKey = safeName ? `name:${safeName}` : '';
    const ipCount = touchUserLoginRate(ipKey, now);
    const nameCount = nameKey ? touchUserLoginRate(nameKey, now) : 0;
    if (ipCount > USER_LOGIN_RATE_MAX_PER_IP || nameCount > USER_LOGIN_RATE_MAX_PER_NAME) {
        return {
            blocked: true,
            retryAfter: Math.ceil(USER_LOGIN_RATE_WINDOW_MS / 1000),
            reason: '登录太频繁，请稍后再试'
        };
    }
    return { blocked: false };
}

setInterval(() => {
    const now = Date.now();
    for (const [key, timestamps] of userLoginRateMap) {
        const active = timestamps.filter(time => now - time < USER_LOGIN_RATE_WINDOW_MS);
        if (active.length === 0) userLoginRateMap.delete(key);
        else userLoginRateMap.set(key, active);
    }
}, 5 * 60 * 1000);

// ============== Email Helpers ==============
function normalizeEmail(email) {
    const value = String(email || '').trim().toLowerCase();
    if (!value || value.length > 254) return '';
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : '';
}

function isQqEmail(email) {
    const normalized = normalizeEmail(email);
    return Boolean(normalized && normalized.endsWith('@qq.com'));
}

function validateQqEmail(email) {
    const normalized = normalizeEmail(email);
    if (!normalized) return { ok: false, email: '', error: '请输入有效邮箱' };
    if (!isQqEmail(normalized)) return { ok: false, email: normalized, error: '目前仅支持 QQ 邮箱（@qq.com）' };
    return { ok: true, email: normalized };
}

function parseEmailList(value) {
    const seen = new Set();
    const emails = [];
    String(value || '')
        .split(/[\s,;，；]+/)
        .map(item => normalizeEmail(item))
        .filter(Boolean)
        .forEach((email) => {
            if (!seen.has(email)) {
                seen.add(email);
                emails.push(email);
            }
        });
    return emails;
}

function findInvalidEmails(value) {
    return String(value || '')
        .split(/[\s,;，；]+/)
        .map(item => item.trim())
        .filter(Boolean)
        .filter(item => !normalizeEmail(item));
}

function findNonQqEmails(value) {
    return String(value || '')
        .split(/[\s,;，；]+/)
        .map(item => normalizeEmail(item))
        .filter(Boolean)
        .filter(item => !isQqEmail(item));
}

function maskEmail(email) {
    const normalized = normalizeEmail(email);
    if (!normalized) return '';
    const [name, domain] = normalized.split('@');
    const visible = name.length <= 2 ? name[0] || '*' : `${name.slice(0, 2)}***`;
    return `${visible}@${domain}`;
}

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function buildSiteUrl(req, pathPart = '/') {
    const dbBaseUrl = getSettingValue('public_base_url');
    const configured = (dbBaseUrl || process.env.PUBLIC_BASE_URL || process.env.SITE_URL || '').trim().replace(/\/+$/, '');
    if (configured) return `${configured}${pathPart.startsWith('/') ? pathPart : `/${pathPart}`}`;
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    return `${protocol}://${host}${pathPart.startsWith('/') ? pathPart : `/${pathPart}`}`;
}

function getSettingValue(key) {
    try {
        return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || '';
    } catch {
        return '';
    }
}

function getSettingValueOrNull(key) {
    try {
        const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
        return row ? String(row.value || '') : null;
    } catch {
        return null;
    }
}

function setSettingValue(key, value) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(key, String(value || ''), new Date().toISOString());
}

function getEmailConfig() {
    return {
        apiKey: getSettingValue('resend_api_key') || RESEND_API_KEY,
        from: getSettingValue('resend_from') || RESEND_FROM
    };
}

function getTurnstileConfig() {
    return {
        siteKey: getSettingValue('turnstile_site_key') || TURNSTILE_SITE_KEY,
        secretKey: getSettingValue('turnstile_secret_key') || TURNSTILE_SECRET_KEY
    };
}

async function verifyTurnstileToken(token, remoteIp, expectedAction = 'email_code') {
    const config = getTurnstileConfig();
    if (!config.siteKey || !config.secretKey) {
        const error = new Error('安全验证尚未配置，请联系管理员');
        error.statusCode = 503;
        throw error;
    }
    if (!token || token.length > 2048) {
        const error = new Error('请先完成安全验证');
        error.statusCode = 400;
        throw error;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch(TURNSTILE_VERIFY_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                secret: config.secretKey,
                response: token,
                remoteip: remoteIp || ''
            }),
            signal: controller.signal
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success || (data.action && data.action !== expectedAction)) {
            const error = new Error('安全验证未通过或已过期，请重试');
            error.statusCode = 400;
            throw error;
        }
        return true;
    } catch (error) {
        if (error.statusCode) throw error;
        const wrapped = new Error(error.name === 'AbortError' ? '安全验证服务响应超时，请重试' : '安全验证服务暂时不可用，请重试');
        wrapped.statusCode = 503;
        throw wrapped;
    } finally {
        clearTimeout(timeout);
    }
}

function getAdminNotificationEmails() {
    return parseEmailList(getSettingValue('admin_notification_emails') || ADMIN_NOTIFICATION_EMAILS);
}

function normalizeCommentEmailBlockText(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase();
}

function normalizeDuplicateCommentText(value) {
    return String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ');
}

function hasDuplicateCommentContent({ table, itemColumn, itemId, userId, content }) {
    const normalizedContent = normalizeDuplicateCommentText(content);
    if (!normalizedContent) return false;
    const rows = db.prepare(`SELECT content FROM ${table} WHERE ${itemColumn} = ? AND user_id = ?`).all(itemId, userId);
    return rows.some(row => normalizeDuplicateCommentText(row.content) === normalizedContent);
}

function parseCommentEmailBlockWords(value) {
    return normalizeCommentEmailBlockText(value)
        .split(/[\n,;，；]+/)
        .map(item => item.trim())
        .filter(Boolean)
        .filter((item, index, array) => array.indexOf(item) === index)
        .slice(0, 200);
}

function getCommentEmailBlockWords() {
    const saved = getSettingValueOrNull('comment_email_block_words');
    const savedWords = saved === null ? [] : parseCommentEmailBlockWords(saved);
    return parseCommentEmailBlockWords([...DEFAULT_COMMENT_EMAIL_BLOCK_WORDS, ...savedWords].join('\n'));
}

function personalCommentEmailKeywords(user) {
    if (user.comment_email_keywords_custom || user.comment_email_keywords) return user.comment_email_keywords;
    return '下载\n次数';
}

function getPersonalCommentKeywords(userId) {
    if (!userId) return '';
    const row = db.prepare('SELECT comment_email_keywords, comment_email_keywords_custom FROM users WHERE id = ?').get(userId);
    return row ? personalCommentEmailKeywords(row) : '';
}

function commentWordsForViewer(userId) {
    const personal = getPersonalCommentKeywords(userId).split('\n').filter(Boolean);
    return [...new Set([...getCommentEmailBlockWords(), ...personal])];
}

function isCommentEmailBlocked(content, recipientKeywords) {
    const text = normalizeCommentEmailBlockText(content);
    return isCommentHiddenFromDisplay(content)
        || (recipientKeywords || '').split('\n').some(word => word && text.includes(word));
}

function isCommentHiddenFromDisplay(content, blockWords = getCommentEmailBlockWords()) {
    const text = normalizeCommentEmailBlockText(content);
    if (!text) return false;
    const trimmedText = text.trim();
    const compactText = trimmedText.replace(/\s+/g, '');
    return /^\d+$/.test(compactText)
        || /^[a-z]+$/.test(trimmedText)
        || /^已[\p{L}\p{N}]{0,8}下载(?:成功|完成|了)?[!！。.]*$/u.test(compactText)
        || blockWords.some(word => text.includes(normalizeCommentEmailBlockText(word)));
}

db.function('comment_is_hidden', { deterministic: true }, (content, blockWordsJson) => {
    let blockWords = [];
    try { blockWords = JSON.parse(blockWordsJson || '[]'); } catch {}
    return isCommentHiddenFromDisplay(content, blockWords) ? 1 : 0;
});

function normalizeBaseUrl(value) {
    return String(value || '').trim().replace(/\/+$/, '');
}

function getNewApiConfig() {
    return {
        baseUrl: normalizeBaseUrl(getSettingValue('newapi_base_url') || NEWAPI_BASE_URL),
        adminToken: getSettingValue('newapi_admin_token') || NEWAPI_ADMIN_TOKEN,
        adminUserId: String(getSettingValue('newapi_admin_user_id') || NEWAPI_ADMIN_USER_ID || '').trim()
    };
}

function isNewApiConfigured() {
    const config = getNewApiConfig();
    return Boolean(config.baseUrl && config.adminToken && config.adminUserId);
}

function getNewApiHeaders() {
    const config = getNewApiConfig();
    const headers = {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.adminToken}`
    };
    if (config.adminUserId) {
        headers['New-Api-User'] = config.adminUserId;
    }
    return headers;
}

async function requestNewApi(pathPart, options = {}) {
    const config = getNewApiConfig();
    if (!config.baseUrl || !config.adminToken) {
        throw new Error('STA1N API 未配置，请先在后台设置地址和管理员 Token');
    }
    if (!config.adminUserId) {
        throw new Error('STA1N API 未配置管理用户 ID，请先在后台填写管理用户 ID');
    }
    const response = await fetch(`${config.baseUrl}${pathPart}`, {
        ...options,
        headers: {
            ...getNewApiHeaders(),
            ...(options.headers || {})
        }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.success === false) {
        throw new Error(data?.message || data?.error || `STA1N API 请求失败：HTTP ${response.status}`);
    }
    return data?.data !== undefined ? data.data : data;
}

async function getNewApiUserInfo(newApiUserId) {
    return requestNewApi(`/api/user/${encodeURIComponent(newApiUserId)}`);
}

async function manageNewApiUser(payload) {
    return requestNewApi('/api/user/manage', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
}

// A STA1N account counts as the user's own when its e-mail is the one they verified here; both sides keep e-mails unique.
// The message never shows the STA1N e-mail, so typing other people's IDs reveals nothing.
function assertNewApiAccountOwner(userInfo, user) {
    if (!userEmailBound(user)) throw Object.assign(new Error('请先在论坛绑定并验证 QQ 邮箱，再绑定 STA1N API 账号'), { statusCode: 400 });
    if (normalizeEmail(userInfo?.email) !== normalizeEmail(user.email)) {
        throw Object.assign(new Error('与API后台绑定邮箱不一致，请核对或前往广场个人设置修改邮箱'), { statusCode: 400 });
    }
}

// Adds quota to (withdrawals) or takes it from (tips) the user's own STA1N account. New API may let a balance go
// below zero, so a subtraction is checked against the balance first.
async function adjustNewApiQuota(newApiUserId, quota, owner, mode = 'add') {
    const id = Number(newApiUserId);
    if (!Number.isInteger(id) || id <= 0) throw new Error('STA1N API 用户 ID 无效');
    const userInfo = await getNewApiUserInfo(newApiUserId);
    assertNewApiAccountOwner(userInfo, owner);
    const currentQuota = Number(userInfo?.quota || 0);
    if (!Number.isFinite(currentQuota)) {
        throw new Error('STA1N API 返回的用户额度无效');
    }
    if (userInfo?.status !== undefined && Number(userInfo.status) !== NEWAPI_USER_STATUS_ENABLED) {
        throw new Error('这个 STA1N API 账号当前是禁用状态，请先让管理员启用');
    }
    if (mode === 'subtract' && currentQuota < quota) {
        throw Object.assign(new Error(`STA1N 账号余额不足，当前约 ${floorToTwoDecimals(currentQuota / NEWAPI_QUOTA_PER_COOKIE).toFixed(2)}🍪`), { statusCode: 400 });
    }
    const nextQuota = mode === 'subtract' ? currentQuota - quota : currentQuota + quota;
    await manageNewApiUser({
        id,
        action: 'add_quota',
        mode,
        value: quota
    });
    const updatedUserInfo = await getNewApiUserInfo(newApiUserId).catch(() => null);
    const updatedQuota = Number(updatedUserInfo?.quota);
    return {
        userInfo,
        updatedUserInfo,
        quotaBefore: currentQuota,
        quotaAfter: Number.isFinite(updatedQuota) ? updatedQuota : nextQuota
    };
}

function maskSecret(secret) {
    const value = String(secret || '').trim();
    if (!value) return '';
    if (value.length <= 8) return '********';
    return `${value.slice(0, 4)}...${value.slice(-6)}`;
}

function isEmailConfigured() {
    const config = getEmailConfig();
    return Boolean(config.apiKey && config.from);
}

function describeFetchFailure(err) {
    if (!err) return '未知网络错误';
    const parts = [];
    if (err.name === 'AbortError') parts.push(`请求超时（${EMAIL_SEND_TIMEOUT_MS}ms）`);
    if (err.message) parts.push(err.message);
    if (err.cause?.code) parts.push(err.cause.code);
    if (err.cause?.message && err.cause.message !== err.message) parts.push(err.cause.message);
    return [...new Set(parts.filter(Boolean))].join(' / ') || '未知网络错误';
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function sendResendEmail({ to, subject, html, text }) {
    const normalizedTo = normalizeEmail(to);
    if (!normalizedTo) throw new Error('收件邮箱格式无效');
    if (!isQqEmail(normalizedTo)) throw new Error('目前仅支持 QQ 邮箱（@qq.com）');
    const config = getEmailConfig();
    if (!config.apiKey || !config.from) {
        throw new Error('邮件服务未配置，请在后台或环境变量里设置 Resend API Key 和发件邮箱');
    }
    const requestBody = JSON.stringify({
        from: config.from,
        to: [normalizedTo],
        subject,
        html,
        text
    });

    let response = null;
    let lastError = null;
    for (let attempt = 0; attempt <= EMAIL_SEND_RETRIES; attempt += 1) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), EMAIL_SEND_TIMEOUT_MS);
        try {
            response = await fetch(RESEND_EMAIL_ENDPOINT, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${config.apiKey}`
                },
                body: requestBody,
                signal: controller.signal
            });
            lastError = null;
            break;
        } catch (err) {
            lastError = err;
            if (attempt < EMAIL_SEND_RETRIES) await delay(500);
        } finally {
            clearTimeout(timeout);
        }
    }

    if (!response) {
        throw new Error(`Resend 连接失败：${describeFetchFailure(lastError)}`);
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const detail = data?.message || data?.error || data?.errors?.[0]?.extensions?.code || `HTTP ${response.status}`;
        throw new Error(`邮件发送失败：${detail}`);
    }
    return data;
}

function sendResendEmailQuietly(payload) {
    sendResendEmail(payload).catch((err) => {
        const target = payload?.to ? maskEmail(normalizeEmail(payload.to)) : '-';
        console.error(`[Email] Notification send failed (${target}):`, err.message);
    });
}

function hashEmailCode(email, purpose, code, userId) {
    return crypto.createHmac('sha256', JWT_SECRET)
        .update(`${normalizeEmail(email)}:${purpose}:${userId || ''}:${String(code || '').trim()}`)
        .digest('hex');
}

function cleanupEmailCodes() {
    try {
        db.prepare("DELETE FROM email_verification_codes WHERE expires_at < datetime('now', '-1 day') OR used_at IS NOT NULL").run();
    } catch (err) {
        console.error('Cleanup email codes error:', err);
    }
}

function createEmailCode({ email, purpose, userId, ip }) {
    const normalizedEmail = normalizeEmail(email);
    const code = String(crypto.randomInt(100000, 1000000));
    const now = new Date();
    const expiresAt = new Date(now.getTime() + EMAIL_CODE_TTL_MINUTES * 60 * 1000).toISOString();
    const codeHash = hashEmailCode(normalizedEmail, purpose, code, userId);
    db.prepare(
        `UPDATE email_verification_codes
         SET used_at = ?
         WHERE email = ? AND purpose = ? AND COALESCE(user_id, 0) = COALESCE(?, 0) AND used_at IS NULL`
    ).run(now.toISOString(), normalizedEmail, purpose, userId || null);
    db.prepare(
        `INSERT INTO email_verification_codes
         (email, purpose, user_id, code_hash, expires_at, ip_address)
         VALUES (?, ?, ?, ?, ?, ?)`
    ).run(normalizedEmail, purpose, userId || null, codeHash, expiresAt, ip || null);
    return { code, expiresAt };
}

function getEmailCodeCooldown({ email, purpose, userId }) {
    const normalizedEmail = normalizeEmail(email);
    if (!normalizedEmail || !purpose) return 0;
    const recent = db.prepare(
        `SELECT CAST(strftime('%s', 'now') - strftime('%s', created_at) AS INTEGER) AS elapsed_seconds
         FROM email_verification_codes
         WHERE email = ? AND purpose = ? AND COALESCE(user_id, 0) = COALESCE(?, 0)
           AND created_at > datetime('now', ?)
         ORDER BY created_at DESC LIMIT 1`
    ).get(normalizedEmail, purpose, userId || null, `-${EMAIL_CODE_COOLDOWN_SECONDS} seconds`);
    if (!recent) return 0;
    return Math.max(1, EMAIL_CODE_COOLDOWN_SECONDS - Number(recent.elapsed_seconds || 0));
}

function getEmailCodeIpRetryAfter(ip) {
    if (!ip) return 0;
    const thirdNewest = db.prepare(
        `SELECT CAST(strftime('%s', 'now') - strftime('%s', created_at) AS INTEGER) AS elapsed_seconds
         FROM email_verification_codes
         WHERE ip_address = ? AND created_at > datetime('now', '-1 minute')
         ORDER BY created_at DESC LIMIT 1 OFFSET ?`
    ).get(ip, EMAIL_CODE_IP_MAX_PER_WINDOW - 1);
    if (!thirdNewest) return 0;
    return Math.max(1, Math.ceil(EMAIL_CODE_IP_WINDOW_MS / 1000) - Number(thirdNewest.elapsed_seconds || 0));
}

// consume: false 只核对、不用掉（找回密码第一步先核对验证码，第二步设新密码时才真正用掉）。
// 输错照样记一次，攒满 EMAIL_CODE_MAX_ATTEMPTS 次就得重新发。
function verifyEmailCode({ email, purpose, userId, code, consume = true }) {
    const normalizedEmail = normalizeEmail(email);
    const normalizedCode = String(code || '').trim();
    if (!normalizedEmail || !/^\d{6}$/.test(normalizedCode)) {
        return { ok: false, error: '邮箱验证码不正确' };
    }

    const record = db.prepare(
        `SELECT * FROM email_verification_codes
         WHERE email = ? AND purpose = ? AND COALESCE(user_id, 0) = COALESCE(?, 0)
           AND used_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`
    ).get(normalizedEmail, purpose, userId || null, new Date().toISOString());

    if (!record) return { ok: false, error: '验证码不存在或已过期，请重新发送' };
    if (Number(record.attempts || 0) >= EMAIL_CODE_MAX_ATTEMPTS) {
        return { ok: false, error: '验证码尝试次数太多，请重新发送' };
    }

    const expected = record.code_hash;
    const actual = hashEmailCode(normalizedEmail, purpose, normalizedCode, userId);
    const match = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
    if (!match) {
        db.prepare('UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?').run(record.id);
        return { ok: false, error: '邮箱验证码不正确' };
    }

    if (consume) db.prepare('UPDATE email_verification_codes SET used_at = ? WHERE id = ?').run(new Date().toISOString(), record.id);
    return { ok: true };
}

function getAccountProfile(userId) {
    return db.prepare(`
        SELECT id, username, email, email_verified, newapi_user_id, newapi_redeemed_cookies, newapi_penalty_cookies,
               comment_email_notifications, download_credits, token_version, is_moderator, is_certified_author,
               created_at, is_banned, ban_reason, avatar_updated_at, username_changed_at,
               (newapi_retained_heat > 0 OR EXISTS (
                   SELECT 1 FROM author_tips WHERE author_user_id = users.id AND status = 'success'
               )) AS has_earnings_history
        FROM users WHERE id = ?
    `).get(userId);
}

function buildUserResponse(user) {
    return {
        id: user.id,
        username: user.username,
        email: user.email || '',
        email_verified: Number(user.email_verified || 0),
        newapi_user_id: user.newapi_user_id || '',
        has_earnings_history: Boolean(user.has_earnings_history),
        newapi_redeemed_cookies: floorToTwoDecimals(Math.max(0, Number(user.newapi_redeemed_cookies || 0))),
        newapi_penalty_cookies: floorToTwoDecimals(Math.max(0, Number(user.newapi_penalty_cookies || 0))),
        comment_email_notifications: Number(user.comment_email_notifications || 0) === 1 ? 1 : 0,
        requires_email_binding: !userEmailBound(user),
        download_credits: user.download_credits,
        created_at: user.created_at,
        avatar_updated_at: user.avatar_updated_at || null,
        username_changed_at: user.username_changed_at || null,
        is_moderator: Number(user.is_moderator || 0),
        is_certified_author: user.is_certified_author === 1,
        is_banned: user.is_banned || 0,
        ban_reason: user.ban_reason || null
    };
}

function userEmailBound(user) {
    return Boolean(user && isQqEmail(user.email) && Number(user.email_verified || 0) === 1);
}

function userCommentEmailNotificationsEnabled(user) {
    return Number(user?.comment_email_notifications || 0) === 1;
}

function rejectUnboundEmail(req, res) {
    return res.status(403).json({
        error: '请先绑定邮箱再继续使用广场',
        requires_email_binding: true
    });
}

function sendVerificationCodeEmail({ email, code, purpose }) {
    const purposeLabel = {
        register: '注册账号',
        bind: '绑定邮箱',
        reset_password: '重置密码'
    }[purpose] || '验证邮箱';
    return sendResendEmail({
        to: email,
        subject: `你的邮箱验证码：${code}`,
        html: `<p>你正在进行「${escapeHtml(purposeLabel)}」。</p><p style="font-size:24px;font-weight:700;letter-spacing:4px;">${code}</p><p>验证码 ${EMAIL_CODE_TTL_MINUTES} 分钟内有效。如果不是你本人操作，可以忽略这封邮件。</p>`,
        text: `你正在进行「${purposeLabel}」。验证码：${code}。${EMAIL_CODE_TTL_MINUTES} 分钟内有效。`
    });
}

// 退回、下架的原因和通过时的审核建议，作者都会看到，一样最多 2000 字。超了就提示，不悄悄截掉。
const REVIEW_TEXT_MAX = 2000;
const reviewTextTooLong = text => text.length > REVIEW_TEXT_MAX * 2 || [...text].length > REVIEW_TEXT_MAX;

function sendReviewResultEmail({ to, username, itemType, title, status, reason, approvalNote = '' }) {
    const approved = status === 'approved';
    const resultText = approved ? '已通过' : '未通过';
    const reasonText = reason ? `\n原因：${reason}` : '';
    const note = approved && approvalNote;
    sendResendEmailQuietly({
        to,
        subject: `你的${itemType}审核${resultText}`,
        html: `<p>${escapeHtml(username || '你好')}，你的${escapeHtml(itemType)}「${escapeHtml(title)}」审核${escapeHtml(resultText)}。</p>${reason ? `<p>原因：${escapeHtml(reason).replace(/\r?\n/g, '<br>')}</p>` : ''}`
            + (note ? `<p>审核建议：</p><blockquote>${escapeHtml(note).replace(/\r?\n/g, '<br>')}</blockquote>` : ''),
        text: `${username || '你好'}，你的${itemType}「${title}」审核${resultText}。${reasonText}`
            + (note ? `\n审核建议：\n${note}` : '')
    });
}

function sendFeaturedNotificationEmail({ to, username, itemType, title }) {
    sendResendEmailQuietly({
        to,
        subject: `恭喜，你的${itemType}被设为精选`,
        html: `<p>${escapeHtml(username || '你好')}，恭喜！你的${escapeHtml(itemType)}「${escapeHtml(title)}」已经被设为精选。</p><p>它会获得更多展示机会，感谢你的优质创作。</p>`,
        text: `${username || '你好'}，恭喜！你的${itemType}「${title}」已经被设为精选。\n它会获得更多展示机会，感谢你的优质创作。`
    });
}

function sendTipNotificationEmail({ to, username, tipperName, cookies, message }) {
    const amount = `${Number(Number(cookies).toFixed(2))}🍪`;
    const tipper = tipperName || '有人';
    sendResendEmailQuietly({
        to,
        subject: `${tipper} 打赏了你 ${amount}`,
        html: `<p>${escapeHtml(username || '你好')}，${escapeHtml(tipper)} 在万相广场打赏了你 <strong>${amount}</strong>。</p>`
            + (message ? `<p>留言：</p><blockquote style="margin:12px 0;padding:12px;border-left:4px solid #fde68a;background:#fffbeb;">${escapeHtml(message)}</blockquote>` : '')
            + '<p>打赏已计入你的可提现收益，可以在广场的「提现收益」里查看和提现。</p>',
        text: `${username || '你好'}，${tipper} 在万相广场打赏了你 ${amount}。${message ? `\n留言：${message}` : ''}\n打赏已计入你的可提现收益，可以在广场的「提现收益」里查看和提现。`
    });
}

function sendAdminReviewPendingEmail({ itemType, title, uploader, ip }) {
    const recipients = getAdminNotificationEmails();
    if (recipients.length === 0) return;
    const uploaderText = uploader || '未知用户';
    const html = `<p>有新的${escapeHtml(itemType)}进入待审核。</p><p>名称：${escapeHtml(title)}</p><p>上传者：${escapeHtml(uploaderText)}</p>${ip ? `<p>上传 IP：${escapeHtml(ip)}</p>` : ''}`;
    const text = `有新的${itemType}进入待审核。\n名称：${title}\n上传者：${uploaderText}${ip ? `\n上传 IP：${ip}` : ''}`;
    recipients.forEach((to) => {
        sendResendEmailQuietly({
            to,
            subject: `新的${itemType}待审核：${title}`,
            html,
            text
        });
    });
}

function sendCommentNotificationEmail({ to, ownerName, commenterName, itemType, title, content, recipientKeywords }) {
    const commentText = String(content || '').trim();
    if (!commentText) return;
    if (isCommentEmailBlocked(commentText, recipientKeywords)) return;
    const htmlContent = escapeHtml(commentText).replace(/\n/g, '<br>');
    sendResendEmailQuietly({
        to,
        subject: `你的${itemType}「${title}」有新评论`,
        html: `<p>${escapeHtml(ownerName || '你好')}，你的${escapeHtml(itemType)}「${escapeHtml(title)}」收到了来自 ${escapeHtml(commenterName || '用户')} 的新评论。</p><p>评论内容：</p><blockquote style="margin:12px 0;padding:12px;border-left:4px solid #dbeafe;background:#f8fafc;">${htmlContent}</blockquote>`,
        text: `${ownerName || '你好'}，你的${itemType}「${title}」收到了来自 ${commenterName || '用户'} 的新评论。\n评论内容：\n${commentText}`
    });
}

function sendCommentReplyNotificationEmail({ to, ownerName, commenterName, itemType, title, content, recipientKeywords }) {
    const commentText = String(content || '').trim();
    if (!commentText) return;
    if (isCommentEmailBlocked(commentText, recipientKeywords)) return;
    const htmlContent = escapeHtml(commentText).replace(/\n/g, '<br>');
    sendResendEmailQuietly({
        to,
        subject: `你在${itemType}「${title}」下的评论收到了回复`,
        html: `<p>${escapeHtml(ownerName || '你好')}，你在${escapeHtml(itemType)}「${escapeHtml(title)}」下的评论收到了来自 ${escapeHtml(commenterName || '用户')} 的回复。</p><p>回复内容：</p><blockquote style="margin:12px 0;padding:12px;border-left:4px solid #dbeafe;background:#f8fafc;">${htmlContent}</blockquote>`,
        text: `${ownerName || '你好'}，你在${itemType}「${title}」下的评论收到了来自 ${commenterName || '用户'} 的回复。\n回复内容：\n${commentText}`
    });
}

function sendFollowerMilestoneEmail({ to, username, count }) {
    sendResendEmailQuietly({
        to,
        subject: `你的关注者达到 ${count} 人`,
        html: `<p>${escapeHtml(username || '你好')}，恭喜！你在万相广场的关注者已经达到 <strong>${count}</strong> 人。</p><p>感谢你的创作，大家都在期待你的新作品。</p>`,
        text: `${username || '你好'}，恭喜！你在万相广场的关注者已经达到 ${count} 人。\n感谢你的创作，大家都在期待你的新作品。`
    });
}

// Follower emails go out one at a time so a popular author does not trip the mail provider's rate limit.
const followerEmailQueue = [];
let followerEmailDraining = false;
async function drainFollowerEmails() {
    if (followerEmailDraining) return;
    followerEmailDraining = true;
    while (followerEmailQueue.length) {
        const { cardId, ...payload } = followerEmailQueue.shift();
        if (cardId && !db.prepare("SELECT 1 FROM visible_card_catalog WHERE id = ? AND review_status = 'approved'").get(cardId)) continue;
        await sendResendEmail(payload).catch((err) => {
            console.error(`[Email] Follower notice failed (${maskEmail(normalizeEmail(payload.to))}):`, err.message);
        });
        await delay(FOLLOWER_EMAIL_GAP_MS);
    }
    followerEmailDraining = false;
}

// Social notifications are best-effort. A private approval note must commit with its review.
const NOTIFICATIONS_KEPT_PER_USER = 200;
function insertNotification({
    userId, type, actorUserId = null, cardId = null, templateId = null, tipId = null,
    approvalNoteId = null, listId = null
}) {
    db.prepare(
        `INSERT INTO user_notifications
            (user_id, type, actor_user_id, card_id, template_id, tip_id, approval_note_id, list_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(userId, type, actorUserId, cardId, templateId, tipId, approvalNoteId, listId, new Date().toISOString());
    db.prepare(
        `DELETE FROM user_notifications WHERE user_id = ? AND id <= (
            SELECT id FROM user_notifications WHERE user_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?
        )`
    ).run(userId, userId, NOTIFICATIONS_KEPT_PER_USER);
}

function addNotification(notification) {
    if (!notification.userId || notification.userId === notification.actorUserId) return;
    try {
        insertNotification(notification);
    } catch (err) {
        console.error('Add notification error:', err);
    }
}

// Resolve both subscriptions once, in the same transaction as the approval.
// 无收益区的卡不打扰关注作者的人，只告诉收藏了这张卡的人。
function recordCardUpdate(card, approvedAt, tellFollowers = true) {
    const favorites = db.prepare(`UPDATE card_favorites SET last_revision = ?, unread_approval = ?
        WHERE card_id = ? AND last_revision IS NOT ? AND EXISTS (
            SELECT 1 FROM users WHERE id = card_favorites.user_id AND is_banned = 0
        ) RETURNING user_id`).all(card.revision, approvedAt, card.id, card.revision);
    const isNew = !card.follow_notified_at;
    const notifyFollowers = tellFollowers && (isNew || Date.parse(approvedAt) - Date.parse(card.follow_notified_at) >= FOLLOW_UPDATE_NOTICE_INTERVAL_MS);
    if (notifyFollowers) {
        db.prepare('UPDATE character_cards SET follow_notified_at = ? WHERE id = ?').run(approvedAt, card.id);
    }
    const recipients = db.prepare(`WITH subscriptions(user_id, favorite) AS (
        SELECT follower_user_id, 0 FROM author_follows WHERE author_user_id = ? AND ?
        UNION ALL SELECT value, 1 FROM json_each(?)
    )
    SELECT u.id, u.username, u.email, u.email_verified, MAX(s.favorite) AS favorite
    FROM subscriptions s JOIN users u ON u.id = s.user_id
    WHERE u.is_banned = 0 AND u.id IS NOT ? GROUP BY u.id`)
        .all(card.uploader_user_id, Number(notifyFollowers), JSON.stringify(favorites.map(row => row.user_id)), card.uploader_user_id);

    const emails = [];
    for (const user of recipients) {
        const type = isNew && !user.favorite ? 'card_new' : 'card_update';
        addNotification({ userId: user.id, type, actorUserId: card.uploader_user_id, cardId: card.id });
        if (!userEmailBound(user)) continue;
        const subject = user.favorite ? `你收藏的角色卡「${card.name}」已更新`
            : `你关注的作者 ${card.username} ${isNew ? '上架了新角色卡' : '更新了角色卡'}「${card.name}」`;
        const message = `${user.username}，${subject}，快去万相广场看看吧。`;
        emails.push({ cardId: card.id, to: user.email, subject, html: `<p>${escapeHtml(message)}</p>`, text: message });
    }
    return emails;
}

function sendNewApiRedemptionSuccessEmail({ to, username, cookies, newApiUserId }) {
    const cookiesText = floorToTwoDecimals(cookies).toFixed(2).replace(/\.?0+$/, '');
    sendResendEmailQuietly({
        to,
        subject: `提现成功：${cookiesText}🍪`,
        html: `<p>${escapeHtml(username || '你好')}，你的提现已经成功到账。</p><p>提现数量：${escapeHtml(cookiesText)}🍪</p><p>STA1N API ID：${escapeHtml(newApiUserId || '-')}</p>`,
        text: `${username || '你好'}，你的提现已经成功到账。\n提现数量：${cookiesText}🍪\nSTA1N API ID：${newApiUserId || '-'}`
    });
}

function cardCommentCountExpr(cardAlias = 'character_cards') {
    return `(SELECT COUNT(*) FROM character_comments cmt WHERE cmt.card_id = ${cardAlias}.id)`;
}

function cardCommentHeatCountExpr(cardAlias = 'character_cards') {
    return `COALESCE((SELECT amount FROM card_comment_heat ch WHERE ch.id = ${cardAlias}.id), ${cardCommentCountExpr(cardAlias)})`;
}

function templateCommentCountExpr(templateAlias = 'ui_templates') {
    return `(SELECT COUNT(*) FROM ui_template_comments utc WHERE utc.template_id = ${templateAlias}.id)`;
}

function templateCommentHeatCountExpr(templateAlias = 'ui_templates') {
    return `COALESCE((SELECT amount FROM template_comment_heat ch WHERE ch.id = ${templateAlias}.id), ${templateCommentCountExpr(templateAlias)})`;
}

const R18_CARD = "EXISTS (SELECT 1 FROM character_card_tags rating WHERE rating.card_id = cc.id AND rating.tag_key = 'r18')";
const NON_R18_CARD = `NOT ${R18_CARD}`;
const isGuestViewer = req => !req.user && !req.admin;

// Media loads use an HttpOnly asset session because <img> requests have no bearer header.
function cardAccess(id) {
    return db.prepare(`SELECT cc.uploader_user_id, cc.review_status, v.card_id IS NOT NULL AS restricted,
        ${R18_CARD} AS is_r18 FROM character_card_catalog cc
        LEFT JOIN card_visibility v ON v.card_id = cc.id WHERE cc.id = ?`).get(id);
}

function canReadCard(req, card) {
    if (!card || (card.is_r18 && isGuestViewer(req))) return false;
    return (!card.restricted && isPublicCardStatus(card.review_status))
        || Boolean(req.admin || isModeratorUser(req.user) || (req.user && req.user.id === card.uploader_user_id));
}

function requireVisibleCard(req, res, next) {
    res.set('Cache-Control', 'private, no-store');
    const card = cardAccess(req.params.id || req.params.cardId);
    if (!canReadCard(req, card)) return res.status(404).json({ error: '卡片不存在' });
    res.locals.cardAccess = card;
    next();
}

function requireVisibleCardAsset(req, res, next) {
    const card = cardAccess(req.params.id);
    if (!card) return res.status(404).end();
    const privateMedia = card.restricted || card.is_r18 || !isPublicCardStatus(card.review_status);
    if (privateMedia && isGuestViewer(req)) {
        try {
            const claims = jwt.verify(req.cookies?.[CARD_ASSET_COOKIE], JWT_SECRET);
            if (claims.role === 'card-asset') {
                req.user = validateUserTokenPayload({ ...claims, role: 'user' });
            }
        } catch { /* Missing, expired or revoked asset session. */ }
    }
    if (!canReadCard(req, card)) return res.status(404).set('Cache-Control', 'private, no-store').end();
    // Let the browser reuse bytes via ETag only after rechecking access on the server.
    res.locals.mediaRevision = cardListCacheRevision;
    res.set('Cache-Control', privateMedia || res.locals.cardMediaCacheControl ? 'private, no-store' : 'private, no-cache');
    next();
}

function sendCardMedia(req, res, body, fileName) {
    // Disk reads, remote covers and PNG generation can finish after a takedown.
    if (res.locals.mediaRevision !== cardListCacheRevision && !canReadCard(req, cardAccess(req.params.id))) {
        return res.status(404).set('Cache-Control', 'private, no-store').end();
    }
    if (fileName) res.set('Content-Disposition', createAttachmentDisposition(fileName));
    return res.send(body);
}

const CARD_AUDIENCES = ['general', 'male', 'female'];

// Lists treat a missing or unknown audience as "every audience".
function parseCardAudience(value) {
    return CARD_AUDIENCES.includes(value) ? value : '';
}

// Author pages are addressed by the uploader's user id.
function parseAuthorId(value) {
    const id = Number.parseInt(value, 10);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const USERNAME_CHANGE_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
// Followers hear about a card once when it first goes out, then about its updates at most once a day.
const FOLLOW_UPDATE_NOTICE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FOLLOWER_EMAIL_GAP_MS = 600;
const AVATAR_MAX_BYTES = 300 * 1024;
const AVATAR_SIGNATURES = { 'image/png': '89504e47', 'image/jpeg': 'ffd8ff', 'image/webp': '52494646' };

function getAuthorFollowerCount(authorId) {
    return db.prepare('SELECT COUNT(*) AS count FROM author_follows WHERE author_user_id = ?').get(authorId).count;
}

// Avatars arrive as a small square data URL from the settings dialog; only real PNG, JPEG or WebP data is kept.
function parseAvatarImage(dataUrl) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(String(dataUrl || ''));
    if (!match) return null;
    const [, mimeType, base64] = match;
    const data = Buffer.from(base64, 'base64');
    const signature = AVATAR_SIGNATURES[mimeType];
    if (!data.length || data.length > AVATAR_MAX_BYTES) return null;
    if (data.toString('hex', 0, signature.length / 2) !== signature) return null;
    if (mimeType === 'image/webp' && data.toString('ascii', 8, 12) !== 'WEBP') return null;
    return { mimeType, data };
}

// The "following" sort keeps works whose uploader the viewer follows; nobody signed in follows anyone.
const FOLLOWED_UPLOADER_SQL = 'IN (SELECT author_user_id FROM author_follows WHERE follower_user_id = ?)';

function getRankingPeriodModifier(sortMode) {
    return { daily: '-1 day', weekly: '-7 days', monthly: '-30 days' }[sortMode] || '';
}

function cardHeatOrderExpr(cardAlias) {
    return `((IFNULL(${cardAlias}.views_count, 0) * ${VIEW_HEAT_WEIGHT}) + (IFNULL(${cardCommentHeatCountExpr(cardAlias)}, 0) * ${COMMENT_HEAT_WEIGHT}) + (IFNULL(${cardAlias}.downloads_count, 0) * ${DOWNLOAD_HEAT_WEIGHT}))`;
}

// Period boards (daily/weekly/monthly) rank on activity inside the window. The uploader's own views,
// comments, downloads and favorites do not count, and a commenter counts once per window however many
// comments they post, so replying under your own card or chatting in its thread cannot lift it.
// All-time heat (cardHeatOrderExpr / computeCardHeatFromRow) is unchanged: it is the displayed heat and
// feeds cookie rewards.
function cardPeriodHeatExpr(cardAlias, periodModifier) {
    const cutoff = `datetime('now', '${periodModifier}')`;
    const notOwner = column => `${column} IS NOT ${cardAlias}.uploader_user_id`;
    return `(
        (SELECT COUNT(*) FROM content_view_events cve
         WHERE cve.content_type = 'card' AND cve.content_id = ${cardAlias}.id AND cve.created_at >= date(${cutoff}) AND julianday(cve.created_at) >= julianday(${cutoff})
           AND ${notOwner('cve.user_id')}) * ${VIEW_HEAT_WEIGHT}
        + (SELECT COUNT(DISTINCT cmt.user_id) FROM character_comments cmt
           WHERE cmt.card_id = ${cardAlias}.id AND cmt.created_at >= date(${cutoff}) AND julianday(cmt.created_at) >= julianday(${cutoff})
             AND cmt.user_id IS NOT NULL AND ${notOwner('cmt.user_id')}) * ${COMMENT_HEAT_WEIGHT}
        + (SELECT COUNT(*) FROM card_downloads cd
           WHERE cd.card_id = ${cardAlias}.id AND cd.created_at >= date(${cutoff}) AND julianday(cd.created_at) >= julianday(${cutoff})
             AND ${notOwner('cd.user_id')}) * ${DOWNLOAD_HEAT_WEIGHT}
        + (SELECT COUNT(*) FROM card_favorite_history h
           WHERE h.card_id = ${cardAlias}.id AND h.first_at BETWEEN unixepoch(${cutoff}) AND unixepoch('now')
             AND ${notOwner('h.user_id')}
             AND EXISTS (SELECT 1 FROM card_favorites f WHERE f.user_id = h.user_id AND f.card_id = h.card_id))
          * ${RANKING_FAVORITE_WEIGHT}
    )`;
}

function templatePeriodHeatExpr(templateAlias, periodModifier) {
    const cutoff = `datetime('now', '${periodModifier}')`;
    return `(
        (SELECT COUNT(*) FROM content_view_events cve
         WHERE cve.content_type = 'ui_template' AND cve.content_id = ${templateAlias}.id AND cve.created_at >= ${cutoff}) * ${VIEW_HEAT_WEIGHT}
        + (SELECT COUNT(*) FROM ui_template_comments utc
           WHERE utc.template_id = ${templateAlias}.id AND utc.created_at >= ${cutoff}) * ${COMMENT_HEAT_WEIGHT}
        + (SELECT COUNT(*) FROM ui_template_downloads utd
           WHERE utd.template_id = ${templateAlias}.id AND utd.created_at >= ${cutoff}) * ${DOWNLOAD_HEAT_WEIGHT}
    )`;
}

function getCommentHeatCount(row) {
    return Number(row?.comment_heat_count ?? row?.comment_count ?? 0);
}

function computeContentHeatFromRow(row) {
    return Math.round(
        (row.views_count || 0) * VIEW_HEAT_WEIGHT
        + getCommentHeatCount(row) * COMMENT_HEAT_WEIGHT
        + (row.downloads_count || 0) * DOWNLOAD_HEAT_WEIGHT
    );
}

function computeCardHeatFromRow(row) {
    return computeContentHeatFromRow(row);
}

function computeTemplateHeatFromRow(row) {
    return computeContentHeatFromRow(row);
}

const CARD_LIST_CACHE_TTL_MS = Math.max(1000, parseInt(process.env.CARD_LIST_CACHE_TTL_MS || '15000', 10) || 15000);
const CARD_LIST_CACHE_MAX_ENTRIES = Math.max(3, parseInt(process.env.CARD_LIST_CACHE_MAX_ENTRIES || '256', 10) || 256);
const cardListCache = new Map();
let cardListCacheRevision = 1;
let visibilityRevision = 0;
// Re-read once if a visibility change crossed an asynchronous query. Repeated
// changes must not turn a single request into an unlimited number of reads.
function retryVisibilityRead(req, res, handler, next) {
    if (res.locals.visibilityRetried) return res.status(409).json({ error: '作品列表已变化，请刷新重试' });
    res.locals.visibilityRetried = true;
    return handler(req, res, next);
}

function visibilityChanged(reason) {
    visibilityRevision++;
    clearCardListCache(reason);
}
let recommendationRevision = 1;

function extractCardTags(creatorNotes) {
    const tags = [];
    const pattern = /#([^#\s]+)/g;
    let match;
    while ((match = pattern.exec(String(creatorNotes || ''))) !== null) tags.push(match[1]);
    return tags;
}

const replaceCardTags = db.transaction((cardId, creatorNotes) => {
    db.prepare('DELETE FROM character_card_tags WHERE card_id = ?').run(cardId);
    const insert = db.prepare('INSERT OR IGNORE INTO character_card_tags (card_id, tag, tag_key) VALUES (?, ?, ?)');
    for (const tag of extractCardTags(creatorNotes)) insert.run(cardId, tag, tag.toLowerCase());
});

function syncCardTags(cardId, creatorNotes) {
    replaceCardTags(cardId, creatorNotes);
}

function syncCardDiscovery(id, data, name, description, notes, meatExcluded = false) {
    const { genre, adult_chars, effective_chars } = computeCardDiscovery(data, name, description, notes);
    db.prepare(`INSERT INTO card_discovery (card_id, genre, adult_chars, effective_chars, meat_excluded)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET
        genre = excluded.genre, adult_chars = excluded.adult_chars, effective_chars = excluded.effective_chars,
        meat_excluded = excluded.meat_excluded`)
        .run(id, genre || null, adult_chars ?? null, effective_chars ?? null, meatExcluded ? 1 : 0);
}

db.function('card_guess_genre', { deterministic: true }, guessGenre);
const DISCOVERY_JOIN = 'LEFT JOIN card_discovery cd ON cd.card_id = cc.id';

function parseDiscoveryList(raw, valid) {
    if (raw === undefined) return [];
    if (typeof raw !== 'string') return null;
    try {
        const values = JSON.parse(raw);
        return Array.isArray(values) && values.every(valid) ? values : null;
    } catch { return null; }
}

function readDiscoveryFilter(query) {
    const blocked = parseDiscoveryList(query.blocked, tag => typeof tag === 'string');
    const ids = parseDiscoveryList(query.blocked_authors, id => Number.isSafeInteger(id) && id > 0);
    const words = parseDiscoveryList(query.blocked_titles, word => typeof word === 'string');
    if (!blocked || !ids || !words) return null;
    const authors = [...new Set(ids)].sort((a, b) => a - b);
    const titles = [...new Set(words.map(word => word.trim()).filter(Boolean))].sort();
    const genre = String(query.genre || '').trim();
    const tags = new Set(blocked.map(tag => tag.trim().replace(/^#/, '').toLowerCase()).filter(Boolean));
    const conditions = [];
    const params = [];
    if (query.sort === 'draw' && genre === '其他') {
        conditions.push(`COALESCE(NULLIF(${catalogGenreSql}, ''), '其他') = '其他'`);
    } else if (genre) {
        conditions.push(`${catalogGenreSql} = ?`);
        params.push(genre);
    }
    // Ignore the retired category switch, including preferences sent by older clients.
    tags.delete('肉卡');
    const tagList = [...tags].sort();
    if (tagList.length) {
        conditions.push(`NOT EXISTS (SELECT 1 FROM character_card_tags blocked_tag
            WHERE blocked_tag.card_id = cc.id AND blocked_tag.tag_key IN (SELECT value FROM json_each(?)))`);
        params.push(JSON.stringify(tagList));
    }
    if (authors.length) {
        conditions.push('(cc.uploader_user_id IS NULL OR cc.uploader_user_id NOT IN (SELECT value FROM json_each(?)))');
        params.push(JSON.stringify(authors));
    }
    if (titles.length) {
        conditions.push('NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(cc.name), lower(value)) > 0)');
        params.push(JSON.stringify(titles));
    }
    return { conditions, params, cacheSuffix: JSON.stringify([genre, tagList, authors, titles]) };
}

// 按卡里的内容筛：books 是世界书条数「最少-最多」，两头都可以空着；ui=1 带变量 UI，ui=0 不带。
// 写得不对就当没选。返回值写进缓存键，等价的写法共用一份。
function applyContentFilter(query, discovery) {
    const { conditions, params } = discovery;
    const range = /^(\d{0,6})-(\d{0,6})$/.exec(String(query.books ?? ''));
    let min = Number(range?.[1] || 0), max = range?.[2] ? Number(range[2]) : null;
    if (max !== null && min > max) [min, max] = [max, min];
    if (min > 0) { conditions.push('COALESCE(cc.worldbook_entry_count, 0) >= ?'); params.push(min); }
    if (max !== null) { conditions.push('COALESCE(cc.worldbook_entry_count, 0) <= ?'); params.push(max); }
    const ui = query.ui === '1' || query.ui === '0' ? query.ui : '';
    if (ui) conditions.push('COALESCE(cc.has_ui_templates, 0) = ' + ui);
    discovery.byContent = min > 0 || max !== null || Boolean(ui);
    return [min, max, ui];
}

// 频道数量和作品列表必须使用同一组可见条件。旧工作台只传单个 audience。
function readCatalogFilter(req) {
    const discovery = readDiscoveryFilter(req.query);
    if (!discovery) return null;
    const { conditions, params } = discovery;
    const requested = typeof req.query.audiences === 'string'
        ? req.query.audiences.split(',').map(value => value.trim())
        : [req.query.audience];
    // 固定顺序并去重，全选和不传共用同一个缓存。
    const selected = CARD_AUDIENCES.filter(value => requested.includes(value));
    const audiences = selected.length === CARD_AUDIENCES.length ? [] : selected;
    if (audiences.length) {
        conditions.push(`cc.audience IN (${audiences.map(() => '?').join(',')})`);
        params.push(...audiences);
    }
    const excludeR18 = isGuestViewer(req) || req.query.exclude_r18 === '1';
    const onlyR18 = req.query.only_r18 === '1';
    if (onlyR18 && excludeR18) conditions.push('0');
    else if (onlyR18) conditions.push(R18_CARD);
    else if (excludeR18) conditions.push(NON_R18_CARD);
    const content = applyContentFilter(req.query, discovery);
    discovery.cacheSuffix = JSON.stringify([discovery.cacheSuffix, audiences, excludeR18, onlyR18, ...content]);
    return discovery;
}

// 抽卡先取可抽的 ID，再按同一条件复核本次抽到的作品。两次都只查公开目录。
function applyDrawFilter(query, discovery) {
    const tags = parseDiscoveryList(query.draw_tags, t => typeof t === 'string');
    const picks = parseDiscoveryList(query.draw_ids, id => typeof id === 'string' && id.length > 0);
    if (!tags || !picks || picks.length > 10 || (query.ids_only !== '1' && !picks.length)) return false;
    const keys = [...new Set(tags.map(t => t.trim().replace(/^[#＃]+/, '').toLowerCase()).filter(Boolean))];
    const { conditions, params } = discovery;
    conditions.push("cc.review_status = 'approved'");
    if (keys.length) {
        // character_card_tags 的主键是 (card_id, tag_key)，命中多个标签也只返回一张。
        const matches = 'FROM character_card_tags t WHERE t.card_id = cc.id AND t.tag_key IN (SELECT value FROM json_each(?))';
        params.push(JSON.stringify(keys));
        if (query.draw_all === '1') {
            conditions.push(`(SELECT COUNT(*) ${matches}) = ?`);
            params.push(keys.length);
        } else conditions.push(`EXISTS (SELECT 1 ${matches})`);
    }
    if (picks.length) {
        conditions.push('cc.id IN (SELECT value FROM json_each(?))');
        params.push(JSON.stringify(picks));
    }
    return true;
}

function getCardListCacheKey(req, sortMode, zone, representation = 'full') {
    if (req.admin) return `admin:${req.admin.id}:${zone}:${sortMode}:${representation}`;
    if (isModeratorUser(req.user)) return `moderator:${req.user.id}:${zone}:${sortMode}:${representation}`;
    if (req.user) return `user:${req.user.id}:${zone}:${sortMode}:${representation}`;
    return `guest:${zone}:${sortMode}:${representation}`;
}

function hasRequestEtag(req, etag) {
    return String(req.headers['if-none-match'] || '')
        .split(',')
        .map(value => value.trim())
        .includes(etag);
}

function getFreshCardListCache(key) {
    const cached = cardListCache.get(key);
    if (!cached) return null;
    if (cached.revision !== cardListCacheRevision || Date.now() - cached.createdAt > CARD_LIST_CACHE_TTL_MS) {
        cardListCache.delete(key);
        return null;
    }
    cardListCache.delete(key);
    cardListCache.set(key, cached);
    return cached;
}

// A null key builds the response without keeping it.
function setCardListCache(key, cards, totalCount = cards.length) {
    while (key && cardListCache.size >= CARD_LIST_CACHE_MAX_ENTRIES) {
        const firstKey = cardListCache.keys().next().value;
        cardListCache.delete(firstKey);
    }
    const body = JSON.stringify(cards);
    const gzipBody = zlib.gzipSync(body, { level: 6 });
    const etagHash = crypto.createHash('sha1').update(`${key}:${cardListCacheRevision}:${body}`).digest('hex').slice(0, 16);
    const cached = {
        body,
        gzipBody,
        etag: `"cards-${cardListCacheRevision}-${etagHash}"`,
        totalCount,
        revision: cardListCacheRevision,
        createdAt: Date.now()
    };
    if (key) cardListCache.set(key, cached);
    return cached;
}

function sendCardListCache(req, res, cached) {
    res.set('ETag', cached.etag);
    if (cached.totalCount !== null) res.set('X-Total-Count', String(cached.totalCount));
    res.set('Cache-Control', 'private, max-age=0, must-revalidate');
    res.vary('Accept-Encoding');
    res.type('application/json');

    if (hasRequestEtag(req, cached.etag)) {
        markPerf(req, 'cards-cache-not-modified');
        return res.status(304).end();
    }

    const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
    if (acceptsGzip && cached.gzipBody) {
        res.set('Content-Encoding', 'gzip');
        res.set('Content-Length', cached.gzipBody.length);
        markPerf(req, 'cards-response-gzip', { bytes: cached.gzipBody.length });
        return res.end(cached.gzipBody);
    }

    res.set('Content-Length', Buffer.byteLength(cached.body, 'utf8'));
    markPerf(req, 'cards-response-json', { bytes: cached.body.length });
    return res.send(cached.body);
}

function clearCardListCache(reason = '', invalidateRecommendations = true) {
    if (invalidateRecommendations) recommendationRevision++;
    cardListCacheRevision += 1;
    cardListCache.clear();
    if (reason) console.info(`[CardsCache] cleared reason=${reason} revision=${cardListCacheRevision}`);
}

function floorToTwoDecimals(value) {
    const number = Number(value || 0);
    if (!Number.isFinite(number)) return 0;
    return Math.floor(number * 100 + 1e-8) / 100;
}

function parseCookieAmount(value) {
    const raw = String(value ?? '').trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) return null;
    const amount = Number(raw);
    if (!Number.isFinite(amount)) return null;
    return floorToTwoDecimals(amount);
}

function recordAccountViewHeat(req, contentType, contentId) {
    const userId = req.user?.id;
    if (!userId) return { counted: false, limited: false, reason: 'login_required' };

    const now = new Date().toISOString();
    const recordViewEvent = () => db.prepare(
        'INSERT INTO content_view_events (content_type, content_id, user_id, created_at) VALUES (?, ?, ?, ?)'
    ).run(contentType, String(contentId), userId, now);
    const windowModifier = `-${VIEW_HEAT_ACCOUNT_WINDOW_HOURS} hours`;
    const row = db.prepare(
        `SELECT id, view_count,
                CASE WHEN datetime(window_started_at) <= datetime('now', ?) THEN 1 ELSE 0 END AS expired
         FROM account_view_limits
         WHERE content_type = ? AND content_id = ? AND user_id = ?`
    ).get(windowModifier, contentType, String(contentId), userId);

    if (!row) {
        db.prepare(
            `INSERT INTO account_view_limits (content_type, content_id, user_id, view_count, window_started_at, last_view_at)
             VALUES (?, ?, ?, 1, ?, ?)`
        ).run(contentType, String(contentId), userId, now, now);
        recordViewEvent();
        return { counted: true, limited: false };
    }

    if (Number(row.expired || 0) === 1) {
        db.prepare(
            `UPDATE account_view_limits
             SET view_count = 1, window_started_at = ?, last_view_at = ?
             WHERE id = ?`
        ).run(now, now, row.id);
        recordViewEvent();
        return { counted: true, limited: false };
    }

    if (Number(row.view_count || 0) >= VIEW_HEAT_ACCOUNT_MAX_PER_ITEM) {
        db.prepare('UPDATE account_view_limits SET last_view_at = ? WHERE id = ?').run(now, row.id);
        return { counted: false, limited: true };
    }

    db.prepare(
        `UPDATE account_view_limits
         SET view_count = view_count + 1, last_view_at = ?
         WHERE id = ?`
    ).run(now, row.id);
    recordViewEvent();
    return { counted: true, limited: false };
}

function makeNewApiRewardStats(user, cardHeat = 0, templateHeat = 0) {
    const retainedHeat = Math.max(0, Number(user?.newapi_retained_heat ?? user?.retained_heat ?? 0));
    const totalHeat = cardHeat + templateHeat + retainedHeat;
    const heatCookies = floorToTwoDecimals(totalHeat / NEWAPI_HEAT_PER_COOKIE);
    const tipCookies = floorToTwoDecimals(Math.max(0, Number(user?.tip_cookies ?? 0)));
    const totalCookies = floorToTwoDecimals(heatCookies + tipCookies);
    const redeemedCookies = floorToTwoDecimals(Math.max(0, Number(user?.newapi_redeemed_cookies ?? user?.redeemed_cookies ?? 0)));
    const penaltyCookies = floorToTwoDecimals(Math.max(0, Number(user?.newapi_penalty_cookies ?? user?.penalty_cookies ?? 0)));
    const availableCookies = floorToTwoDecimals(totalCookies - redeemedCookies - penaltyCookies);
    // Withdrawals and penalties use up the heat part first, so whatever is left of the tips stays visible as such.
    const availableTipCookies = floorToTwoDecimals(Math.min(tipCookies, Math.max(0, availableCookies)));
    return {
        newapi_user_id: user?.newapi_user_id || '',
        card_heat: cardHeat,
        template_heat: templateHeat,
        retained_heat: retainedHeat,
        total_heat: totalHeat,
        heat_cookies: heatCookies,
        tip_cookies: tipCookies,
        available_tip_cookies: availableTipCookies,
        available_heat_cookies: floorToTwoDecimals(Math.max(0, availableCookies) - availableTipCookies),
        total_cookies: totalCookies,
        redeemed_cookies: redeemedCookies,
        penalty_cookies: penaltyCookies,
        available_cookies: availableCookies,
        available_quota: Math.round(availableCookies * NEWAPI_QUOTA_PER_COOKIE),
        heat_per_cookie: NEWAPI_HEAT_PER_COOKIE,
        quota_per_cookie: NEWAPI_QUOTA_PER_COOKIE,
        min_redeem_cookies: 1,
        newapi_configured: isNewApiConfigured()
    };
}

function getUsersNewApiRewardStatsMap(userIds) {
    const ids = [...new Set(
        (userIds || [])
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
    )];
    const statsByUser = new Map();
    if (!ids.length) return statsByUser;

    const placeholders = ids.map(() => '?').join(',');
    const users = db.prepare(
        `SELECT id, newapi_user_id, newapi_redeemed_cookies, newapi_penalty_cookies, newapi_retained_heat
         FROM users
         WHERE id IN (${placeholders})`
    ).all(...ids);

    for (const id of ids) {
        statsByUser.set(id, makeNewApiRewardStats({ id }, 0, 0));
    }
    const tipCookiesByUser = new Map(db.prepare(
        `SELECT author_user_id AS user_id, SUM(cookies) AS cookies
         FROM author_tips
         WHERE status = 'success' AND author_user_id IN (${placeholders})
         GROUP BY author_user_id`
    ).all(...ids).map(row => [Number(row.user_id), row.cookies]));
    for (const user of users) {
        statsByUser.set(Number(user.id), makeNewApiRewardStats({ ...user, tip_cookies: tipCookiesByUser.get(Number(user.id)) }, 0, 0));
    }

    const cardRows = db.prepare(
        `SELECT uploader_user_id AS user_id, views_count, downloads_count,
                ${cardCommentHeatCountExpr('character_cards')} AS comment_heat_count
         FROM character_cards
         WHERE uploader_user_id IN (${placeholders}) AND review_status = 'approved'`
    ).all(...ids);
    for (const row of cardRows) {
        const id = Number(row.user_id);
        const current = statsByUser.get(id) || makeNewApiRewardStats({ id }, 0, 0);
        statsByUser.set(id, makeNewApiRewardStats(current, current.card_heat + computeCardHeatFromRow(row), current.template_heat));
    }

    const templateRows = db.prepare(
        `SELECT uploader_user_id AS user_id, views_count, downloads_count,
                ${templateCommentHeatCountExpr('ui_templates')} AS comment_heat_count
         FROM ui_templates
         WHERE uploader_user_id IN (${placeholders}) AND review_status = 'approved'`
    ).all(...ids);
    for (const row of templateRows) {
        const id = Number(row.user_id);
        const current = statsByUser.get(id) || makeNewApiRewardStats({ id }, 0, 0);
        statsByUser.set(id, makeNewApiRewardStats(current, current.card_heat, current.template_heat + computeTemplateHeatFromRow(row)));
    }

    return statsByUser;
}

function getUserNewApiRewardStats(userId) {
    return getUsersNewApiRewardStatsMap([userId]).get(Number(userId)) || makeNewApiRewardStats(null, 0, 0);
}

// Deleting approved work, whoever does it, keeps the heat it earned on its author's account.
function retainDeletedContentHeat(row) {
    if (!row?.uploader_user_id || row.review_status !== 'approved') return 0;
    const heat = computeContentHeatFromRow(row);
    if (heat > 0) {
        db.prepare('UPDATE users SET newapi_retained_heat = IFNULL(newapi_retained_heat, 0) + ? WHERE id = ?').run(heat, row.uploader_user_id);
    }
    return heat;
}

function maybeSendCardHeatMilestoneEmail(cardId, req) {
    try {
        const row = db.prepare(
            `SELECT cc.id, cc.name, cc.views_count, cc.downloads_count, cc.heat_email_milestone,
                    u.username, u.email, u.email_verified,
                    ${cardCommentHeatCountExpr('cc')} AS comment_heat_count
             FROM character_cards cc
             LEFT JOIN users u ON cc.uploader_user_id = u.id
             WHERE cc.id = ?`
        ).get(cardId);
        if (!row || !userEmailBound(row)) return;

        const heat = computeCardHeatFromRow(row);
        const nextMilestone = Math.floor(heat / HEAT_EMAIL_STEP) * HEAT_EMAIL_STEP;
        const lastMilestone = Number(row.heat_email_milestone || 0);
        if (nextMilestone < HEAT_EMAIL_STEP || nextMilestone <= lastMilestone) return;

        const updated = db.prepare(
            'UPDATE character_cards SET heat_email_milestone = ? WHERE id = ? AND IFNULL(heat_email_milestone, 0) < ?'
        ).run(nextMilestone, cardId, nextMilestone);
        if (updated.changes === 0) return;

        sendResendEmailQuietly({
            to: row.email,
            subject: `你的角色卡热度达到 ${nextMilestone}`,
            html: `<p>${escapeHtml(row.username)}，你的角色卡「${escapeHtml(row.name)}」热度已经达到 ${nextMilestone}。</p><p>当前热度：${heat}</p>`,
            text: `${row.username}，你的角色卡「${row.name}」热度已经达到 ${nextMilestone}。\n当前热度：${heat}`
        });
    } catch (err) {
        console.error('[Email] Heat milestone check failed:', err.message);
    }
}

// ============== Auth Routes ==============
app.post('/api/auth/login', (req, res) => {
    const { password } = req.body;
    if (!password) {
        return res.status(400).json({ error: '请输入管理员密码' });
    }

    const ip = getRequestIp(req);
    const username = 'admin';

    // Brute force protection for admin login
    const bruteCheck = checkBruteForce(ip, username);
    if (bruteCheck.blocked) {
        return res.status(429).json({ error: bruteCheck.reason });
    }

    if (!validateAdminPassword(password)) {
        recordLoginAttempt(ip, username, false);
        return res.status(401).json({ error: '管理员密码错误' });
    }

    const user = db.prepare('SELECT id, username, token_version FROM admin_users ORDER BY id LIMIT 1').get();
    if (!user) {
        return res.status(500).json({ error: '管理员账号未初始化' });
    }

    // Success
    recordLoginAttempt(ip, username, true);
    db.prepare('UPDATE admin_users SET last_login = ? WHERE id = ?').run(new Date().toISOString(), user.id);
    logOperation({ userType: 'admin', userId: user.id, username: user.username, action: 'admin_login', targetType: 'user', targetId: String(user.id), ip, details: { role: 'admin' } });

    const token = generateAdminToken(user);
    setAdminAuthCookie(res, token);
    res.json({ user: { id: user.id, username: user.username } });
});

app.get('/api/auth/me', authenticateAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ user: req.admin });
});

app.post('/api/auth/logout', (req, res) => {
    clearAdminAuthCookie(res);
    res.json({ success: true });
});

// ============== User Registration & Login ==============
app.post('/api/email/send-code', guardAsync(async (req, res) => {
    try {
        cleanupEmailCodes();
        const purpose = String(req.body.purpose || '').trim();
        const emailCheck = validateQqEmail(req.body.email);
        const email = emailCheck.email;
        const turnstileToken = String(req.body.turnstileToken || '').trim();
        if (!['register', 'bind', 'reset_password'].includes(purpose)) {
            return res.status(400).json({ error: '验证码用途无效' });
        }
        if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error });

        let userId = null;
        if (purpose === 'register') {
            const existingEmail = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email);
            if (existingEmail) return res.status(409).json({ error: '这个邮箱已经注册过了' });

            const username = String(req.body.username || '').trim();
            if (username) {
                const existingUsername = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
                if (existingUsername) return res.status(409).json({ error: '用户名已存在' });
            }
        } else if (purpose === 'bind') {
            const authHeader = req.headers.authorization;
            if (!authHeader || !authHeader.startsWith('Bearer ')) {
                return res.status(401).json({ error: '请先登录' });
            }
            const decoded = jwt.verify(authHeader.split(' ')[1], JWT_SECRET);
            const user = validateUserTokenPayload(decoded, { allowPasswordChange: true });
            if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
            if (user.must_change_password && user.email_verified && user.email) {
                return res.status(403).json({ error: '为了广场安全，请先用已绑定的邮箱更换新密码', code: 'PASSWORD_CHANGE_REQUIRED' });
            }
            const existingEmail = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?').get(email, user.id);
            if (existingEmail) return res.status(409).json({ error: '这个邮箱已经被其他账号绑定' });
            userId = user.id;
        } else if (purpose === 'reset_password') {
            const user = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND email_verified = 1').get(email);
            if (!user) return res.status(404).json({ error: '没有找到绑定这个邮箱的账号' });
            userId = user.id;
        }

        const cooldown = getEmailCodeCooldown({ email, purpose, userId });
        if (cooldown > 0) {
            return res.status(429).json({
                error: `请 ${cooldown} 秒后再发送验证码`,
                cooldown_seconds: cooldown
            });
        }

        const requestIp = getRequestIp(req);
        const ipRetryAfter = getEmailCodeIpRetryAfter(requestIp);
        if (ipRetryAfter > 0) {
            return res.status(429).json({
                error: `这个网络发送邮件太频繁，请 ${ipRetryAfter} 秒后再试`,
                retry_after_seconds: ipRetryAfter
            });
        }

        await verifyTurnstileToken(turnstileToken, requestIp);

        const { code } = createEmailCode({ email, purpose, userId, ip: requestIp });
        await sendVerificationCodeEmail({ email, code, purpose });
        res.json({
            success: true,
            message: `验证码已发送到 ${maskEmail(email)}，${EMAIL_CODE_TTL_MINUTES} 分钟内有效`,
            cooldown_seconds: EMAIL_CODE_COOLDOWN_SECONDS
        });
    } catch (err) {
        console.error('Send email code error:', err);
        res.status(err.statusCode || 500).json({ error: err.message || '发送验证码失败' });
    }
}));

app.post('/api/user/register', guardAsync(async (req, res) => {
    try {
        const { username, password, emailCode } = req.body;
        const emailCheck = validateQqEmail(req.body.email);
        const email = emailCheck.email;

        if (!username || !password || !email) {
            return res.status(400).json({ error: '请输入用户名、邮箱和密码' });
        }
        if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error });
        const normalizedUsername = String(username || '').trim();
        if (normalizedUsername.length < 2 || normalizedUsername.length > 20) {
            return res.status(400).json({ error: '用户名长度需为2-20个字符' });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: '密码长度至少6个字符' });
        }

        const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(normalizedUsername);
        if (existing) {
            return res.status(409).json({ error: '用户名已存在' });
        }
        const existingEmail = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE').get(email);
        if (existingEmail) {
            return res.status(409).json({ error: '这个邮箱已经注册过了' });
        }

        const codeCheck = verifyEmailCode({ email, purpose: 'register', userId: null, code: emailCode });
        if (!codeCheck.ok) return res.status(400).json({ error: codeCheck.error });

        const hash = await bcrypt.hash(password, 12);
        const now = new Date().toISOString();
        const result = db.prepare(
            'INSERT INTO users (username, email, email_verified, password_hash, download_credits, comment_email_notifications, last_login) VALUES (?, ?, 1, ?, ?, 1, ?)'
        ).run(normalizedUsername, email, hash, REGISTRATION_DOWNLOAD_CREDITS, now);

        const user = getAccountProfile(result.lastInsertRowid);
        logOperation({ userType: 'user', userId: user.id, username: user.username, action: 'register', targetType: 'user', targetId: String(user.id), ip: getRequestIp(req) });
        const token = generateUserToken(user, res);
        res.json({ token, user: buildUserResponse(user) });
    } catch (err) {
        console.error('Register error:', err);
        res.status(500).json({ error: '注册失败' });
    }
}));

// Either the username or the verified email logs in; a username that looks like an email wins.
function findUserForLogin(username) {
    return db.prepare('SELECT * FROM users WHERE username = ?').get(username)
        || (String(username).includes('@')
            ? db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND email_verified = 1').get(normalizeEmail(username))
            : null);
}

app.post('/api/user/login', guardAsync(async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) {
        return res.status(400).json({ error: '请输入用户名或邮箱和密码' });
    }

    const ip = getRequestIp(req);
    const loginRate = checkUserLoginRate(ip, username);
    if (loginRate.blocked) {
        res.set('Retry-After', String(loginRate.retryAfter));
        return res.status(429).json({ error: loginRate.reason });
    }

    const user = findUserForLogin(username);
    if (!user) {
        return res.status(401).json({ error: '账号或密码错误' });
    }
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
        return res.status(401).json({ error: '账号或密码错误' });
    }
    // 密码对了才告诉原因，也才在这个浏览器留记号；只知道用户名的人看不到。
    if (user.is_banned) return refuseBanned(res, user);

    db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(new Date().toISOString(), user.id);
    logOperation({ userType: 'user', userId: user.id, username: user.username, action: 'login', targetType: 'user', targetId: String(user.id), ip });

    const token = generateUserToken(user, res);
    res.json({ 
        token, 
        user: buildUserResponse(user),
        ...(user.must_change_password ? { must_change_password: true } : {})
    });
}));

app.get('/api/user/me', authenticateUserAllowUnbound, (req, res) => {
    setCardAssetCookie(res, getBearerToken(req));
    res.set('Cache-Control', 'no-store');
    markPerf(req, 'user-me-start', { userId: req.user.id });
    const user = getAccountProfile(req.user.id);
    markPerf(req, 'user-me-db-read', { found: Boolean(user) });
    if (!user) return res.status(404).json({ error: '用户不存在' });
    res.json({ user: buildUserResponse(user) });
    markPerf(req, 'user-me-response-json');
});

// Only the signed-in user's own counts. The plaza needs neither full drafts nor a page of 100 works.
app.get('/api/user/work-summary', authenticateUserAllowUnbound, guardAsync(async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const id = req.user.id;
        const counts = await sqliteReadPool.fastGet(`
            SELECT COUNT(*) AS card_count,
                   COUNT(CASE WHEN cc.review_status = 'pending' OR r.status = 'pending' THEN 1 END) AS waiting,
                   COUNT(CASE WHEN cc.review_status <> 'pending' AND
                       ((cc.review_status = 'rejected' AND COALESCE(cc.rejection_reason, '') NOT LIKE '无审核区已关闭%') OR r.status = 'rejected') AND
                       COALESCE(r.status, '') <> 'pending' THEN 1 END) AS returned,
                   (SELECT COUNT(*) FROM ui_templates WHERE uploader_user_id = ? AND review_status = 'approved') AS template_count
            FROM character_card_catalog cc
            LEFT JOIN card_visibility v ON v.card_id = cc.id
            LEFT JOIN card_revisions r INDEXED BY idx_card_revisions_summary
                ON r.card_id = cc.id AND v.moderation_state IS NULL
            WHERE cc.uploader_user_id = ?`, [id, id]);
        res.json({ id, ...counts });
    } catch (err) { next(err); }
}));

const authorQuestions = [
    {
        id: 'attribution', topic: '开源与署名',
        prompt: '参考了别人的技术或世界书骨架，投稿时要注明什么？',
        options: ['参考的作者和作品', '只写自己的名字'],
        answer: 0, hint: '广场鼓励开源交流，请写清参考了谁的哪部作品。搬运他人作品还需获得授权。'
    },
    {
        id: 'story', topic: '角色卡与小说',
        prompt: '只有小说正文、玩家只能按章阅读的作品，可以当作角色卡投稿吗？',
        options: ['可以', '不可以'],
        answer: 1, hint: '角色卡可以有完整剧情，也要给玩家留下参与的空间，让角色或世界回应玩家的行动。'
    },
    {
        id: 'worldbook', topic: '世界书关键词',
        prompt: '生成回复前，系统会在哪里查找世界书的关键词？',
        options: ['角色卡的标题和简介里', '最近的聊天消息里'],
        answer: 1, hint: '关键词是条目的触发词。系统会在设定的扫描范围内，查找玩家和角色说过的话。'
    },
    {
        id: 'recursion', topic: '条目触发',
        prompt: '一个世界书条目的正文，能在同一轮里触发其他条目吗？',
        options: ['能', '不能'],
        answer: 1, hint: 'RP-Hub 没有递归触发。同一轮里，每个关键词条目都单独匹配聊天内容。'
    },
    {
        id: 'status_ui', topic: '正则 UI 和变量 UI',
        prompt: '正则 UI 和变量 UI 都能做角色状态栏吗？',
        options: ['都能', '只有变量 UI 能'],
        answer: 0, hint: '显示正则可以把消息里匹配到的文字排成状态栏。变量 UI 可以读取已记录的变量值来显示。'
    },
    {
        id: 'ui_snapshot', topic: '面板快照',
        prompt: '为什么每楼的变量面板要尽量精简？',
        options: ['每楼都要把当时的面板存进聊天记录', '面板的大小决定了世界书能触发多少条'],
        answer: 0, hint: '回复上下方的变量面板会随该楼保存快照。每楼的内容越多，长聊后的存档就越大。'
    }
];

app.get('/api/user/author-certification', authenticateUser, (req, res) => {
    const certified = req.user.is_certified_author;
    const questions = certified ? [] : authorQuestions.map(({ id, topic, prompt, options, hint }) => ({ id, topic, prompt, options, hint }));
    res.set('Cache-Control', 'no-store').json({ certified, questions });
});

app.post('/api/user/author-certification', authenticateUser, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const answers = req.body?.answers;
    const results = authorQuestions.map(({ id, answer }) => ({ id, correct: answers?.[id] === answer, correctAnswer: answer }));
    const incorrect = results.filter(result => !result.correct).map(result => result.id);
    if (incorrect.length) {
        return res.status(422).json({ certified: !!req.user.is_certified_author, error: '请修改错题后再次提交。', incorrect, results });
    }
    db.prepare('UPDATE users SET is_certified_author = 1 WHERE id = ? AND is_certified_author = 0').run(req.user.id);
    res.json({ certified: true, results });
});

app.post('/api/user/logout', (req, res) => {
    res.clearCookie(CARD_ASSET_COOKIE, cardAssetCookieOptions);
    res.status(204).end();
});

app.get('/api/user/comment-email-keywords', authenticateUser, (req, res) => {
    res.set('Cache-Control', 'no-store').json({ keywords: getPersonalCommentKeywords(req.user.id) });
});

app.put('/api/user/comment-email-keywords', authenticateUser, (req, res) => {
    const raw = req.body?.keywords;
    if (typeof raw !== 'string' || raw.length > 5000) {
        return res.status(400).json({ error: '关键词总长度最多 5000 字' });
    }
    const words = [...new Set(normalizeCommentEmailBlockText(raw).split(/\r?\n/).map(word => word.trim()).filter(Boolean))];
    const keywords = words.join('\n');
    db.prepare('UPDATE users SET comment_email_keywords = ?, comment_email_keywords_custom = 1 WHERE id = ?').run(keywords, req.user.id);
    res.set('Cache-Control', 'no-store').json({ keywords });
});

app.put('/api/user/preferences', authenticateUser, (req, res) => {
    try {
        const commentEmailNotifications = req.body.comment_email_notifications === true
            || req.body.comment_email_notifications === 1
            || req.body.comment_email_notifications === '1'
            || req.body.comment_email_notifications === 'true';
        db.prepare('UPDATE users SET comment_email_notifications = ? WHERE id = ?')
            .run(commentEmailNotifications ? 1 : 0, req.user.id);
        const user = getAccountProfile(req.user.id);
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username: req.user.username,
            action: 'update_user_preferences',
            targetType: 'user',
            targetId: String(req.user.id),
            ip: getRequestIp(req),
            details: { comment_email_notifications: commentEmailNotifications }
        });
        res.json({ success: true, user: buildUserResponse(user) });
    } catch (err) {
        console.error('Update user preferences error:', err);
        res.status(500).json({ error: '保存个人设置失败' });
    }
});

// A user may rename once every seven days; the name is also what they log in with.
app.put('/api/user/username', authenticateUser, (req, res) => {
    try {
        const username = String(req.body.username || '').trim();
        if (username.length < 2 || username.length > 20) return res.status(400).json({ error: '用户名长度需为2-20个字符' });
        const current = db.prepare('SELECT username, username_changed_at FROM users WHERE id = ?').get(req.user.id);
        if (username === current.username) return res.status(400).json({ error: '新用户名和当前用户名相同' });
        const nextChangeAt = current.username_changed_at ? Date.parse(current.username_changed_at) + USERNAME_CHANGE_INTERVAL_MS : 0;
        if (nextChangeAt > Date.now()) {
            const when = new Date(nextChangeAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
            return res.status(429).json({ error: `用户名 7 天只能修改一次，${when} 后可再次修改` });
        }
        if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) return res.status(409).json({ error: '用户名已存在' });
        db.prepare('UPDATE users SET username = ?, username_changed_at = ? WHERE id = ?').run(username, new Date().toISOString(), req.user.id);
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username,
            action: 'change_username',
            targetType: 'user',
            targetId: String(req.user.id),
            ip: getRequestIp(req),
            details: { from: current.username, to: username }
        });
        const user = getAccountProfile(req.user.id);
        // Login tokens carry the name, so this device gets a fresh one; sessions elsewhere end.
        res.json({ success: true, token: generateUserToken(user, res), user: buildUserResponse(user) });
    } catch (err) {
        if (String(err.message || '').includes('UNIQUE')) return res.status(409).json({ error: '用户名已存在' });
        console.error('Change username error:', err);
        res.status(500).json({ error: '修改用户名失败' });
    }
});

// The introduction on a user's author page: plain text, blank lines collapsed.
const AUTHOR_BIO_MAX_LENGTH = 200;
app.put('/api/user/bio', authenticateUser, (req, res) => {
    try {
        const bio = String(req.body.bio || '')
            .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        if ([...bio].length > AUTHOR_BIO_MAX_LENGTH) return res.status(400).json({ error: `简介最多 ${AUTHOR_BIO_MAX_LENGTH} 个字` });
        db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(bio, req.user.id);
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username: req.user.username,
            action: 'update_author_bio',
            targetType: 'user',
            targetId: String(req.user.id),
            ip: getRequestIp(req),
            details: { length: bio.length }
        });
        res.json({ success: true, bio });
    } catch (err) {
        console.error('Update bio error:', err);
        res.status(500).json({ error: '保存简介失败' });
    }
});

app.put('/api/user/avatar', authenticateUser, (req, res) => {
    try {
        const avatar = parseAvatarImage(req.body.image);
        if (!avatar) return res.status(400).json({ error: '头像需为 300KB 以内的 PNG、JPG 或 WebP 图片' });
        const now = new Date().toISOString();
        db.transaction(() => {
            db.prepare('INSERT OR REPLACE INTO user_avatars (user_id, mime_type, data) VALUES (?, ?, ?)').run(req.user.id, avatar.mimeType, avatar.data);
            db.prepare('UPDATE users SET avatar_updated_at = ? WHERE id = ?').run(now, req.user.id);
        })();
        clearCardListCache('avatar-updated', false);
        res.json({ success: true, avatar_updated_at: now });
    } catch (err) {
        console.error('Update avatar error:', err);
        res.status(500).json({ error: '保存头像失败' });
    }
});

app.delete('/api/user/avatar', authenticateUser, (req, res) => {
    try {
        db.transaction(() => {
            db.prepare('DELETE FROM user_avatars WHERE user_id = ?').run(req.user.id);
            db.prepare('UPDATE users SET avatar_updated_at = NULL WHERE id = ?').run(req.user.id);
        })();
        clearCardListCache('avatar-removed', false);
        res.json({ success: true, avatar_updated_at: null });
    } catch (err) {
        console.error('Remove avatar error:', err);
        res.status(500).json({ error: '移除头像失败' });
    }
});

app.get('/api/users/:id/avatar', (req, res) => {
    const userId = parseAuthorId(req.params.id);
    const avatar = userId && db.prepare('SELECT mime_type, data FROM user_avatars WHERE user_id = ?').get(userId);
    if (!avatar) return res.status(404).end();
    res.set({
        'Content-Type': avatar.mime_type,
        // Avatar addresses carry the upload time (?v=), so a cached copy never goes stale.
        'Cache-Control': req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff'
    });
    res.send(avatar.data);
});

app.post('/api/user/bind-email', authenticateUserForBinding, guardAsync(async (req, res) => {
    try {
        const emailCheck = validateQqEmail(req.body.email);
        const email = emailCheck.email;
        const emailCode = String(req.body.emailCode || '').trim();
        if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error });

        const existingEmail = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?').get(email, req.user.id);
        if (existingEmail) return res.status(409).json({ error: '这个邮箱已经被其他账号绑定' });

        // 换掉已绑定的邮箱要验证当前密码。只凭登录令牌换绑，再用新邮箱找回密码，就能把账号整个夺走。
        const account = db.prepare('SELECT email, email_verified, password_hash FROM users WHERE id = ?').get(req.user.id);
        if (account?.email_verified && account.email && normalizeEmail(account.email) !== email) {
            const password = String(req.body.currentPassword || '');
            if (!password) return res.status(400).json({ error: '更换邮箱需要输入当前密码' });
            const rate = checkUserLoginRate(getRequestIp(req), `rebind:${req.user.id}`);
            if (rate.blocked) {
                res.set('Retry-After', String(rate.retryAfter));
                return res.status(429).json({ error: '尝试太频繁，请稍后再试' });
            }
            if (!account.password_hash || !(await bcrypt.compare(password, account.password_hash))) {
                return res.status(403).json({ error: '当前密码不正确' });
            }
        }

        const codeCheck = verifyEmailCode({ email, purpose: 'bind', userId: req.user.id, code: emailCode });
        if (!codeCheck.ok) return res.status(400).json({ error: codeCheck.error });

        db.prepare('UPDATE users SET email = ?, email_verified = 1, token_version = token_version + 1 WHERE id = ?').run(email, req.user.id);
        const updated = getAccountProfile(req.user.id);
        logOperation({ userType: 'user', userId: req.user.id, username: req.user.username, action: 'bind_email', targetType: 'user', targetId: String(req.user.id), ip: getRequestIp(req), details: { email: maskEmail(email) } });
        const token = generateUserToken(updated, res);
        res.json({ success: true, token, user: buildUserResponse(updated) });
    } catch (err) {
        console.error('Bind email error:', err);
        res.status(500).json({ error: '绑定邮箱失败' });
    }
}));

// 找回密码第一步：邮箱和验证码对上了，页面就进入「设置新密码」；验证码留到第二步再用掉。
app.post('/api/user/forgot-password/verify', (req, res) => {
    try {
        const emailCheck = validateQqEmail(req.body.email);
        const email = emailCheck.email;
        const emailCode = String(req.body.emailCode || '').trim();
        if (!email || !emailCode) return res.status(400).json({ error: '请输入邮箱和验证码' });
        if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error });
        const user = db.prepare('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND email_verified = 1').get(email);
        if (!user) return res.status(404).json({ error: '没有找到绑定这个邮箱的账号' });
        const codeCheck = verifyEmailCode({ email, purpose: 'reset_password', userId: user.id, code: emailCode, consume: false });
        if (!codeCheck.ok) return res.status(400).json({ error: codeCheck.error });
        res.json({ success: true, email: maskEmail(email) });
    } catch (err) {
        console.error('Forgot password verify error:', err);
        res.status(500).json({ error: '验证码核对失败' });
    }
});

app.post('/api/user/forgot-password/reset', guardAsync(async (req, res) => {
    try {
        const emailCheck = validateQqEmail(req.body.email);
        const email = emailCheck.email;
        const emailCode = String(req.body.emailCode || '').trim();
        const newPassword = String(req.body.newPassword || '');
        if (!email || !emailCode || !newPassword) {
            return res.status(400).json({ error: '请输入邮箱、验证码和新密码' });
        }
        if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error });
        if (newPassword.length < 6) {
            return res.status(400).json({ error: '新密码长度至少6位' });
        }
        const user = db.prepare('SELECT id, username FROM users WHERE email = ? COLLATE NOCASE AND email_verified = 1').get(email);
        if (!user) return res.status(404).json({ error: '没有找到绑定这个邮箱的账号' });

        const codeCheck = verifyEmailCode({ email, purpose: 'reset_password', userId: user.id, code: emailCode });
        if (!codeCheck.ok) return res.status(400).json({ error: codeCheck.error });

        const hash = await bcrypt.hash(newPassword, 12);
        db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1 WHERE id = ?').run(hash, user.id);
        logOperation({ userType: 'user', userId: user.id, username: user.username, action: 'reset_password_by_email', targetType: 'user', targetId: String(user.id), ip: getRequestIp(req) });
        res.json({ success: true });
    } catch (err) {
        console.error('Forgot password reset error:', err);
        res.status(500).json({ error: '重置密码失败' });
    }
}));

// 被要求更换密码、又收不到邮件的人，可以输入当前密码直接换新密码。
// 邮箱验证码挡的是"密码已经落到别人手里"：12 月 19 日 17:47（北京时间）新工作台上线，简介漏洞从那时起能被利用，
// 那之后换过邮箱或密码的账号，现在知道密码的可能就是攻击者；审核员账号权限大。这两类仍只认邮箱验证码。
// 管理员可以在后台「登录安全」里关掉这条路。
const PASSWORD_INCIDENT_SINCE = '2026-12-19T09:47:00.000Z';
const INCIDENT_CREDENTIAL_ACTIONS = ['bind_email', 'reset_password_by_email', 'change_password'];

function oldPasswordRenewalEnabled() {
    return getSettingValue('old_password_renewal') !== 'false';
}

function credentialsChangedSinceIncident(userId) {
    const actions = INCIDENT_CREDENTIAL_ACTIONS.map(() => '?').join(', ');
    return Boolean(db.prepare(`
        SELECT 1 FROM operation_logs
        WHERE action IN (${actions}) AND user_type = 'user' AND user_id = ?
          AND julianday(created_at) >= julianday(?)
        LIMIT 1
    `).get(...INCIDENT_CREDENTIAL_ACTIONS, userId, PASSWORD_INCIDENT_SINCE));
}

app.post('/api/user/password-renewal', guardAsync(async (req, res) => {
    if (!oldPasswordRenewalEnabled()) {
        return res.status(403).json({ error: '现在只能用绑定邮箱的验证码更换密码', code: 'OLD_PASSWORD_RENEWAL_OFF' });
    }
    const username = String(req.body?.username || '');
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!username || !currentPassword || !newPassword) {
        return res.status(400).json({ error: '请输入账号、当前密码和新密码' });
    }
    if (newPassword.length < 6) return res.status(400).json({ error: '新密码长度至少6位' });

    // 和登录共用一份次数限制：换着接口猜密码，不会多出机会。
    const ip = getRequestIp(req);
    const rate = checkUserLoginRate(ip, username);
    if (rate.blocked) {
        res.set('Retry-After', String(rate.retryAfter));
        return res.status(429).json({ error: rate.reason });
    }
    const user = findUserForLogin(username);
    if (!user) return res.status(401).json({ error: '账号或当前密码不正确' });
    if (!user.password_hash || !(await bcrypt.compare(currentPassword, user.password_hash))) {
        return res.status(401).json({ error: '账号或当前密码不正确' });
    }
    if (user.is_banned) return refuseBanned(res, user);
    if (!user.must_change_password) {
        return res.status(400).json({ error: '这个账号不用更换密码，直接登录就行' });
    }
    if (isModeratorUser(user)) {
        return res.status(403).json({ error: '审核员账号请用绑定邮箱的验证码更换密码', code: 'OLD_PASSWORD_RENEWAL_DENIED' });
    }
    if (credentialsChangedSinceIncident(user.id)) {
        return res.status(403).json({ error: '这个账号 12 月 19 日以后换过邮箱或密码，请用邮箱验证码更换；收不到的话请联系管理员', code: 'OLD_PASSWORD_RENEWAL_DENIED' });
    }
    if (await bcrypt.compare(newPassword, user.password_hash)) {
        return res.status(400).json({ error: '新密码不能和旧密码一样' });
    }

    const hash = await bcrypt.hash(newPassword, 12);
    // 密码和标记都没变才写入：同时提交两次，只有一次生效。
    const result = db.prepare(`
        UPDATE users SET password_hash = ?, must_change_password = 0, token_version = COALESCE(token_version, 0) + 1
        WHERE id = ? AND must_change_password = 1 AND password_hash = ?
    `).run(hash, user.id, user.password_hash);
    if (!result.changes) return res.status(409).json({ error: '密码刚刚已经换过了，请用新密码登录' });
    logOperation({
        userType: 'user', userId: user.id, username: user.username, action: 'renew_password_by_old_password',
        targetType: 'user', targetId: String(user.id), ip, details: { email_bound: userEmailBound(user) }
    });
    res.json({ success: true });
}));

// 主页封面：摆在创作中心资料卡和作者主页上的几张卡面。作者挑过就用挑的，没挑过摆热度最高的五张。
// 只摆公开的全年龄作品。挑过的卡后来下架或改成 R18，就自动不摆；一张都不剩时回到按热度。
const COVER_CARDS_MAX = 5;
const COVER_CARDS_FROM = `FROM visible_card_catalog cc WHERE cc.uploader_user_id = ? AND cc.review_status IN ('approved', 'unreviewed') AND ${NON_R18_CARD}`;
const COVER_CARDS_ORDER = `ORDER BY ${cardHeatOrderExpr('cc')} DESC, cc.created_at DESC, cc.id`;
function chosenCoverCards(userId) {
    try {
        const ids = JSON.parse(db.prepare('SELECT cover_cards FROM users WHERE id = ?').pluck().get(userId) || '[]');
        return Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(0, COVER_CARDS_MAX) : [];
    } catch { return []; }
}
async function openCoverCards(userId, ids) {
    const rows = await sqliteReadPool.all(`SELECT cc.id ${COVER_CARDS_FROM} AND cc.id IN (${ids.map(() => '?').join(',')})`, [userId, ...ids]);
    const open = new Set(rows.map(row => row.id));
    return ids.filter(id => open.has(id));
}
async function authorCovers(userId) {
    const chosen = chosenCoverCards(userId);
    const covers = chosen.length ? await openCoverCards(userId, chosen) : [];
    if (covers.length) return covers;
    return (await sqliteReadPool.all(`SELECT cc.id ${COVER_CARDS_FROM} ${COVER_CARDS_ORDER} LIMIT ${COVER_CARDS_MAX}`, [userId])).map(row => row.id);
}

app.get('/api/user/cover-cards', authenticateUser, guardAsync(async (req, res) => {
    const cards = await sqliteReadPool.all(`SELECT cc.id, cc.name ${COVER_CARDS_FROM} ${COVER_CARDS_ORDER} LIMIT 300`, [req.user.id]);
    const chosen = chosenCoverCards(req.user.id);
    res.set('Cache-Control', 'private, no-store').json({
        max: COVER_CARDS_MAX, cards, chosen: chosen.length ? await openCoverCards(req.user.id, chosen) : []
    });
}));

app.put('/api/user/cover-cards', authenticateUser, guardAsync(async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length || ids.length > COVER_CARDS_MAX)
        return res.status(400).json({ error: `最多选 ${COVER_CARDS_MAX} 张封面` });
    if (ids.length && (await openCoverCards(req.user.id, ids)).length !== ids.length)
        return res.status(400).json({ error: '只能选自己已经公开的全年龄作品，请重新选一下' });
    db.prepare('UPDATE users SET cover_cards = ? WHERE id = ?').run(ids.length ? JSON.stringify(ids) : '', req.user.id);
    logOperation({
        userType: 'user', userId: req.user.id, username: req.user.username, action: 'update_author_covers',
        targetType: 'user', targetId: String(req.user.id), ip: getRequestIp(req), details: { count: ids.length }
    });
    res.json({ success: true, covers: await authorCovers(req.user.id) });
}));

// 创作中心首页的三个数字。总热度和「创作收益」同一口径：已公开的角色卡和模板，加上删除作品时留在账号里的热度。
// 从轻量目录取数，并放在读线程里。作品主表每行带着几 MB 的封面和正文，按作者逐张读会卡住别人的请求。
app.get('/api/user/creator-stats', authenticateUser, guardAsync(async (req, res) => {
    const templateHeat = `(IFNULL(t.views_count, 0) * ${VIEW_HEAT_WEIGHT}) + (${templateCommentHeatCountExpr('t')} * ${COMMENT_HEAT_WEIGHT}) + (IFNULL(t.downloads_count, 0) * ${DOWNLOAD_HEAT_WEIGHT})`;
    const [stats, covers] = await Promise.all([sqliteReadPool.get(`SELECT
            (SELECT COUNT(*) FROM author_follows f WHERE f.author_user_id = u.id) AS followers,
            (SELECT COUNT(*) FROM character_card_catalog c WHERE c.uploader_user_id = u.id) AS cards,
            (SELECT COUNT(*) FROM visible_card_catalog c WHERE c.uploader_user_id = u.id AND c.review_status IN ('approved', 'unreviewed')) AS public_cards,
            (SELECT COUNT(*) FROM visible_card_catalog c WHERE c.uploader_user_id = u.id AND c.review_status = 'approved' AND c.is_featured = 1)
                + (SELECT COUNT(*) FROM ui_templates t WHERE t.uploader_user_id = u.id AND t.review_status = 'approved' AND t.is_featured = 1) AS featured,
            IFNULL(u.newapi_retained_heat, 0)
                + (SELECT IFNULL(SUM(ROUND(${cardHeatOrderExpr('cc')})), 0) FROM character_card_catalog cc
                    WHERE cc.uploader_user_id = u.id AND cc.review_status = 'approved')
                + (SELECT IFNULL(SUM(ROUND(${templateHeat})), 0) FROM ui_templates t
                    WHERE t.uploader_user_id = u.id AND t.review_status = 'approved') AS heat
        FROM users u WHERE u.id = ?`, [req.user.id]), authorCovers(req.user.id)]);
    res.set('Cache-Control', 'private, no-store').json({ ...stats, covers });
}));

app.get('/api/user/newapi/reward', authenticateUser, (req, res) => {
    try {
        res.json(getUserNewApiRewardStats(req.user.id));
    } catch (err) {
        console.error('New API reward status error:', err);
        res.status(500).json({ error: '获取可兑换额度失败' });
    }
});

app.put('/api/user/newapi/bind', authenticateUser, guardAsync(async (req, res) => {
    try {
        const rawId = String(req.body.newapi_user_id || '').trim();
        if (!/^\d{1,18}$/.test(rawId)) {
            return res.status(400).json({ error: '请输入有效的 STA1N API 用户 ID' });
        }
        const current = db.prepare('SELECT newapi_user_id FROM users WHERE id = ?').get(req.user.id);
        if (current?.newapi_user_id && current.newapi_user_id !== rawId) {
            return res.status(409).json({ error: '请先解绑当前 STA1N API 用户 ID，再绑定新的 ID' });
        }
        const existing = db.prepare('SELECT id FROM users WHERE newapi_user_id = ? AND id != ?').get(rawId, req.user.id);
        if (existing) {
            return res.status(409).json({ error: '这个 STA1N API 用户 ID 已被其他账号绑定' });
        }
        if (!isNewApiConfigured()) {
            return res.status(400).json({ error: 'STA1N API 未配置，请联系管理员' });
        }
        const userInfo = await getNewApiUserInfo(rawId).catch((err) => {
            throw Object.assign(new Error(`无法核对这个 STA1N API 账号：${err.message}`), { statusCode: 502 });
        });
        assertNewApiAccountOwner(userInfo, req.user);
        db.prepare('UPDATE users SET newapi_user_id = ? WHERE id = ?').run(rawId, req.user.id);
        const user = getAccountProfile(req.user.id);
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username: req.user.username,
            action: 'bind_newapi_user',
            targetType: 'user',
            targetId: String(req.user.id),
            ip: getRequestIp(req),
            details: { newapi_user_id: rawId }
        });
        res.json({ success: true, user: buildUserResponse(user), reward: getUserNewApiRewardStats(req.user.id) });
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ error: err.message });
        console.error('Bind New API user error:', err);
        res.status(500).json({ error: '绑定 STA1N API 用户 ID 失败' });
    }
}));

app.delete('/api/user/newapi/bind', authenticateUser, (req, res) => {
    try {
        const current = db.prepare('SELECT newapi_user_id FROM users WHERE id = ?').get(req.user.id);
        if (!current?.newapi_user_id) {
            const user = getAccountProfile(req.user.id);
            return res.json({ success: true, user: buildUserResponse(user), reward: getUserNewApiRewardStats(req.user.id) });
        }
        db.prepare("UPDATE users SET newapi_user_id = '' WHERE id = ?").run(req.user.id);
        const user = getAccountProfile(req.user.id);
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username: req.user.username,
            action: 'unbind_newapi_user',
            targetType: 'user',
            targetId: String(req.user.id),
            ip: getRequestIp(req),
            details: { newapi_user_id: current.newapi_user_id }
        });
        res.json({ success: true, user: buildUserResponse(user), reward: getUserNewApiRewardStats(req.user.id) });
    } catch (err) {
        console.error('Unbind STA1N API user error:', err);
        res.status(500).json({ error: '解绑 STA1N API 用户 ID 失败' });
    }
});

// A tip moves 🍪 from the tipper's own STA1N balance to the author's withdrawable earnings here.
const TIP_MIN_COOKIES = 10;
const TIP_MAX_COOKIES = 10000;
const TIPS_PER_10_MINUTES = 20;
const TIP_MESSAGE_MAX_CHARS = 10;
app.post('/api/authors/:id/tip', authenticateUser, guardAsync(async (req, res) => {
    let tipId = null;
    try {
        const authorId = parseAuthorId(req.params.id);
        const author = authorId && db.prepare('SELECT id, username, email, email_verified FROM users WHERE id = ? AND COALESCE(is_banned, 0) = 0').get(authorId);
        if (!author) return res.status(404).json({ error: '作者不存在' });
        if (author.id === req.user.id) return res.status(400).json({ error: '不能打赏自己' });
        const hasWorks = db.prepare(
            `SELECT 1 FROM visible_card_catalog WHERE uploader_user_id = ? AND review_status IN ('approved', 'unreviewed')
             UNION ALL SELECT 1 FROM ui_templates WHERE uploader_user_id = ? AND review_status = 'approved' LIMIT 1`
        ).get(author.id, author.id);
        if (!hasWorks) return res.status(400).json({ error: '对方还没有公开作品，暂时不能打赏' });
        const cookies = parseCookieAmount(req.body.cookies);
        if (cookies === null || cookies < TIP_MIN_COOKIES || cookies > TIP_MAX_COOKIES) {
            return res.status(400).json({ error: `打赏数量需在 ${TIP_MIN_COOKIES}～${TIP_MAX_COOKIES}🍪 之间，最多两位小数` });
        }
        // An optional note on one line; it shows in the author's notice and email and in the danmaku.
        const message = String(req.body.message ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
        if ([...message].length > TIP_MESSAGE_MAX_CHARS) return res.status(400).json({ error: `留言最多 ${TIP_MESSAGE_MAX_CHARS} 个字` });
        if (!isNewApiConfigured()) return res.status(400).json({ error: 'STA1N API 未配置，暂时不能打赏' });
        const tipper = db.prepare('SELECT newapi_user_id FROM users WHERE id = ?').get(req.user.id);
        if (!tipper?.newapi_user_id) return res.status(400).json({ error: '请先在「提现收益」里绑定你的 STA1N 账号，打赏会从这个账号扣除🍪' });
        const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        if (db.prepare('SELECT COUNT(*) AS count FROM author_tips WHERE tipper_user_id = ? AND created_at > ?').get(req.user.id, since).count >= TIPS_PER_10_MINUTES) {
            return res.status(429).json({ error: '打赏太频繁了，请稍后再试' });
        }
        const quota = Math.round(cookies * NEWAPI_QUOTA_PER_COOKIE);
        tipId = db.prepare(
            'INSERT INTO author_tips (tipper_user_id, author_user_id, newapi_user_id, cookies, quota, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(req.user.id, author.id, tipper.newapi_user_id, cookies, quota, message || null, new Date().toISOString()).lastInsertRowid;
        const charged = await adjustNewApiQuota(tipper.newapi_user_id, quota, req.user, 'subtract');
        db.prepare("UPDATE author_tips SET status = 'success', quota_before = ?, quota_after = ?, completed_at = ? WHERE id = ?")
            .run(charged.quotaBefore, charged.quotaAfter, new Date().toISOString(), tipId);
        addNotification({ userId: author.id, type: 'tip', actorUserId: req.user.id, tipId });
        if (userEmailBound(author)) {
            sendTipNotificationEmail({ to: author.email, username: author.username, tipperName: req.user.username, cookies, message });
        }
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username: req.user.username,
            action: 'tip_author',
            targetType: 'user',
            targetId: String(author.id),
            ip: getRequestIp(req),
            details: { author: author.username, cookies, message, newapi_user_id: tipper.newapi_user_id, quota_before: charged.quotaBefore, quota_after: charged.quotaAfter }
        });
        res.json({ success: true, cookies, message });
    } catch (err) {
        if (tipId) {
            db.prepare("UPDATE author_tips SET status = 'failed', error = ?, completed_at = ? WHERE id = ?")
                .run(String(err.message || '打赏失败').slice(0, 500), new Date().toISOString(), tipId);
        }
        if (!err.statusCode) console.error('Tip author error:', err);
        res.status(err.statusCode || 502).json({ error: err.message || '打赏失败' });
    }
}));

app.get('/api/user/tips', authenticateUser, (req, res) => {
    try {
        const items = db.prepare(
            `SELECT t.id, t.cookies, t.message, t.completed_at, u.id AS tipper_id, u.username AS tipper_name, u.avatar_updated_at AS tipper_avatar_at
             FROM author_tips t LEFT JOIN users u ON u.id = t.tipper_user_id
             WHERE t.author_user_id = ? AND t.status = 'success'
             ORDER BY t.id DESC LIMIT 50`
        ).all(req.user.id);
        res.set('Cache-Control', 'no-store');
        res.json({ items });
    } catch (err) {
        console.error('Fetch tips error:', err);
        res.status(500).json({ error: '获取打赏记录失败' });
    }
});

app.post('/api/user/newapi/redeem', authenticateUser, guardAsync(async (req, res) => {
    let reservation = null;
    try {
        const requestedCookies = parseCookieAmount(req.body.cookies);
        if (requestedCookies === null) {
            return res.status(400).json({ error: '提现数量最多支持 2 位小数' });
        }
        if (requestedCookies < 1) {
            return res.status(400).json({ error: '最少提现 1🍪' });
        }
        if (!isNewApiConfigured()) {
            return res.status(400).json({ error: 'STA1N API 未配置，请联系管理员' });
        }

        const reserve = db.transaction(() => {
            const user = db.prepare('SELECT id, username, newapi_user_id, newapi_redeemed_cookies FROM users WHERE id = ?').get(req.user.id);
            if (!user) throw new Error('用户不存在');
            if (!user.newapi_user_id) throw new Error('请先绑定 STA1N API 用户 ID');
            const stats = getUserNewApiRewardStats(req.user.id);
            if (stats.available_cookies < 1) throw new Error('当前还没有可提现的 🍪');
            if (requestedCookies > stats.available_cookies) throw new Error(`最多可提现 ${stats.available_cookies.toFixed(2)}🍪`);

            const quota = Math.round(requestedCookies * NEWAPI_QUOTA_PER_COOKIE);
            const heatUsed = floorToTwoDecimals(requestedCookies * NEWAPI_HEAT_PER_COOKIE);
            const redemptionId = generateId();
            db.prepare(
                `UPDATE users
                 SET newapi_redeemed_cookies = IFNULL(newapi_redeemed_cookies, 0) + ?
                 WHERE id = ?`
            ).run(requestedCookies, req.user.id);
            db.prepare(
                `INSERT INTO newapi_redemptions
                 (id, user_id, newapi_user_id, cookies, quota, heat_used, status)
                 VALUES (?, ?, ?, ?, ?, ?, 'pending')`
            ).run(redemptionId, req.user.id, user.newapi_user_id, requestedCookies, quota, heatUsed);
            return { redemptionId, newapiUserId: user.newapi_user_id, cookies: requestedCookies, quota, heatUsed };
        });

        reservation = reserve();
        const newApiResult = await adjustNewApiQuota(reservation.newapiUserId, reservation.quota, req.user);
        db.prepare(
            `UPDATE newapi_redemptions
             SET status = 'success', quota_before = ?, quota_after = ?, completed_at = ?
             WHERE id = ?`
        ).run(newApiResult.quotaBefore, newApiResult.quotaAfter, new Date().toISOString(), reservation.redemptionId);
        logOperation({
            userType: 'user',
            userId: req.user.id,
            username: req.user.username,
            action: 'newapi_redeem',
            targetType: 'user',
            targetId: String(req.user.id),
            ip: getRequestIp(req),
            details: {
                newapi_user_id: reservation.newapiUserId,
                cookies: reservation.cookies,
                quota: reservation.quota,
                quota_before: newApiResult.quotaBefore,
                quota_after: newApiResult.quotaAfter
            }
        });
        if (userEmailBound(req.user)) {
            sendNewApiRedemptionSuccessEmail({
                to: req.user.email,
                username: req.user.username,
                cookies: reservation.cookies,
                newApiUserId: reservation.newapiUserId
            });
        }
        res.json({
            success: true,
            cookies: reservation.cookies,
            quota: reservation.quota,
            quota_before: newApiResult.quotaBefore,
            quota_after: newApiResult.quotaAfter,
            reward: getUserNewApiRewardStats(req.user.id)
        });
    } catch (err) {
        if (reservation) {
            try {
                db.prepare(
                    `UPDATE users
                     SET newapi_redeemed_cookies = MAX(0, IFNULL(newapi_redeemed_cookies, 0) - ?)
                     WHERE id = ?`
                ).run(reservation.cookies, req.user.id);
                db.prepare(
                    `UPDATE newapi_redemptions
                     SET status = 'failed', error = ?, completed_at = ?
                     WHERE id = ?`
                ).run(String(err.message || '兑换失败').slice(0, 500), new Date().toISOString(), reservation.redemptionId);
            } catch (rollbackErr) {
                console.error('New API redemption rollback error:', rollbackErr);
            }
        }
        console.error('New API redeem error:', err);
        res.status(reservation ? 502 : 400).json({ error: err.message || '提现失败' });
    }
}));

// ============== Card Routes (Public) ==============
function generateId() {
    return crypto.randomUUID();
}

function stableStringify(obj) {
    if (obj === null || obj === undefined) return String(obj);
    if (typeof obj !== 'object') return JSON.stringify(obj);
    if (Array.isArray(obj)) return '[' + obj.map(stableStringify).join(',') + ']';
    const keys = Object.keys(obj).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

function hashCardData(data) {
    if (!data) return null;
    return crypto.createHash('sha256').update(stableStringify(data)).digest('hex');
}

// Ignore public listing edits when deciding whether a replaced card is a new playable revision.
function recommendationContentHash(raw) {
    const parsed = parseStoredCardData(raw);
    if (!parsed) return null;
    const content = { ...(parsed.data || parsed) };
    for (const key of [
        'name',
        'char_name',
        'creator_notes',
        'avatar',
        'avatar_url',
        'tags',
        'character_version'
    ])
        delete content[key];
    // The listing editor mirrors its description into these fields.
    delete content.description;
    delete content.char_persona;
    return hashCardData(content);
}

function isEmbeddedAvatarPayload(value) {
    if (typeof value !== 'string') return false;
    const normalized = value.trim();
    if (!normalized) return false;
    if (/^data:/i.test(normalized)) return true;
    if (/^(blob|file):/i.test(normalized)) return true;
    return /\/api\/cards\/[^/?#]+\/(?:avatar|thumbnail|preview-image)(?:[?#].*)?$/i.test(normalized);
}

function stripEmbeddedAvatarPayloadsFromContent(content) {
    if (!content || typeof content !== 'object') return false;
    let changed = false;
    for (const key of ['avatar', 'avatar_url']) {
        if (isEmbeddedAvatarPayload(content[key])) {
            delete content[key];
            changed = true;
        }
    }
    return changed;
}

function sanitizeCardDataForStorage(rawData) {
    const parsed = parseStoredCardData(rawData);
    if (!parsed || typeof parsed !== 'object') {
        return { value: parsed ?? rawData ?? null, changed: false };
    }

    const cloned = clonePlainObject(parsed);
    const content = cloned.data && typeof cloned.data === 'object' && !Array.isArray(cloned.data)
        ? cloned.data
        : cloned;
    const changed = stripEmbeddedAvatarPayloadsFromContent(content);
    return { value: cloned, changed };
}

function syncCardEditableFieldsIntoData(rawData, updates = {}) {
    const parsed = parseStoredCardData(rawData);
    if (!parsed || typeof parsed !== 'object') return rawData || null;
    const cloned = clonePlainObject(parsed);
    const content = cloned.data && typeof cloned.data === 'object' && !Array.isArray(cloned.data)
        ? cloned.data
        : cloned;

    if (Object.prototype.hasOwnProperty.call(updates, 'name')) {
        const value = String(updates.name || '');
        content.name = value;
        if (Object.prototype.hasOwnProperty.call(content, 'char_name')) content.char_name = value;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'description')) {
        const value = String(updates.description || '');
        content.description = value;
        if (Object.prototype.hasOwnProperty.call(content, 'char_persona')) content.char_persona = value;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'creator_notes')) {
        content.creator_notes = String(updates.creator_notes || '');
    }
    if (
        Object.prototype.hasOwnProperty.call(updates, 'avatar_url')
        && updates.avatar_url
        && !isEmbeddedAvatarPayload(updates.avatar_url)
        && Object.prototype.hasOwnProperty.call(content, 'avatar')
    ) {
        content.avatar = String(updates.avatar_url);
    }
    stripEmbeddedAvatarPayloadsFromContent(content);

    return JSON.stringify(cloned);
}

function attachCardDetailPreview(card, { keepPreviewColumn = false, req = null } = {}) {
    if (!card) return card;
    const preview = parseCardDetailPreview(card.detail_preview);
    card._display = preview || {
        version: CARD_DETAIL_PREVIEW_VERSION,
        detail_ready: false,
        name: card.name || '',
        description: card.description || '',
        personality: '',
        first_mes: '',
        uiTemplates: []
    };
    if (!keepPreviewColumn) delete card.detail_preview;
    // 只换展示用的 _display；description、creator_notes 是编辑时读的原文，不能换成会失效的中转地址。
    const hosts = req ? imageRelayHosts() : [];
    if (hosts.length) card._display = relayImageUrlsDeep(card._display, requestOrigin(req), hosts);
    return card;
}

function sanitizeCharacterCardForClient(card, { viewer = {} } = {}) {
    if (!card) return card;
    const result = { ...card };
    delete result.data;
    delete result.data_hash;
    delete result.avatar_url;
    delete result.detail_preview;
    delete result.heat_email_milestone;
    delete result.reviewed_by_admin_id;

    const canSeeModerationMeta = Boolean(viewer.admin || isModeratorUser(viewer.user));
    if (!canSeeModerationMeta) {
        delete result.uploader_ip_address;
    }

    return result;
}

const NON_RPH_CARD_UPLOAD_MESSAGE = '非本站卡片，多次尝试将被封禁';

function hasRpHubWatermark(data) {
    const parsed = parseStoredCardData(data);
    if (!parsed || typeof parsed !== 'object') return false;
    const content = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;
    const watermark = content.extensions?.rp_hub_watermark;
    return typeof watermark === 'string' && watermark.trim().toLowerCase() === 'rp-hub';
}

function normalizeUiTemplateCollection(value) {
    if (!value) return [];
    if (typeof value === 'string') {
        try {
            return normalizeUiTemplateCollection(JSON.parse(value));
        } catch {
            return [];
        }
    }
    if (Array.isArray(value)) return value;
    if (Array.isArray(value.templates)) return value.templates;
    if (Array.isArray(value.uiTemplates)) return value.uiTemplates;
    if (Array.isArray(value.ui_templates)) return value.ui_templates;
    if (typeof value === 'object') return Object.values(value);
    return [];
}

function addVariableKeysFromObject(value, target) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    Object.keys(value).forEach(key => {
        if (!key || String(key).startsWith('_')) return;
        target.add(String(key));
    });
}

function addVariableKeysFromMarkup(markup, target) {
    const text = stripTemplateCodeFence(markup);
    for (const match of text.matchAll(/{{\s*([^}]+?)\s*}}/g)) {
        const raw = String(match[1] || '').trim();
        if (!raw || raw === 'else' || raw.startsWith('/') || raw.startsWith('@')) continue;
        if (raw.startsWith('#each ')) {
            const path = raw.replace(/^#each\s+/, '').trim();
            if (path) target.add(path.split('.')[0]);
            continue;
        }
        if (raw.startsWith('#')) continue;
        target.add(raw.split('.')[0]);
    }
}

function collectUiTemplateVariableKeys(value, target = new Set()) {
    if (!value) return target;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
            try {
                return collectUiTemplateVariableKeys(JSON.parse(trimmed), target);
            } catch {
                addVariableKeysFromMarkup(trimmed, target);
                return target;
            }
        }
        addVariableKeysFromMarkup(trimmed, target);
        return target;
    }
    if (Array.isArray(value)) {
        value.forEach(item => collectUiTemplateVariableKeys(item, target));
        return target;
    }
    if (typeof value !== 'object') return target;

    const beforeDeclaredCount = target.size;
    [
        value.initialVariableState,
        value.initialVariables,
        value.variableState,
        value.variables,
        value.variableSchema,
        value.previewData,
        value.sampleData
    ].forEach(candidate => addVariableKeysFromObject(candidate, target));
    const hasDeclaredVariables = target.size > beforeDeclaredCount;

    if (!hasDeclaredVariables) {
        [
            value.htmlTemplate,
            value.template,
            value.html,
            value.content,
            value.markup
        ].filter(item => typeof item === 'string').forEach(markup => addVariableKeysFromMarkup(markup, target));
    }

    [
        value.templates,
        value.uiTemplates,
        value.ui_templates,
        value.data?.templates,
        value.data?.uiTemplates,
        value.data?.ui_templates,
        value.extensions?.templates,
        value.extensions?.uiTemplates,
        value.extensions?.ui_templates,
        value.extensions?.rp_hub_ui_templates
    ].filter(Boolean).forEach(candidate => {
        normalizeUiTemplateCollection(candidate).forEach(item => collectUiTemplateVariableKeys(item, target));
    });

    return target;
}

function getUiTemplateVariableCount(value) {
    return collectUiTemplateVariableKeys(value).size;
}

function getUiTemplateCount(rawData) {
    const parsed = parseStoredCardData(rawData);
    const content = parsed?.data || parsed || {};
    const candidates = [
        content.uiTemplates,
        content.ui_templates,
        parsed?.uiTemplates,
        parsed?.ui_templates,
        content.extensions?.uiTemplates,
        content.extensions?.ui_templates,
        content.extensions?.rp_hub_ui_templates,
        parsed?.extensions?.uiTemplates,
        parsed?.extensions?.ui_templates,
        parsed?.extensions?.rp_hub_ui_templates
    ];

    return candidates.reduce((count, candidate) => {
        return count + normalizeUiTemplateCollection(candidate).filter(template => {
            if (typeof template === 'string') return template.trim().length > 0;
            if (!template || typeof template !== 'object') return false;
            return Boolean(template.htmlTemplate || template.template || template.html || template.content);
        }).length;
    }, 0);
}

function getEmbeddedUiTemplateVariableCount(rawData) {
    const parsed = parseStoredCardData(rawData);
    const content = parsed?.data || parsed || {};
    const candidates = [
        content.uiTemplates,
        content.ui_templates,
        parsed?.uiTemplates,
        parsed?.ui_templates,
        content.extensions?.uiTemplates,
        content.extensions?.ui_templates,
        content.extensions?.rp_hub_ui_templates,
        parsed?.extensions?.uiTemplates,
        parsed?.extensions?.ui_templates,
        parsed?.extensions?.rp_hub_ui_templates
    ];
    const keys = new Set();
    candidates.forEach(candidate => {
        normalizeUiTemplateCollection(candidate).forEach(template => collectUiTemplateVariableKeys(template, keys));
    });
    return keys.size;
}

function attachUiTemplateSummary(card, { keepData = false, preferStoredSummary = false } = {}) {
    if (!card) return card;
    if (!preferStoredSummary && Object.prototype.hasOwnProperty.call(card, 'data') && card.data != null) {
        Object.assign(card, buildCardUiTemplateSummary(card.data));
    } else {
        card.ui_template_count = Number(card.ui_template_count || 0);
        card.has_ui_templates = Number(card.has_ui_templates || 0);
        card.ui_template_variable_count = Number(card.ui_template_variable_count || 0);
    }
    if (!keepData) delete card.data;
    return card;
}

function worldbookEntryCount(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const content = raw.data ?? raw;
    if (!content || typeof content !== 'object' || Array.isArray(content)) return null;
    const book = content.character_book ?? raw.character_book ?? content.worldInfo ?? raw.worldInfo
        ?? content.extensions?.character_book ?? content.extensions?.worldInfo;
    if (book == null) {
        const names = content.worldInfoNames;
        return Array.isArray(names) ? names.filter(name => name !== '自动生图').length : 0;
    }
    const entries = Array.isArray(book) ? book : book.entries ?? book.book?.entries;
    if (!entries || typeof entries !== 'object') return null;
    return Object.values(entries).filter(entry => entry && typeof entry === 'object'
        && (entry.comment || entry.name) !== '自动生图').length;
}

function buildCardUiTemplateSummary(cardData) {
    const parsed = parseStoredCardData(cardData);
    const uiTemplateCount = getUiTemplateCount(parsed);
    return {
        has_ui_templates: uiTemplateCount > 0 ? 1 : 0,
        ui_template_count: uiTemplateCount,
        ui_template_variable_count: getEmbeddedUiTemplateVariableCount(parsed),
        worldbook_entry_count: worldbookEntryCount(parsed)
    };
}

function pushCardUiTemplateSummaryUpdate(fields, values, cardData) {
    const summary = buildCardUiTemplateSummary(cardData);
    fields.push('has_ui_templates = ?');
    values.push(summary.has_ui_templates);
    fields.push('ui_template_count = ?');
    values.push(summary.ui_template_count);
    fields.push('ui_template_variable_count = ?');
    values.push(summary.ui_template_variable_count);
    fields.push('worldbook_entry_count = ?');
    values.push(summary.worldbook_entry_count);
}

function scheduleCardUiSummaryBackfill() {
    if (!CARD_UI_SUMMARY_BACKFILL) return;
    let processed = 0;
    let afterId = '';
    const started = performance.now();

    const runNext = () => {
        try {
            const row = db.prepare(
                `SELECT id, data
                 FROM character_cards
                 WHERE id > ? AND (has_ui_templates IS NULL
                    OR ui_template_count IS NULL
                    OR ui_template_variable_count IS NULL
                    OR (worldbook_entry_count IS NULL AND data IS NOT NULL))
                 ORDER BY id LIMIT 1`
            ).get(afterId);

            if (!row) {
                if (processed > 0) {
                    console.info(`[CardSummary] backfill complete processed=${processed} total=${formatDuration(performance.now() - started)}`);
                }
                return;
            }

            afterId = row.id;
            const summary = buildCardUiTemplateSummary(row.data);
            db.prepare(
                `UPDATE character_cards
                 SET has_ui_templates = ?,
                     ui_template_count = ?,
                     ui_template_variable_count = ?,
                     worldbook_entry_count = ?
                 WHERE id = ?`
            ).run(summary.has_ui_templates, summary.ui_template_count, summary.ui_template_variable_count, summary.worldbook_entry_count, row.id);

            processed += 1;
            if (processed % 100 === 0) {
                console.info(`[CardSummary] backfilled ${processed} card(s) total=${formatDuration(performance.now() - started)}`);
            }
        } catch (err) {
            console.warn('[CardSummary] backfill failed:', err.message);
        }

        setTimeout(runNext, 25);
    };

    setTimeout(runNext, 3000);
}

// Detail requests and startup backfill can hit the same uncached card together.
// Only persist a result for the revision that supplied the opening.
const pendingCardPreviews = new Map();
function refreshStoredCardPreview(id, req) {
    const active = pendingCardPreviews.get(id);
    if (active) return active;
    const job = rebuildStoredCardPreview(id, req).finally(() => pendingCardPreviews.delete(id));
    pendingCardPreviews.set(id, job);
    return job;
}

async function rebuildStoredCardPreview(id, req) {
    const row = db.prepare('SELECT id, name, description, updated_at, data, detail_preview FROM character_cards WHERE id = ?').get(id);
    if (!row) return 0;
    const previous = parseCardDetailPreview(row.detail_preview);
    if (previous?.version === CARD_DETAIL_PREVIEW_VERSION) return 0;
    if (req) markPerf(req, 'card-detail-preview-miss-read-data', { dataBytes: Buffer.byteLength(row.data || '', 'utf8') });
    row.operation = req ? 'detail' : 'backfill';
    row.onSkipped = logSkippedOpening;
    const json = await buildIsolatedCardDetailPreviewJson(row.data, row, previous);
    if (json === null) return 0;
    if (req) markPerf(req, 'card-detail-preview-built', { previewBytes: Buffer.byteLength(json, 'utf8') });
    // Avatar cleanup can change data without changing the displayed content.
    return db.prepare('UPDATE character_cards SET detail_preview = ? WHERE id = ? AND updated_at IS ? AND detail_preview IS ?')
        .run(json, id, row.updated_at, row.detail_preview).changes;
}

function scheduleCardDetailPreviewBackfill() {
    if (!CARD_DETAIL_PREVIEW_BACKFILL) return;
    let processed = 0;
    let lastRow = 0;
    const started = performance.now();

    const runNext = async () => {
        const before = lastRow;
        try {
            // Checking cached JSON across a large catalog can itself take time.
            const row = await sqliteReadPool.get(
                `SELECT rowid AS cursor, id
                 FROM character_cards
                 WHERE rowid > ?
                   AND CASE WHEN json_valid(detail_preview) THEN COALESCE(json_extract(detail_preview, '$.version'), 0) ELSE 0 END <> ?
                 ORDER BY rowid
                 LIMIT 1`, [lastRow, CARD_DETAIL_PREVIEW_VERSION]
            );

            if (!row) {
                if (processed > 0) {
                    console.info(`[CardDetailPreview] backfill complete processed=${processed} total=${formatDuration(performance.now() - started)}`);
                }
                return;
            }

            lastRow = row.cursor;
            const changed = await refreshStoredCardPreview(row.id);
            processed += changed;
            if (changed && processed % 100 === 0) {
                console.info(`[CardDetailPreview] backfilled ${processed} card(s) total=${formatDuration(performance.now() - started)}`);
            }
        } catch (err) {
            if (err instanceof PreviewBusyError) {
                lastRow = before;
                return setTimeout(runNext, 2000);
            }
            console.warn('[CardDetailPreview] backfill failed:', err.message);
        }

        setTimeout(runNext, 25);
    };

    setTimeout(runNext, 5000);
}

function updateCardDataAfterAvatarCleanup(row, sanitizedValue) {
    const dataStr = JSON.stringify(sanitizedValue);
    const summary = buildCardUiTemplateSummary(dataStr);
    // Removing an embedded avatar never changes the opening or its cached preview.
    const dataHash = hashCardData(sanitizedValue);
    try {
        return db.prepare(
            `UPDATE character_cards
             SET data = ?,
                 data_hash = ?,
                 has_ui_templates = ?,
                 ui_template_count = ?,
                 ui_template_variable_count = ?,
                 worldbook_entry_count = ?
             WHERE id = ? AND data IS ?`
        ).run(
            dataStr, dataHash,
            summary.has_ui_templates, summary.ui_template_count, summary.ui_template_variable_count, summary.worldbook_entry_count,
            row.id, row.data
        ).changes;
    } catch (err) {
        if (!String(err.message || '').includes('UNIQUE constraint failed')) throw err;
        return db.prepare(
            `UPDATE character_cards
             SET data = ?,
                 data_hash = NULL,
                 has_ui_templates = ?,
                 ui_template_count = ?,
                 ui_template_variable_count = ?,
                 worldbook_entry_count = ?
             WHERE id = ? AND data IS ?`
        ).run(
            dataStr,
            summary.has_ui_templates, summary.ui_template_count, summary.ui_template_variable_count, summary.worldbook_entry_count,
            row.id, row.data
        ).changes;
    }
}

function scheduleCardDataAvatarCleanup() {
    if (!CARD_DATA_AVATAR_CLEANUP) return;
    let processed = 0;
    let cleaned = 0;
    let lastId = '';
    const started = performance.now();

    const runNext = async () => {
        try {
            const row = await sqliteReadPool.get(
                `SELECT id, data
                 FROM character_cards
                 WHERE id > ?
                   AND data LIKE '%"avatar%'
                   AND (data LIKE '%data:%' OR data LIKE '%/api/cards/%')
                 ORDER BY id ASC
                 LIMIT 1`, [lastId]
            );

            if (!row) {
                if (processed > 0) {
                    console.info(`[CardDataCleanup] complete processed=${processed} cleaned=${cleaned} total=${formatDuration(performance.now() - started)}`);
                }
                return;
            }

            lastId = row.id;
            processed += 1;
            const sanitized = sanitizeCardDataForStorage(row.data);
            if (sanitized.changed && sanitized.value && typeof sanitized.value === 'object') {
                const changed = updateCardDataAfterAvatarCleanup(row, sanitized.value);
                cleaned += changed;
                if (changed && cleaned % 50 === 0) {
                    console.info(`[CardDataCleanup] cleaned ${cleaned} card(s), processed=${processed}`);
                }
            }
        } catch (err) {
            console.warn('[CardDataCleanup] failed:', err.message);
        }

        setTimeout(runNext, 25);
    };

    setTimeout(runNext, 7000);
}

function sanitizeUiTemplateFileName(fileName) {
    const cleaned = String(fileName || 'ui-template.json')
        .trim()
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '');
    return (cleaned || 'ui-template.json').slice(0, 160);
}

function getFileExt(fileName) {
    const match = String(fileName || '').match(/\.([a-z0-9_-]{1,16})$/i);
    return match ? match[1].toLowerCase() : '';
}

function isValidJsonContent(content) {
    try {
        JSON.parse(String(content || ''));
        return true;
    } catch (err) {
        return false;
    }
}

function getUiTemplateCommentCounts(templateId) {
    return db.prepare(
        `SELECT
            ${templateCommentCountExpr('ui_templates')} AS comment_count,
            ${templateCommentHeatCountExpr('ui_templates')} AS comment_heat_count
         FROM ui_templates
         WHERE id = ?`
    ).get(templateId) || { comment_count: 0, comment_heat_count: 0 };
}

function sanitizeUiTemplateRow(row, { includeContent = false, viewer = {} } = {}) {
    if (!row) return row;
    const result = { ...row };
    const contentSource = String(row.content ?? row.content_preview_source ?? row.content_preview ?? '');
    const commentCount = Number(row.comment_count || 0);
    const commentHeatCount = getCommentHeatCount(row);
    const downloadsCount = Number(row.downloads_count || 0);
    const viewsCount = Number(row.views_count || 0);
    const canViewDownloads = Boolean(viewer.admin || (viewer.user && row.uploader_user_id === viewer.user.id));
    result.content_preview = contentSource.slice(0, 600);
    result.variable_count = getUiTemplateVariableCount(contentSource);
    result.comment_count = commentCount;
    result.comment_heat_count = commentHeatCount;
    result.heat_score = computeTemplateHeatFromRow({ views_count: viewsCount, comment_heat_count: commentHeatCount, downloads_count: downloadsCount });
    result.can_view_downloads = canViewDownloads;
    if (!canViewDownloads) result.downloads_count = null;
    if (!viewer.admin && !isModeratorUser(viewer.user)) {
        delete result.uploader_ip_address;
        delete result.reviewed_by_admin_id;
    }
    delete result.content_preview_source;
    if (!includeContent) delete result.content;
    return result;
}

function getUiTemplateMetrics(templateId, { viewer = {} } = {}) {
    const row = db.prepare(
        `SELECT id, uploader_user_id, views_count, downloads_count,
                ${templateCommentCountExpr('ui_templates')} AS comment_count,
                ${templateCommentHeatCountExpr('ui_templates')} AS comment_heat_count
         FROM ui_templates
         WHERE id = ?`
    ).get(templateId);
    if (!row) return null;
    const commentCount = Number(row.comment_count || 0);
    const commentHeatCount = getCommentHeatCount(row);
    const downloadsCount = Number(row.downloads_count || 0);
    const viewsCount = Number(row.views_count || 0);
    const canViewDownloads = Boolean(viewer.admin || (viewer.user && row.uploader_user_id === viewer.user.id));
    const metrics = {
        comment_count: commentCount,
        comment_heat_count: commentHeatCount,
        views_count: viewsCount,
        heat_score: computeTemplateHeatFromRow({ views_count: viewsCount, comment_heat_count: commentHeatCount, downloads_count: downloadsCount })
    };
    if (canViewDownloads) {
        metrics.downloads_count = downloadsCount;
    }
    return metrics;
}

function getCardMetrics(cardId, { viewer = {} } = {}) {
    const row = db.prepare(
        `SELECT id, uploader_user_id, views_count, downloads_count,
                ${cardCommentCountExpr('character_cards')} AS comment_count,
                ${cardCommentHeatCountExpr('character_cards')} AS comment_heat_count
         FROM character_cards
         WHERE id = ?`
    ).get(cardId);
    if (!row) return null;
    const commentCount = Number(row.comment_count || 0);
    const commentHeatCount = getCommentHeatCount(row);
    const downloadsCount = Number(row.downloads_count || 0);
    const viewsCount = Number(row.views_count || 0);
    const canViewDownloads = Boolean(viewer.admin || (viewer.user && row.uploader_user_id === viewer.user.id));
    const metrics = {
        comment_count: commentCount,
        comment_heat_count: commentHeatCount,
        views_count: viewsCount,
        heat_score: computeCardHeatFromRow({ views_count: viewsCount, comment_heat_count: commentHeatCount, downloads_count: downloadsCount })
    };
    if (canViewDownloads) {
        metrics.downloads_count = downloadsCount;
    }
    return metrics;
}

const favoriteCountSql = '(SELECT COUNT(*) FROM card_favorites WHERE card_id = cc.id)';

function publicFavoriteCount(cardId) {
    return db.prepare(`SELECT ${favoriteCountSql} AS count FROM visible_card_catalog cc WHERE id = ? AND review_status = 'approved'`)
        .get(cardId)?.count ?? 0;
}

app.get('/api/user/favorites', authenticateUser, (req, res) => {
    const pageSize = 12;
    const requested = Math.max(1, parseInt(req.query.page, 10) || 1);
    const total = db.prepare('SELECT COUNT(*) AS n FROM card_favorites WHERE user_id = ?').get(req.user.id).n;
    const page = Math.min(requested, Math.max(1, Math.ceil(total / pageSize)));
    const rows = db.prepare(`SELECT f.card_id AS id, cc.name, cc.updated_at, cc.uploader_user_id, u.username AS uploader_username,
        u.avatar_updated_at AS uploader_avatar_at,
        cc.creator_notes, cc.description, cc.audience, cc.is_featured, cc.worldbook_entry_count, cc.has_ui_templates, cc.ui_template_count, cc.ui_template_variable_count,
        cc.views_count, cc.downloads_count, ${cardCommentCountExpr('cc')} AS comment_count,
        ${cardCommentHeatCountExpr('cc')} AS comment_heat_count,
        ${favoriteCountSql} AS favorite_count,
        ${catalogGenreSql} AS discovery_genre,
        strftime('%Y-%m-%dT%H:%M:%SZ', f.created_at) AS saved_at,
        cc.id IS NOT NULL AND f.unread_approval IS NOT NULL AS has_update,
        EXISTS (SELECT 1 FROM character_card_tags t WHERE t.card_id = cc.id AND t.tag_key = 'r18') AS is_r18
        FROM card_favorites f
        LEFT JOIN visible_card_catalog cc ON cc.id = f.card_id AND cc.review_status IN ('approved', 'unreviewed')
        ${DISCOVERY_JOIN}
        LEFT JOIN users u ON u.id = cc.uploader_user_id
        WHERE f.user_id = ? ORDER BY f.created_at DESC, f.card_id LIMIT ? OFFSET ?`)
        .all(req.user.id, pageSize, (page - 1) * pageSize);
    const items = rows.map(row => {
        const { creator_notes, description, downloads_count, views_count, comment_heat_count, comment_count, ...card } = row;
        if (card.name == null) return { ...card, tags: [] };
        const list_copy = readListCopy(row, { author: true });
        return { ...card, tags: list_copy.tags, list_copy, comment_count, heat_score: computeCardHeatFromRow(row) };
    });
    res.set('Cache-Control', 'private, no-store').json({ items, page, total, pageSize });
});

app.put('/api/user/favorites/:id', authenticateUser, (req, res) => {
    const add = db.transaction(() => {
        const card = db.prepare("SELECT COALESCE(data_hash, updated_at, reviewed_at) AS revision FROM visible_character_cards WHERE id = ? AND review_status IN ('approved', 'unreviewed')").get(req.params.id);
        if (!card) return null;
        return db.prepare('INSERT OR IGNORE INTO card_favorites (user_id, card_id, last_revision) VALUES (?, ?, ?)')
            .run(req.user.id, req.params.id, card.revision).changes;
    });
    const changed = add.immediate();
    if (changed === null) return res.status(404).json({ error: '这张卡暂不可收藏' });
    if (changed) clearCardListCache('favorite-added', false);
    res.json({ favorite: true, favorite_count: publicFavoriteCount(req.params.id) });
});

app.delete('/api/user/favorites/:id', authenticateUser, (req, res) => {
    const { changes } = db.prepare('DELETE FROM card_favorites WHERE user_id = ? AND card_id = ?').run(req.user.id, req.params.id);
    if (changes) clearCardListCache('favorite-removed', false);
    res.json({ favorite: false, favorite_count: publicFavoriteCount(req.params.id) });
});

// A stale open detail must never acknowledge a newer approval the player hasn't seen.
app.post('/api/user/favorites/:id/seen', authenticateUser, (req, res) => {
    const { id } = req.params;
    const approval = typeof req.body.reviewed_at === 'string' ? req.body.reviewed_at : null;
    db.prepare(`UPDATE card_favorites SET unread_approval = NULL WHERE user_id = ? AND card_id = ?
        AND unread_approval IS NOT NULL AND EXISTS (
            SELECT 1 FROM visible_character_cards WHERE id = ? AND review_status = 'approved' AND reviewed_at IS ?
        )`).run(req.user.id, id, id, approval);
    const favorite = !!db.prepare('SELECT 1 FROM card_favorites WHERE user_id = ? AND card_id = ?').get(req.user.id, id);
    res.set('Cache-Control', 'private, no-store').json({ favorite });
});

app.get('/api/authors/search', optionalUserAuth, guardAsync(async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const term = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!term || term.length > 80) return res.json([]);
    try {
        const excludeR18 = isGuestViewer(req) || req.query.exclude_r18 === '1';
        const templateAuthors = req.query.scope === 'public'
            ? "OR EXISTS (SELECT 1 FROM ui_templates ut WHERE ut.uploader_user_id = u.id AND ut.review_status = 'approved')"
            : '';
        const authors = await sqliteReadPool.all(`SELECT u.id, u.username FROM users u
            WHERE instr(lower(u.username), lower(?)) > 0 AND (EXISTS (
                SELECT 1 FROM visible_card_catalog cc WHERE cc.uploader_user_id = u.id
                AND cc.review_status IN ('approved','unreviewed') ${excludeR18 ? 'AND ' + NON_R18_CARD : ''}
            ) ${templateAuthors})
            ORDER BY (u.username = ? COLLATE NOCASE) DESC, (instr(lower(u.username), lower(?)) = 1) DESC,
                length(u.username), u.id LIMIT 12`, [term, term, term]);
        res.json(authors);
    } catch (err) { next(err); }
}));

app.get('/api/authors/:id', optionalUserAuth, guardAsync(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const authorId = parseAuthorId(req.params.id);
        const found = authorId && db.prepare('SELECT id, username, bio, created_at, avatar_updated_at, is_banned FROM users WHERE id = ?').get(authorId);
        if (!found) return res.status(404).json({ error: '作者不存在' });
        const { is_banned, ...author } = found;
        if (adminFromCookie(req)) author.is_banned = is_banned === 1;
        const cards = db.prepare(
            `SELECT COUNT(CASE WHEN review_status = 'approved' THEN 1 END) AS card_count,
                    COUNT(CASE WHEN review_status = 'unreviewed' THEN 1 END) AS unreviewed_count,
                    COALESCE(SUM(CASE WHEN review_status = 'approved' THEN is_featured ELSE 0 END), 0) AS featured_count
             FROM visible_card_catalog cc
             WHERE uploader_user_id = ? AND review_status IN ('approved', 'unreviewed')
             ${isGuestViewer(req) ? 'AND ' + NON_R18_CARD : ''}`
        ).get(authorId);
        const templates = db.prepare(
            `SELECT COUNT(*) AS template_count,
                    COALESCE(SUM(is_featured), 0) AS featured_count
             FROM ui_templates
             WHERE uploader_user_id = ? AND review_status = 'approved'`
        ).get(authorId);
        res.json({
            ...author,
            card_count: cards.card_count,
            unreviewed_count: cards.unreviewed_count,
            template_count: templates.template_count,
            featured_count: cards.featured_count + templates.featured_count,
            // 主页封面的编号。卡面由前端按编号取，屏蔽设置和年龄限制照常生效。
            covers: cards.card_count + cards.unreviewed_count ? await authorCovers(authorId) : [],
            follower_count: getAuthorFollowerCount(authorId),
            following: Boolean(req.user && db.prepare(
                'SELECT 1 FROM author_follows WHERE follower_user_id = ? AND author_user_id = ?'
            ).get(req.user.id, authorId)),
            // The latest tips, shown as danmaku across the header.
            recent_tips: db.prepare(
                `SELECT t.cookies, t.message, u.username AS tipper_name
                 FROM author_tips t LEFT JOIN users u ON u.id = t.tipper_user_id
                 WHERE t.author_user_id = ? AND t.status = 'success'
                 ORDER BY t.id DESC LIMIT 30`
            ).all(authorId)
        });
    } catch (err) {
        console.error('Fetch author error:', err);
        res.status(500).json({ error: '获取作者信息失败' });
    }
}));

app.post('/api/authors/:id/follow', authenticateUser, (req, res) => {
    try {
        const authorId = parseAuthorId(req.params.id);
        const author = authorId && db.prepare(
            'SELECT id, username, email, email_verified, follower_email_milestone FROM users WHERE id = ?'
        ).get(authorId);
        if (!author) return res.status(404).json({ error: '作者不存在' });
        if (author.id === req.user.id) return res.status(400).json({ error: '不能关注自己' });
        const followed = db.prepare(
            'INSERT OR IGNORE INTO author_follows (follower_user_id, author_user_id) VALUES (?, ?)'
        ).run(req.user.id, authorId).changes > 0;
        if (followed) {
            // Following again after unfollowing replaces the earlier notice instead of adding another.
            db.prepare("DELETE FROM user_notifications WHERE user_id = ? AND type = 'follow' AND actor_user_id = ?").run(authorId, req.user.id);
            addNotification({ userId: authorId, type: 'follow', actorUserId: req.user.id });
        }
        const followerCount = getAuthorFollowerCount(authorId);
        // Every tenth follower is announced to the author, each milestone only once.
        const milestone = Math.floor(followerCount / 10) * 10;
        if (followed && milestone > Number(author.follower_email_milestone || 0)) {
            db.prepare('UPDATE users SET follower_email_milestone = ? WHERE id = ?').run(milestone, authorId);
            if (userEmailBound(author)) sendFollowerMilestoneEmail({ to: author.email, username: author.username, count: followerCount });
        }
        res.json({ following: true, follower_count: followerCount });
    } catch (err) {
        console.error('Follow author error:', err);
        res.status(500).json({ error: '关注失败' });
    }
});

// 下架后作者已经改好、等复核的卡。不并进待审，只在「下架管理」标签上写数，再每天提醒一次。
const REVISED_HOLDS = `FROM card_visibility v JOIN character_card_catalog cc ON cc.id = v.card_id WHERE v.moderation_state = 'revised'`;
const revisedHoldCount = () => db.prepare(`SELECT COUNT(*) ${REVISED_HOLDS}`).pluck().get();
const beijingDay = time => Math.floor((time + 8 * 3600000) / 86400000);
// 审核员当天（北京时间）第一次读消息时写下这条，看过就不再亮；没复核完，第二天换一条新的再提醒。
// 全部处理完就收起，之后又有人改好会重新提醒。自己的卡只能由别人复核，不提醒自己。
function remindRevisedHolds(userId) {
    const names = db.prepare(`SELECT cc.name ${REVISED_HOLDS} AND cc.uploader_user_id IS NOT ? ORDER BY v.revised_at`).pluck().all(userId);
    const last = db.prepare("SELECT created_at FROM user_notifications WHERE user_id = ? AND type = 'hold_revised' ORDER BY id DESC LIMIT 1").get(userId);
    const due = names.length > 0 && (!last || beijingDay(Date.parse(last.created_at)) < beijingDay(Date.now()));
    if (due || (last && !names.length)) db.transaction(() => {
        db.prepare("DELETE FROM user_notifications WHERE user_id = ? AND type = 'hold_revised'").run(userId);
        if (due) insertNotification({ userId, type: 'hold_revised' });
    }).immediate();
    return names;
}

const RESUMED_NOTICES = { upload_resumed: '投稿冷静期提前解除，现在可以投稿了', request_resumed: '补档申请提前恢复，现在可以申请了' };

app.get('/api/notifications', authenticateUser, (req, res) => {
    try {
        const revised = isModeratorUser(req.user) ? remindRevisedHolds(req.user.id) : [];
        const readId = Number(db.prepare('SELECT notifications_read_id FROM users WHERE id = ?').get(req.user.id)?.notifications_read_id || 0);
        const rows = db.prepare(
            `SELECT n.id, n.type, n.card_id, n.template_id, n.list_id, n.created_at, tip.cookies AS tip_cookies, tip.message AS tip_message,
                    note.approval_note, note.card_name AS approval_card_name,
                    u.id AS actor_id, u.username AS actor_name, u.avatar_updated_at AS actor_avatar_at,
                    cc.name AS card_name, cc.review_status AS card_status, cc.uploader_user_id AS card_owner_id,
                    v.card_id AS restricted_id, v.moderation_reason,
                    t.title AS template_title, t.review_status AS template_status,
                    l.title AS list_title, l.status AS list_status
             FROM user_notifications n
             LEFT JOIN users u ON u.id = n.actor_user_id
             LEFT JOIN character_cards cc ON cc.id = n.card_id
             LEFT JOIN card_visibility v ON v.card_id = n.card_id
             LEFT JOIN ui_templates t ON t.id = n.template_id
             LEFT JOIN card_lists l ON l.id = n.list_id
             LEFT JOIN author_tips tip ON tip.id = n.tip_id
             LEFT JOIN card_approval_notes note ON note.id = n.approval_note_id AND note.user_id = n.user_id
             WHERE n.user_id = ?
             ORDER BY n.id DESC
             LIMIT 50`
        ).all(req.user.id);
        // The private approval message and original title survive even if its card can no longer be opened.
        const items = rows
            .filter(row => {
                if (row.type === 'card_approval_note') return row.approval_note;
                if (row.type === 'card_hold') return row.card_owner_id === req.user.id && row.moderation_reason;
                if (row.type === 'hold_revised') return revised.length > 0;
                if (RESUMED_NOTICES[row.type]) return true;
                return row.actor_id && !row.restricted_id
                    && (!row.card_id || (row.card_name && isPublicCardStatus(row.card_status)))
                    && (!row.template_id || (row.template_title && row.template_status === 'approved'))
                    && (!row.list_id || row.list_status === 'public');
            })
            .map(row => ({
                id: row.id,
                type: row.type,
                created_at: row.created_at,
                unread: row.id > readId,
                // Older open tabs read actor.username on every notification, including system messages.
                actor: { id: row.actor_id, username: row.actor_name ?? '广场审核', avatar_updated_at: row.actor_avatar_at },
                card_id: row.type === 'card_approval_note' && row.card_owner_id !== req.user.id ? null : row.card_id,
                template_id: row.template_id,
                list_id: row.list_id,
                // 没刷新的旧页面不认识这种提醒，会把 target_name 当作品名显示，所以写成一句能看懂的话。
                target_name: row.type === 'hold_revised' ? `${revised.length} 张下架的卡改好了，等复核`
                    : RESUMED_NOTICES[row.type] || row.approval_card_name || row.card_name || row.template_title || row.list_title || '',
                ...(row.type === 'hold_revised' && { count: revised.length, names: revised.slice(0, 3) }),
                ...(row.type === 'card_approval_note' && { approval_note: row.approval_note }),
                ...(row.type === 'card_hold' && { moderation_reason: row.moderation_reason }),
                tip_cookies: row.tip_cookies,
                tip_message: row.tip_message || ''
            }));
        res.set('Cache-Control', 'no-store');
        res.json({ unread: items.filter(item => item.unread).length, items });
    } catch (err) {
        console.error('Fetch notifications error:', err);
        res.status(500).json({ error: '获取通知失败' });
    }
});

app.post('/api/notifications/read', authenticateUser, (req, res) => {
    try {
        const latest = Number(db.prepare('SELECT MAX(id) AS id FROM user_notifications WHERE user_id = ?').get(req.user.id)?.id || 0);
        db.prepare('UPDATE users SET notifications_read_id = ? WHERE id = ? AND COALESCE(notifications_read_id, 0) < ?').run(latest, req.user.id, latest);
        res.json({ ok: true });
    } catch (err) {
        console.error('Read notifications error:', err);
        res.status(500).json({ error: '标记已读失败' });
    }
});

app.delete('/api/authors/:id/follow', authenticateUser, (req, res) => {
    try {
        const authorId = parseAuthorId(req.params.id);
        if (!authorId) return res.status(404).json({ error: '作者不存在' });
        db.prepare('DELETE FROM author_follows WHERE follower_user_id = ? AND author_user_id = ?').run(req.user.id, authorId);
        db.prepare("DELETE FROM user_notifications WHERE user_id = ? AND type = 'follow' AND actor_user_id = ?").run(authorId, req.user.id);
        res.json({ following: false, follower_count: getAuthorFollowerCount(authorId) });
    } catch (err) {
        console.error('Unfollow author error:', err);
        res.status(500).json({ error: '取消关注失败' });
    }
});

// 榜单只统计公开作品。工作台原来的排序仍按本人和审核权限显示。
function publicCardRanking(query) {
    return query.ranking === '1' && query.mine !== '1' && query.author === undefined
        && query.zone !== 'unreviewed' && ['hot', 'favorites', 'daily', 'weekly', 'monthly'].includes(query.sort);
}

app.get('/api/cards/counts', optionalUserAuth, guardAsync(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        let reviewedWhere = "review_status = 'approved'";
        const params = [];
        if (!publicCardRanking(req.query) && !['random', 'newest', 'releases', 'featured', 'favorites'].includes(req.query.sort)) {
            if (req.admin || isModeratorUser(req.user)) {
                reviewedWhere = "review_status != 'unreviewed'";
            } else if (req.user) {
                reviewedWhere = "review_status != 'unreviewed' AND (review_status = 'approved' OR uploader_user_id = ?)";
                params.push(req.user.id);
            }
        }
        const discovery = readCatalogFilter(req);
        if (!discovery) return res.status(400).json({ error: '屏蔽设置格式无效' });
        const from = `FROM visible_card_catalog cc ${DISCOVERY_JOIN}`;
        const filtered = discovery.conditions.map(condition => ` AND ${condition}`).join('');
        if (req.query.group === 'genre' && req.query.sort === 'newest') {
            // 一次取回题材和受众的交叉计数，两类频道使用相同的公开范围和屏蔽设置。
            const rows = await sqliteReadPool.fastAll(
                `SELECT ${catalogGenreSql} AS genre, cc.audience, COUNT(*) AS count ${from}
                 WHERE ${reviewedWhere}${filtered} GROUP BY 1, 2`, discovery.params);
            const genres = new Map();
            const audiences = { general: 0, male: 0, female: 0 };
            for (const { genre, audience, count } of rows) {
                genres.set(genre, (genres.get(genre) || 0) + count);
                audiences[parseCardAudience(audience) || 'general'] += count;
            }
            const counts = Array.from(genres, ([genre, count]) => ({ genre, count }));
            return res.json({ counts, audiences });
        }
        const reviewedQuery = sqliteReadPool.fastGet(`SELECT COUNT(*) AS count ${from} WHERE ${reviewedWhere}${filtered}`, [...params, ...discovery.params]);
        const unreviewedQuery = sqliteReadPool.fastGet(`SELECT COUNT(*) AS count ${from} WHERE review_status = 'unreviewed'${filtered}`, discovery.params);
        let templateWhere = "review_status = 'approved'";
        const templateParams = [];
        if (req.admin || isModeratorUser(req.user)) {
            templateWhere = '1 = 1';
        } else if (req.user) {
            templateWhere = "review_status = 'approved' OR uploader_user_id = ?";
            templateParams.push(req.user.id);
        }
        const [reviewedRow, unreviewedRow, uiTemplatesRow] = await Promise.all([
            reviewedQuery,
            unreviewedQuery,
            sqliteReadPool.fastGet(`SELECT COUNT(*) AS count FROM ui_templates WHERE ${templateWhere}`, templateParams)
        ]);
        const reviewed = reviewedRow.count;
        const unreviewed = unreviewedRow.count;
        const uiTemplates = uiTemplatesRow.count;
        res.json({ reviewed, unreviewed, ui_templates: uiTemplates });
    } catch (err) {
        console.error('Fetch card counts error:', err);
        res.status(500).json({ error: '获取卡片数量失败' });
    }
}));

app.get('/api/cards/tags', optionalUserAuth, guardAsync(async function listCardTags(req, res) {
    const visibilityAtStart = visibilityRevision;
    try {
        const zone = req.query.zone === 'unreviewed' ? 'unreviewed' : 'reviewed';
        const audience = parseCardAudience(req.query.audience);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 200);
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
        const revision = cardListCacheRevision;
        const publicOnly = req.query.scope === 'public';
        const cacheKey = getCardListCacheKey(req, publicOnly ? 'public-tags' : 'tags', zone, `page-${limit}-${offset}-${audience}`);
        const cached = getFreshCardListCache(cacheKey);
        if (cached) return sendCardListCache(req, res, cached);

        const whereParts = [];
        const params = [];
        if (zone === 'unreviewed') {
            whereParts.push("cc.review_status = 'unreviewed'");
        } else if (publicOnly) {
            whereParts.push("cc.review_status = 'approved'");
        } else if (req.admin || isModeratorUser(req.user)) {
            whereParts.push("cc.review_status != 'unreviewed'");
        } else if (req.user) {
            whereParts.push("(cc.review_status = 'approved' OR cc.uploader_user_id = ?)");
            whereParts.push("cc.review_status != 'unreviewed'");
            params.push(req.user.id);
        } else {
            whereParts.push("cc.review_status = 'approved'");
        }
        if (isGuestViewer(req)) whereParts.push(NON_R18_CARD);
        if (audience) {
            whereParts.push('cc.audience = ?');
            params.push(audience);
        }

        const hiddenTags = parseTagSettingValue(getSettingValue('hidden_tag_library')).map(tag => tag.toLowerCase());
        if (hiddenTags.length > 0) {
            whereParts.push(`cct.tag_key NOT IN (${hiddenTags.map(() => '?').join(', ')})`);
            params.push(...hiddenTags);
        }
        const rows = await sqliteReadPool.fastAll(
            `SELECT MIN(cct.tag) AS tag, COUNT(*) AS count, COUNT(*) OVER() AS __total_count
             FROM character_card_tags cct
             JOIN visible_card_catalog cc ON cc.id = cct.card_id
             WHERE ${whereParts.join(' AND ')}
             GROUP BY cct.tag_key
             ORDER BY count DESC, tag ASC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );
        if (visibilityAtStart !== visibilityRevision) return retryVisibilityRead(req, res, listCardTags);
        const totalCount = Number(rows[0]?.__total_count || 0);
        const tags = rows.map(row => ({ tag: row.tag, count: row.count }));
        return sendCardListCache(req, res, setCardListCache(revision === cardListCacheRevision ? cacheKey : null, tags, totalCount));
    } catch (err) {
        console.error('Fetch card tags error:', err);
        res.status(500).json({ error: '获取标签失败' });
    }
}));

// Each receipt accepts impressions only for cards issued on that page.
const recommendationReceipts = new Map();

let recommendationIndexVersion;
function rememberBounded(map, key, value, limit) {
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
}
function issueRecommendationReceipt(page) {
    const token = crypto.randomBytes(16).toString('hex');
    rememberBounded(
        recommendationReceipts,
        token,
        { expires: Date.now() + 600000, indices: new Set(page.map((r) => r.index)) },
        4096
    );
    return token;
}

app.post('/api/discovery/impressions', (req, res) => {
    const { receipt, indices } = req.body || {};
    const issued = recommendationReceipts.get(receipt);
    if (!Array.isArray(indices) || indices.length > 100) return res.sendStatus(400);
    if (!issued || issued.expires < Date.now()) return res.sendStatus(204);
    const valid = [...new Set(indices)].filter((i) => issued.indices.has(i));
    if (valid.length) {
        const add = db.prepare(`INSERT INTO recommendation_impressions(day,idx,views)
            SELECT unixepoch()/86400,idx,1 FROM recommendation_publications WHERE idx=?
            ON CONFLICT(day,idx) DO UPDATE SET views=views+1`);
        db.transaction(() => {
            for (const i of valid) add.run(i);
        })();
        for (const i of valid) issued.indices.delete(i);
    }
    if (!issued.indices.size) recommendationReceipts.delete(receipt);
    return res.sendStatus(204);
});

function recommendationHistory(query) {
    const list = (raw, limit) =>
        typeof raw === 'string' && raw.length <= 1000 && /^\d+(?:\.\d+)*$/.test(raw)
            ? raw.split('.').slice(-limit).map(Number).filter(Number.isSafeInteger)
            : [];
    if (query.rv !== recommendationIndexVersion) return { seen: '', base: 0, last: [], opened: [] };
    const seen =
        typeof query.seen === 'string' && query.seen.length <= 4096 && /^[\w-]*$/.test(query.seen)
            ? query.seen
            : '';
    const base = Number(query.base || 0);
    return {
        seen,
        base: Number.isSafeInteger(base) && base >= 0 ? base : 0,
        last: list(query.last, 100),
        opened: list(query.opened, 30)
    };
}

// Keep review counts subject to the queue's visibility filters without reading any work data.
const FREE_ZONE_CARD = 'cc.id IN (SELECT card_id FROM free_zone_cards)';
function sendReviewCount(res, row) {
    res.set('Cache-Control', 'private, no-store');
    res.set('X-Total-Count', String(row.count));
    res.set('Access-Control-Expose-Headers', 'X-Total-Count');
    return res.json([]);
}

const HOME_SHELVES = ['newest', 'releases', 'daily', 'weekly', 'monthly', 'featured'];
async function listCards(req, res, next, send = sendCardListCache) {
    const reread = () => retryVisibilityRead(req, res, () => listCards(req, res, next, send));
    const visibilityAtStart = visibilityRevision;
    try {
        const sortMode = req.query.sort || 'latest';
        const discovery = readCatalogFilter(req);
        if (!discovery) return res.status(400).json({ error: '屏蔽设置格式无效' });
        const seed = req.query.seed === undefined ? Math.floor(Date.now() / 86400000) : Number(req.query.seed);
        if (sortMode === 'random' && !Number.isSafeInteger(seed)) return res.status(400).json({ error: '随机种子须为整数' });
        const zone = req.query.zone === 'unreviewed' ? 'unreviewed' : 'reviewed';
        const idsOnly = req.query.ids_only === '1';
        const listView = req.query.view === 'list';
        const expandedExcerpt = listView && sortMode === 'releases' && req.query.excerpt === 'expanded';
        const searchQuery = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
        const workSearch = Boolean(searchQuery) && req.query.search_scope === 'work';
        const tagFilter = String(req.query.tag || '').trim().toLowerCase().slice(0, 100);
        const mineOnly = req.query.mine === '1';
        // The legacy moderator mine tab is the review queue. Personal cards are a separate request.
        const ownCards = mineOnly && req.query.owned === '1';
        const reviewQueue = mineOnly && !ownCards && (req.admin || isModeratorUser(req.user));
        // 待审分两队：收益区照常审，无收益区只看安全。不写就是两队一起。
        const queue = reviewQueue && ['free', 'revenue'].includes(req.query.queue) ? req.query.queue : '';
        const countOnly = req.query.count_only === '1';
        const drawing = sortMode === 'draw';
        const lookup = sortMode === 'lookup';
        if (lookup) {
            const ids = parseDiscoveryList(req.query.ids, id => typeof id === 'string' && id.length > 0 && id.length <= 100);
            if (!listView || mineOnly || idsOnly || !ids?.length || ids.length > 50)
                return res.status(400).json({ error: '作品列表参数无效' });
            discovery.conditions.push('cc.id IN (SELECT value FROM json_each(?))');
            discovery.params.push(JSON.stringify(ids));
        }
        if (drawing && (mineOnly || zone !== 'reviewed' || !applyDrawFilter(req.query, discovery))) {
            return res.status(400).json({ error: '抽卡范围无效' });
        }
        const catalog = mineOnly ? 'character_card_catalog' : 'visible_card_catalog';
        const authorId = parseAuthorId(req.query.author);
        if (countOnly && (!reviewQueue || idsOnly || req.query.author !== undefined || zone !== 'reviewed')) {
            return res.status(403).json({ error: '仅审核队列可查询待审数' });
        }
        const requestedLimit = parseInt(req.query.limit, 10);
        const limit = !idsOnly
            ? (Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 10)
            : 0;
        const requestedOffset = parseInt(req.query.offset, 10);
        const offset = limit && Number.isFinite(requestedOffset) && requestedOffset > 0
            ? Math.min(requestedOffset, 1000000)
            : 0;
        markPerf(req, 'cards-start', { sortMode, zone, idsOnly, limit, offset, hasSearch: Boolean(searchQuery), hasTag: Boolean(tagFilter), mineOnly });
        const filterHash = crypto.createHash('sha1').update(JSON.stringify([searchQuery, workSearch, tagFilter, mineOnly, ownCards, authorId, discovery.cacheSuffix])).digest('hex').slice(0, 12);
        // Homepage rails never paginate on the server. Only this explicit, public first page
        // skips COUNT. Keep separate cache entries for the paginated explorer and its totals.
        const ranking = publicCardRanking(req.query);
        const homeShelf = !ranking && req.query.shelf === '1' && listView && !idsOnly && !mineOnly && !authorId
            && zone === 'reviewed' && !searchQuery && !tagFilter && !discovery.byContent && !offset && limit <= 42
            && HOME_SHELVES.includes(sortMode);
        const pageKey = idsOnly ? 'ids' : `${homeShelf ? 'shelf' : listView ? 'list' : 'full'}-${limit}-${offset}`;
        const representation = `${ranking ? 'ranking-' : ''}${pageKey}-${filterHash}${expandedExcerpt ? '-expanded' : ''}`;
        // Follows change without touching the cache revision, so the "following" list is never cached.
        const cacheKey = reviewQueue || lookup || drawing || sortMode === 'following' || sortMode === 'random' ? null : getCardListCacheKey(req, sortMode, zone, representation);
        const readRevision = cardListCacheRevision;
        const cached = cacheKey && getFreshCardListCache(cacheKey);
        if (cached) {
            markPerf(req, 'cards-cache-hit', { bytes: cached.body.length, gzipBytes: cached.gzipBody?.length || 0 });
            return send(req, res, cached);
        }

        const commentCountSql = cardCommentCountExpr('cc');
        const commentHeatCountSql = cardCommentHeatCountExpr('cc');
        const heatExpr = cardHeatOrderExpr('cc');
        const periodModifier = getRankingPeriodModifier(sortMode);
        const whereParts = [...discovery.conditions];
        const params = [...discovery.params];
        const joinParams = [];
        const orderParams = [];
        let joinClause = DISCOVERY_JOIN;
        if (mineOnly) joinClause += ' LEFT JOIN card_visibility v ON v.card_id = cc.id';
        const publicNewCards = sortMode === 'newest' && zone === 'reviewed' && !mineOnly && !authorId;
        const latestPublic = sortMode === 'latest' && zone === 'reviewed' && !mineOnly && !authorId;
        const publicRecommendations = sortMode === 'random' && zone === 'reviewed' && !mineOnly && !authorId;
        // Signed-in viewers can also see pending or rejected entries. Keep them after public releases.
        let latestOrder = 'cc.created_at DESC, cc.id DESC';
        if (latestPublic) {
            latestOrder = !req.user && !req.admin
                ? 'COALESCE(cc.reviewed_at, cc.created_at) DESC, cc.id DESC'
                : "CASE WHEN cc.review_status = 'approved' THEN 0 ELSE 1 END, CASE WHEN cc.review_status = 'approved' THEN COALESCE(cc.reviewed_at, cc.created_at) ELSE cc.created_at END DESC, cc.id DESC";
        }
        let orderByClause = latestOrder;

        if (authorId) {
            // Author pages list what everyone can see, whoever is looking.
            whereParts.push(zone === 'unreviewed' ? "cc.review_status = 'unreviewed'" : "cc.review_status = 'approved'");
            whereParts.push('cc.uploader_user_id = ?');
            params.push(authorId);
        } else if (mineOnly && zone === 'reviewed') {
            // 审核队列和「我的作品」由下面的条件圈定，两个区的都要看得到。
        } else if (zone === 'unreviewed') {
            whereParts.push("cc.review_status = 'unreviewed'");
        } else if (lookup) {
            // 恢复足迹只读取公开作品的卡面，不能把待审卡带进广场。
            whereParts.push("cc.review_status IN ('approved', 'unreviewed')");
        } else if (publicRecommendations || homeShelf || ranking) {
            whereParts.push("cc.review_status = 'approved'");
        } else if (req.admin || isModeratorUser(req.user)) {
            // Admins and front-end moderators can review every status.
            whereParts.push("cc.review_status != 'unreviewed'");
        } else if (req.user) {
            whereParts.push("(cc.review_status = 'approved' OR cc.uploader_user_id = ?)");
            whereParts.push("cc.review_status != 'unreviewed'");
            params.push(req.user.id);
        } else {
            whereParts.push("cc.review_status = 'approved'");
        }

        if (mineOnly) {
            if (reviewQueue) {
                // 先用两个索引取待审新卡和待审新版，IN 保证同一张卡只出现一次。
                whereParts.push(`cc.id IN (
                    SELECT id FROM character_card_catalog WHERE review_status = 'pending'
                    UNION ALL
                    SELECT card_id FROM card_revisions WHERE status = 'pending'
                )`);
                if (queue) whereParts.push(queue === 'free' ? FREE_ZONE_CARD : `NOT (${FREE_ZONE_CARD})`);
            } else if (req.user) {
                whereParts.push('cc.uploader_user_id = ?');
                params.push(req.user.id);
            } else {
                whereParts.push('1 = 0');
            }
        }

        if (searchQuery && !workSearch) {
            const searchPattern = `%${searchQuery}%`;
            whereParts.push('cc.search_text LIKE ?');
            params.push(searchPattern);
            if (sortMode === 'latest') {
                orderByClause = `CASE WHEN LOWER(COALESCE(cc.name, '')) LIKE ? THEN 0 ELSE 1 END, ${latestOrder}`;
                orderParams.push(searchPattern);
            }
        }

        if (tagFilter) {
            joinClause += ' JOIN character_card_tags filter_tag ON filter_tag.card_id = cc.id AND filter_tag.tag_key = ?';
            joinParams.push(tagFilter);
        }

        if (drawing || lookup) {
            orderByClause = 'cc.id';
        } else if (sortMode === 'random') {
            orderByClause = 'card_shuffle_key(cc.id, ?) ASC, cc.id ASC';
            orderParams.push(seed);
        } else if (sortMode === 'newest' || sortMode === 'featured') {
            if (zone === 'reviewed' && !mineOnly && !authorId) whereParts.push("cc.review_status = 'approved'");
            if (sortMode === 'featured') whereParts.push('cc.is_featured = 1');
            orderByClause = 'julianday(cc.created_at) DESC, cc.id DESC';
            // 无收益区按进区的时间排。以前退回的旧卡改投进来，也算新上架。
            if (zone === 'unreviewed') orderByClause = 'julianday((SELECT joined_at FROM free_zone_cards z WHERE z.card_id = cc.id)) DESC, cc.id DESC';
            if (publicNewCards) {
                joinClause += ' LEFT JOIN recommendation_publications pub ON pub.card_id = cc.id';
                // A later reapproval must not move an existing work back to the new-arrival shelf.
                orderByClause = "COALESCE(julianday(NULLIF(pub.first_at, 0), 'unixepoch'), julianday(cc.created_at)) DESC, cc.id DESC";
            }
        } else if (sortMode === 'releases') {
            // Replacing a file advances latest_rank_at; editing its listing only advances updated_at.
            if (zone !== 'unreviewed') whereParts.push("cc.review_status = 'approved'");
            whereParts.push('julianday(cc.latest_rank_at) > julianday(cc.created_at)',
                'julianday(cc.latest_rank_at) <= julianday(cc.updated_at)');
            orderByClause = 'julianday(cc.latest_rank_at) DESC, cc.id DESC';
        } else if (sortMode === 'updated') {
            whereParts.push('cc.updated_at IS NOT NULL AND julianday(cc.updated_at) > julianday(cc.created_at)');
            orderByClause = 'cc.updated_at DESC, cc.created_at DESC';
        } else if (sortMode === 'following') {
            whereParts.push(`cc.uploader_user_id ${FOLLOWED_UPLOADER_SQL}`);
            params.push(req.user?.id || 0);
        } else if (sortMode === 'hot') {
            const readerFavorites = '(SELECT COUNT(*) FROM card_favorites f WHERE f.card_id = cc.id AND f.user_id IS NOT cc.uploader_user_id)';
            orderByClause = `(${heatExpr} + ${readerFavorites} * ${RANKING_FAVORITE_WEIGHT}) DESC, cc.downloads_count DESC, cc.created_at DESC, cc.id DESC`;
        } else if (sortMode === 'favorites') {
            if (zone === 'reviewed' && !mineOnly && !authorId) whereParts.push("cc.review_status = 'approved'");
            orderByClause = `${favoriteCountSql} DESC, cc.created_at DESC, cc.id DESC`;
        } else if (periodModifier) {
            orderByClause = `${cardPeriodHeatExpr('cc', periodModifier)} DESC, ${heatExpr} DESC, cc.created_at DESC, cc.id DESC`;
        }

        if (workSearch) {
            const tagQuery = searchQuery.replace(/^#(?=\S)/, '');
            const titlePosition = 'instr(lower(cc.name), ?)';
            const hasMatchingTag = 'EXISTS (SELECT 1 FROM character_card_tags t WHERE t.card_id = cc.id AND instr(t.tag_key, ?) > 0)';
            // The catalog already stores the full title, description and creator notes in lowercase.
            whereParts.push(`(instr(cc.search_text, ?) > 0 OR ${hasMatchingTag})`);
            params.push(searchQuery, tagQuery);
            if (sortMode !== 'favorites') {
                orderByClause = `CASE
                        WHEN lower(cc.name) = ? THEN 0
                        WHEN EXISTS (SELECT 1 FROM character_card_tags t WHERE t.card_id = cc.id AND t.tag_key = ?) THEN 1
                        WHEN ${titlePosition} = 1 THEN 2
                        WHEN ${titlePosition} > 0 THEN 3
                        WHEN ${hasMatchingTag} THEN 4
                        ELSE 5 END, ${orderByClause}, cc.id DESC`;
                orderParams.unshift(searchQuery, tagQuery, searchQuery, searchQuery, tagQuery);
            }
        }
        const whereClause = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
        markPerf(req, 'cards-query-built', { whereParts: whereParts.length, params: params.length });
        const useFastLane = !idsOnly && !searchQuery && !tagFilter && !authorId
            && ((!mineOnly && (sortMode === 'latest' || sortMode === 'featured'))
                || (homeShelf && (sortMode === 'newest' || sortMode === 'releases'))
                || (reviewQueue && sortMode === 'latest' && zone === 'reviewed' && (countOnly || listView)));
        const readGet = useFastLane ? sqliteReadPool.fastGet.bind(sqliteReadPool) : sqliteReadPool.get.bind(sqliteReadPool);
        const readAll = useFastLane ? sqliteReadPool.fastAll.bind(sqliteReadPool) : sqliteReadPool.all.bind(sqliteReadPool);
        let rankedDeck = null,
            rankedPage = [];
        if (publicRecommendations && !workSearch) {
            const history = recommendationHistory(req.query);
            const key = JSON.stringify([filterHash, seed, recommendationRevision, history]);
            rankedDeck = await sqliteReadPool.run('recommend', null, {
                sql: `SELECT cc.id FROM ${catalog} cc ${joinClause} ${whereClause}`,
                params: [...joinParams, ...params], seed, history, revision: recommendationRevision,
                heat: cardPeriodHeatExpr('cc', '-7 days'), key,
                offset: idsOnly ? 0 : offset, limit: idsOnly ? null : limit
            });
            if (visibilityAtStart !== visibilityRevision) return reread();
            rankedPage = rankedDeck.rows;
            if (idsOnly) return res.set('Cache-Control', 'no-store').json(rankedPage.map(row => row.id));
        }

        if (reviewQueue) res.set('X-Revised-Hold-Count', String(revisedHoldCount()));
        // 看收益区这一队时，顺带告诉审核台无收益区还有几件，不用多发一次请求。
        if (queue === 'revenue' && !searchQuery && !tagFilter && !discovery.byContent) {
            const other = await readGet(`SELECT COUNT(*) AS count FROM ${catalog} cc ${joinClause} ${whereClause.replace(`NOT (${FREE_ZONE_CARD})`, FREE_ZONE_CARD)}`,
                [...joinParams, ...params]);
            res.set('X-Free-Queue-Count', String(other.count));
        }
        const totalQuery = rankedDeck ? Promise.resolve({ count: rankedDeck.total }) : idsOnly || homeShelf
            ? Promise.resolve({ count: 0 })
            : readGet(
                `SELECT COUNT(*) AS count
                 FROM ${catalog} cc
                 ${joinClause}
                 ${whereClause}`,
                [...joinParams, ...params]
            );
        if (countOnly) {
            const totalRow = await totalQuery;
            if (visibilityAtStart !== visibilityRevision) return reread();
            return sendReviewCount(res, totalRow);
        }
        // 只在取卡面时关联作者，不给计数和抽卡 ID 池增加工作，也不在列表里读取头像文件。
        if (!idsOnly) joinClause += ' LEFT JOIN users uploader ON uploader.id = cc.uploader_user_id';
        const selectColumns = idsOnly
            ? 'cc.id'
            : `cc.id, cc.name, cc.description, cc.creator_notes, ${catalogGenreSql} AS discovery_genre,
                    cc.downloads_count, cc.uploader_user_id, uploader.username AS uploader_username, uploader.avatar_updated_at AS uploader_avatar_at,
                    cc.created_at, cc.latest_rank_at, cc.updated_at, cc.views_count, cc.is_featured, cc.review_status, cc.audience,
                    cc.reviewed_at, cc.rejection_reason, cc.uploader_ip_address,
                    ${mineOnly ? CARD_VISIBILITY_FIELDS + ',' : ''}
                    ${listView ? `${R18_CARD} AS is_r18,` : ''}
                    ${publicNewCards ? "strftime('%Y-%m-%dT%H:%M:%SZ', NULLIF(pub.first_at, 0), 'unixepoch') AS first_approved_at," : ''}
                    ${favoriteCountSql} AS favorite_count, cc.worldbook_entry_count, COALESCE(cc.has_ui_templates, 0) AS has_ui_templates,
                    COALESCE(cc.ui_template_count, 0) AS ui_template_count,
                    COALESCE(cc.ui_template_variable_count, 0) AS ui_template_variable_count,
                    ${commentCountSql} AS comment_count,
                    ${commentHeatCountSql} AS comment_heat_count`;
        const cardsQuery = rankedDeck ? readAll(
            `SELECT ${selectColumns} FROM json_each(?) page
             JOIN ${catalog} cc ON cc.id = page.value ${joinClause} ${whereClause}
             ORDER BY CAST(page.key AS INTEGER)`, [JSON.stringify(rankedPage.map(r => r.id)), ...joinParams, ...params]
        ) : readAll(
            `SELECT ${selectColumns}
             FROM ${catalog} cc
             ${joinClause}
             ${whereClause}
             ORDER BY ${orderByClause}
             ${limit ? 'LIMIT ? OFFSET ?' : ''}`,
            [...joinParams, ...params, ...orderParams, ...(limit ? [limit, offset] : [])]
        );
        const [totalRow, rawCards] = await Promise.all([totalQuery, cardsQuery]);
        if (visibilityAtStart !== visibilityRevision) return reread();
        const totalCount = homeShelf ? null : Number(totalRow.count || 0);
        // A favorite may have changed while the worker was reading the previous ranking.
        const resultCacheKey = readRevision === cardListCacheRevision ? cacheKey : null;
        markPerf(req, 'cards-db-read', { rows: rawCards.length });
        if (idsOnly) {
            const ids = rawCards.map(card => card.id);
            const newCache = setCardListCache(resultCacheKey, ids);
            markPerf(req, 'cards-cache-store', { rows: ids.length, bytes: newCache.body.length, gzipBytes: newCache.gzipBody.length, idsOnly: true });
            return send(req, res, newCache);
        }
        const receipt = rankedPage.length ? issueRecommendationReceipt(rankedPage) : null;
        const reasons = new Map(rankedPage.map(r => [r.id, r]));
        // 审核队列和作者自己的列表：带上新版的状态，卡面显示新版的名字和简介。
        const revisions = mineOnly ? listCardRevisions(rawCards) : null;
        const freeZone = mineOnly ? freeZoneAmong(rawCards) : null;
        const scans = reviewQueue ? savedCardScans(rawCards) : null;
        const cards = rawCards.map(card => {
            const revision = revisions?.get(card.id);
            if (freeZone?.has(card.id)) card.free_zone = true;
            if (scans) card.scan = scans.get(card.id + '/' + scanVersion(card, revision)) || null;
            if (mineOnly) attachReviewState(card, revision, req.user?.id);
            else if (card.review_status === 'pending' && (req.admin || isModeratorUser(req.user))) card.card_version = cardVersion(card);
            if (listView) {
                // Search and rating use the original tag grammar; display copy skips markup and credits.
                card.tags = extractCardTags(card.creator_notes);
                card.list_copy = readListCopy(card, { expanded: expandedExcerpt, author: true });
                card.is_r18 = Boolean(card.is_r18);
                delete card.description;
                delete card.creator_notes;
            }
            if (rankedDeck) {
                const row = reasons.get(card.id);
                card.recommendation_reason = row.reason;
                card.recommendation_index = row.index;
                card.recommendation_version = recommendationIndexVersion;
                card.recommendation_receipt = receipt;
            }
            return sanitizeCharacterCardForClient(
                attachUiTemplateSummary(card),
                { viewer: { admin: req.admin, user: req.user } }
            );
        });
        markPerf(req, 'cards-normalize-summary', { rows: cards.length });
        const newCache = setCardListCache(resultCacheKey, cards, totalCount);
        markPerf(req, 'cards-cache-store', { rows: cards.length, bytes: newCache.body.length, gzipBytes: newCache.gzipBody.length });
        return send(req, res, newCache);
    } catch (err) {
        console.error('Fetch cards error:', err);
        res.status(500).json({ error: '获取卡片失败' });
    }
}
app.get('/api/cards', optionalUserAuth, guardAsync(listCards));

// 首页下面几栏一次取齐，不用一栏发一个请求。每栏照旧走上面的查询、过滤和缓存，这里只把结果拼在一起。
// 哪一栏出错就整个报错，页面会改回一栏一栏地取。
app.get('/api/card-shelves', optionalUserAuth, guardAsync(async (req, res) => {
    const sorts = [...new Set(String(req.query.sorts || '').split(','))];
    if (sorts.some(sort => !HOME_SHELVES.includes(sort))) return res.status(400).json({ error: '栏目参数无效' });
    const shelves = await Promise.all(sorts.map(sort => new Promise((resolve, reject) => {
        const query = { ...req.query, sort, view: 'list', shelf: '1' };
        const answer = {
            locals: {}, statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            set() { return this; },
            json(error) { resolve({ status: this.statusCode, error }); }
        };
        listCards(Object.create(req, { query: { value: query } }), answer, null, (_req, _res, cached) => resolve({ body: cached.body })).catch(reject);
    })));
    const failed = shelves.find(shelf => shelf.body === undefined);
    if (failed) return res.status(failed.status === 200 ? 500 : failed.status).json(failed.error);
    res.set('Cache-Control', 'private, no-store');
    res.type('application/json');
    return res.end(`{${shelves.map((shelf, i) => `"${sorts[i]}":${shelf.body}`).join(',')}}`);
}));

// ============== UI Template Routes ==============
app.get('/api/ui-templates', optionalUserAuth, guardAsync(async (req, res) => {
    try {
        const sortMode = req.query.sort || 'latest';
        const searchQuery = String(req.query.q || '').trim().toLowerCase().slice(0, 100);
        const mineOnly = req.query.mine === '1';
        const authorId = parseAuthorId(req.query.author);
        const reviewQueue = mineOnly && (req.admin || isModeratorUser(req.user));
        const countOnly = req.query.count_only === '1';
        if (countOnly && (!reviewQueue || req.query.author !== undefined)) {
            return res.status(403).json({ error: '仅审核队列可查询待审数' });
        }
        const requestedLimit = parseInt(req.query.limit, 10);
        const limit = Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 10;
        const requestedOffset = parseInt(req.query.offset, 10);
        const offset = limit && Number.isFinite(requestedOffset) && requestedOffset > 0 ? Math.min(requestedOffset, 1000000) : 0;
        markPerf(req, 'ui-templates-start', { sortMode, limit, offset, hasSearch: Boolean(searchQuery), mineOnly });
        const whereParts = [];
        const params = [];
        const orderParams = [];
        let orderByClause = 'ui_templates.created_at DESC';

        if (authorId) {
            // Author pages list what everyone can see, whoever is looking.
            whereParts.push("review_status = 'approved'", 'uploader_user_id = ?');
            params.push(authorId);
        } else if (req.admin || isModeratorUser(req.user)) {
            // Admins and front-end moderators can review every status.
        } else if (req.user) {
            whereParts.push("(review_status = 'approved' OR uploader_user_id = ?)");
            params.push(req.user.id);
        } else {
            whereParts.push("review_status = 'approved'");
        }

        if (mineOnly) {
            if (reviewQueue) {
                whereParts.push("review_status = 'pending'");
            } else if (req.user) {
                whereParts.push('uploader_user_id = ?');
                params.push(req.user.id);
            } else {
                whereParts.push('1 = 0');
            }
        }

        if (searchQuery) {
            const searchPattern = `%${searchQuery}%`;
            whereParts.push("(LOWER(COALESCE(title, '')) LIKE ? OR LOWER(COALESCE(description, '')) LIKE ? OR LOWER(COALESCE(file_name, '')) LIKE ?)");
            params.push(searchPattern, searchPattern, searchPattern);
            if (sortMode === 'latest') {
                orderByClause = "CASE WHEN LOWER(COALESCE(title, '')) LIKE ? THEN 0 ELSE 1 END, created_at DESC";
                orderParams.push(searchPattern);
            }
        }

        const templateCommentCountSql = templateCommentCountExpr('ui_templates');
        const templateCommentHeatCountSql = templateCommentHeatCountExpr('ui_templates');
        const heatExpr = `((IFNULL(views_count, 0) * ${VIEW_HEAT_WEIGHT})
            + (${templateCommentHeatCountSql} * ${COMMENT_HEAT_WEIGHT})
            + (IFNULL(downloads_count, 0) * ${DOWNLOAD_HEAT_WEIGHT}))`;
        const periodModifier = getRankingPeriodModifier(sortMode);
        if (sortMode === 'featured') {
            whereParts.push('is_featured = 1');
            orderByClause = 'created_at DESC';
        } else if (sortMode === 'updated') {
            whereParts.push('updated_at IS NOT NULL AND julianday(updated_at) > julianday(created_at)');
            orderByClause = 'updated_at DESC, created_at DESC';
        } else if (sortMode === 'following') {
            whereParts.push(`uploader_user_id ${FOLLOWED_UPLOADER_SQL}`);
            params.push(req.user?.id || 0);
        } else if (sortMode === 'hot') {
            orderByClause = `${heatExpr} DESC, downloads_count DESC, created_at DESC`;
        } else if (periodModifier) {
            orderByClause = `${templatePeriodHeatExpr('ui_templates', periodModifier)} DESC, ${heatExpr} DESC, created_at DESC`;
        }

        const whereClause = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
        markPerf(req, 'ui-templates-query-built', { whereParts: whereParts.length, params: params.length });
        const useFastLane = !searchQuery && !authorId
            && ((!mineOnly && (sortMode === 'latest' || sortMode === 'featured'))
                || (reviewQueue && sortMode === 'latest'));
        const readGet = useFastLane ? sqliteReadPool.fastGet.bind(sqliteReadPool) : sqliteReadPool.get.bind(sqliteReadPool);
        const readAll = useFastLane ? sqliteReadPool.fastAll.bind(sqliteReadPool) : sqliteReadPool.all.bind(sqliteReadPool);
        const totalQuery = readGet(
            `SELECT COUNT(*) AS count
             FROM ui_templates
             ${whereClause}`,
            params
        );
        if (countOnly) return sendReviewCount(res, await totalQuery);
        const templatesQuery = readAll(
            `SELECT id, title, description, file_name, file_ext, mime_type,
                    substr(content, 1, 65536) AS content_preview_source, file_size,
                    downloads_count, views_count, is_featured, uploader_user_id, review_status, reviewed_at,
                    rejection_reason, uploader_ip_address, created_at, latest_rank_at, updated_at,
                    ${templateCommentCountSql} AS comment_count,
                    ${templateCommentHeatCountSql} AS comment_heat_count
             FROM ui_templates
             ${whereClause}
             ORDER BY ${orderByClause}
             ${limit ? 'LIMIT ? OFFSET ?' : ''}`,
            [...params, ...orderParams, ...(limit ? [limit, offset] : [])]
        );
        const [totalRow, rawTemplates] = await Promise.all([totalQuery, templatesQuery]);
        const totalCount = Number(totalRow.count || 0);
        const previewBytes = rawTemplates.reduce((sum, row) => sum + Buffer.byteLength(row.content_preview_source || '', 'utf8'), 0);
        markPerf(req, 'ui-templates-db-read', { rows: rawTemplates.length, previewBytes });
        const templates = rawTemplates.map(row => sanitizeUiTemplateRow(row, { viewer: { admin: req.admin, user: req.user } }));
        markPerf(req, 'ui-templates-sanitize', { rows: templates.length });
        res.setHeader('X-Total-Count', String(totalCount));
        res.setHeader('Access-Control-Expose-Headers', 'X-Total-Count');
        res.json(templates);
        markPerf(req, 'ui-templates-response-json', { rows: templates.length });
    } catch (err) {
        console.error('Fetch UI templates error:', err);
        res.status(500).json({ error: '获取 UI 模板失败' });
    }
}));

app.post('/api/ui-templates', requireUserOrAdmin, (req, res) => {
    try {
        const { title, description, file_name, mime_type, content } = req.body;
        const normalizedTitle = String(title || '').trim().slice(0, 120);
        const normalizedContent = typeof content === 'string' ? content : '';
        if (!normalizedTitle) return res.status(400).json({ error: '模板名称不能为空' });
        if (!normalizedContent.trim()) return res.status(400).json({ error: '模板文件内容不能为空' });

        const fileSize = Buffer.byteLength(normalizedContent, 'utf8');
        if (fileSize > MAX_UI_TEMPLATE_FILE_SIZE_BYTES) {
            return res.status(400).json({ error: `模板文件不能超过 2MB (${(fileSize / 1024 / 1024).toFixed(1)}MB)` });
        }

        const safeFileName = sanitizeUiTemplateFileName(file_name || `${normalizedTitle}.json`);
        const fileExt = getFileExt(safeFileName);
        if (fileExt !== 'json') {
            return res.status(400).json({ error: 'UI模板只支持 .json 文件' });
        }
        if (!isValidJsonContent(normalizedContent)) {
            return res.status(400).json({ error: 'JSON 模板解析失败，请检查文件内容' });
        }

        if (!req.admin) {
            const rateKey = req.user ? `user:${req.user.id}` : `ip:${getRequestIp(req)}`;
            if (!checkUploadRate(rateKey)) {
                return res.status(429).json({ error: '上传太频繁，每分钟最多上传 2 个文件，请稍后再试' });
            }
            recordUpload(rateKey);
        }

        const id = generateId();
        const now = new Date().toISOString();
        const uploaderUserId = req.user ? req.user.id : null;
        const reviewStatus = req.admin ? 'approved' : 'pending';
        const reviewedBy = req.admin ? req.admin.id : null;
        const reviewedAt = req.admin ? now : null;
        const uploaderIp = getRequestIp(req);

        const quotaFull = db.transaction(() => {
            const full = !req.admin && uploaderUserId ? templateQuotaError(uploaderUserId, Date.now()) : null;
            if (full) return full;
            db.prepare(
                `INSERT INTO ui_templates
                 (id, title, description, file_name, file_ext, mime_type, content, file_size,
                  uploader_user_id, review_status, reviewed_by_admin_id, reviewed_at, uploader_ip_address, created_at, latest_rank_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                id, normalizedTitle, String(description || '').trim().slice(0, 1000), safeFileName,
                fileExt, String(mime_type || 'application/json').slice(0, 120), normalizedContent, fileSize,
                uploaderUserId, reviewStatus, reviewedBy, reviewedAt, uploaderIp, now, now, now
            );
            if (!req.admin && uploaderUserId) recordPublicationSlot(uploaderUserId, templateSlotKey(id), Date.now(), false);
            return null;
        })();
        if (quotaFull) return res.status(429).json(quotaFull);

        const template = db.prepare('SELECT * FROM ui_templates WHERE id = ?').get(id);
        logOperation({
            userType: req.user ? 'user' : 'admin',
            userId: uploaderUserId || req.admin?.id,
            username: req.user?.username || req.admin?.username,
            action: req.admin ? 'upload_ui_template' : 'upload_ui_template_pending',
            targetType: 'ui_template',
            targetId: id,
            ip: uploaderIp,
            details: { title: normalizedTitle, file_name: safeFileName, review_status: reviewStatus }
        });
        if (reviewStatus === 'pending') {
            sendAdminReviewPendingEmail({
                itemType: 'UI模板',
                title: normalizedTitle,
                uploader: req.user?.username || '',
                ip: uploaderIp
            });
        }

        template.comment_count = 0;
        res.json([sanitizeUiTemplateRow(template, { viewer: { admin: req.admin, user: req.user } }), { pending_review: reviewStatus === 'pending' }]);
    } catch (err) {
        console.error('Create UI template error:', err);
        res.status(500).json({ error: '创建 UI 模板失败' });
    }
});

app.put('/api/admin/ui-templates/:id/review', requireModeration, (req, res) => {
    try {
        const status = String(req.body.status || '').trim();
        const reason = String(req.body.reason || '').trim();
        if (!['approved', 'rejected'].includes(status)) {
            return res.status(400).json({ error: '无效的审核状态' });
        }
        if (reviewTextTooLong(reason)) return res.status(400).json({ error: `退回原因最多 ${REVIEW_TEXT_MAX} 字` });
        const template = db.prepare(
            `SELECT ut.id, ut.title, ut.review_status, ut.uploader_user_id,
                    u.username, u.email, u.email_verified
             FROM ui_templates ut
             LEFT JOIN users u ON ut.uploader_user_id = u.id
             WHERE ut.id = ?`
        ).get(req.params.id);
        if (!template) return res.status(404).json({ error: '模板不存在' });
        const now = new Date().toISOString();
        const reviewAndReward = db.transaction(() => {
            db.prepare(
                `UPDATE ui_templates
                 SET review_status = ?, reviewed_by_admin_id = ?, reviewed_at = ?, rejection_reason = ?
                 WHERE id = ?`
            ).run(status, req.admin?.id || null, now, status === 'rejected' ? reason : null, req.params.id);
            if (status === 'approved') {
                db.prepare('UPDATE card_publication_slots SET approved = 1 WHERE card_id = ?').run(templateSlotKey(req.params.id));
            } else {
                db.prepare('DELETE FROM card_publication_slots WHERE card_id = ? AND approved = 0').run(templateSlotKey(req.params.id));
            }

            if (status === 'approved' && template.review_status !== 'approved' && template.uploader_user_id) {
                db.prepare('UPDATE users SET download_credits = download_credits + 3 WHERE id = ?').run(template.uploader_user_id);
            }
            if (status !== 'approved' && template.review_status === 'approved' && template.uploader_user_id) {
                db.prepare('UPDATE users SET download_credits = MAX(0, download_credits - 3) WHERE id = ?').run(template.uploader_user_id);
            }
        });
        reviewAndReward();

        const updated = db.prepare('SELECT * FROM ui_templates WHERE id = ?').get(req.params.id);
        const actor = getModerationActor(req);
        logOperation({
            userType: actor.userType,
            userId: actor.userId,
            username: actor.username,
            action: req.admin
                ? (status === 'approved' ? 'admin_approve_ui_template' : 'admin_reject_ui_template')
                : (status === 'approved' ? 'moderator_approve_ui_template' : 'moderator_reject_ui_template'),
            targetType: 'ui_template',
            targetId: req.params.id,
            ip: getRequestIp(req),
            details: {
                title: template.title,
                reason: status === 'rejected' ? reason : undefined,
                reviewer_type: actor.reviewerType,
                reviewer_id: actor.userId,
                reviewer_username: actor.username
            }
        });
        if (userEmailBound(template)) {
            sendReviewResultEmail({
                to: template.email,
                username: template.username,
                itemType: 'UI模板',
                title: template.title,
                status,
                reason: status === 'rejected' ? reason : ''
            });
        }
        Object.assign(updated, getUiTemplateCommentCounts(req.params.id));
        res.json({ template: sanitizeUiTemplateRow(updated, { viewer: { admin: req.admin, user: req.user } }) });
    } catch (err) {
        console.error('Review UI template error:', err);
        res.status(500).json({ error: '审核模板失败' });
    }
});

app.put('/api/ui-templates/:id/feature', authenticateAdmin, (req, res) => {
    try {
        const { id } = req.params;
        const template = db.prepare(
            `SELECT ut.id, ut.title, ut.is_featured,
                    u.username, u.email, u.email_verified
             FROM ui_templates ut
             LEFT JOIN users u ON ut.uploader_user_id = u.id
             WHERE ut.id = ?`
        ).get(id);
        if (!template) return res.status(404).json({ error: '模板不存在' });

        const newFeatured = template.is_featured ? 0 : 1;
        db.prepare('UPDATE ui_templates SET is_featured = ? WHERE id = ?').run(newFeatured, id);

        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: newFeatured ? 'feature_ui_template' : 'unfeature_ui_template',
            targetType: 'ui_template',
            targetId: id,
            ip: getRequestIp(req),
            details: { title: template.title }
        });
        if (newFeatured && userEmailBound(template)) {
            sendFeaturedNotificationEmail({
                to: template.email,
                username: template.username,
                itemType: 'UI模板',
                title: template.title
            });
        }

        res.json({ id, is_featured: newFeatured });
    } catch (err) {
        console.error('Feature UI template error:', err);
        res.status(500).json({ error: '操作失败' });
    }
});

app.put('/api/ui-templates/:id', requireUserOrAdmin, (req, res) => {
    try {
        const template = db.prepare('SELECT * FROM ui_templates WHERE id = ?').get(req.params.id);
        if (!template) return res.status(404).json({ error: '模板不存在' });
        const isOwner = req.user && template.uploader_user_id === req.user.id;
        if (!req.admin && !isOwner) return res.status(403).json({ error: '无权编辑此模板' });

        const fields = [];
        const values = [];
        const setField = (name, value) => {
            fields.push(`${name} = ?`);
            values.push(value);
        };
        const hasContentUpdate = Object.prototype.hasOwnProperty.call(req.body, 'content');
        const hasFileNameUpdate = Object.prototype.hasOwnProperty.call(req.body, 'file_name');
        const hasMimeTypeUpdate = Object.prototype.hasOwnProperty.call(req.body, 'mime_type');
        const shouldRefreshLatestRank = hasContentUpdate;
        // 编辑框每次都会带上名称和简介，所以要和原来的比，真变了才算改动。
        const titleChanged = Object.prototype.hasOwnProperty.call(req.body, 'title')
            && String(req.body.title || '').trim().slice(0, 120) !== String(template.title || '');
        const descriptionChanged = Object.prototype.hasOwnProperty.call(req.body, 'description')
            && String(req.body.description || '').trim().slice(0, 1000) !== String(template.description || '');

        if (Object.prototype.hasOwnProperty.call(req.body, 'title')) {
            const title = String(req.body.title || '').trim().slice(0, 120);
            if (!title) return res.status(400).json({ error: '模板名称不能为空' });
            setField('title', title);
        }
        if (Object.prototype.hasOwnProperty.call(req.body, 'description')) {
            setField('description', String(req.body.description || '').trim().slice(0, 1000));
        }
        if (hasContentUpdate || hasFileNameUpdate) {
            const safeFileName = hasFileNameUpdate
                ? sanitizeUiTemplateFileName(req.body.file_name || template.file_name)
                : sanitizeUiTemplateFileName(template.file_name || 'ui-template.json');
            const fileExt = getFileExt(safeFileName);
            if (fileExt !== 'json') {
                return res.status(400).json({ error: 'UI模板只支持 .json 文件' });
            }
            const nextContent = hasContentUpdate ? req.body.content : template.content;
            if (!isValidJsonContent(nextContent)) {
                return res.status(400).json({ error: 'JSON 模板解析失败，请检查文件内容' });
            }
        }
        if (hasContentUpdate) {
            const content = typeof req.body.content === 'string' ? req.body.content : '';
            if (!content.trim()) return res.status(400).json({ error: '模板文件内容不能为空' });
            const fileSize = Buffer.byteLength(content, 'utf8');
            if (fileSize > MAX_UI_TEMPLATE_FILE_SIZE_BYTES) {
                return res.status(400).json({ error: '模板文件不能超过 2MB' });
            }
            setField('content', content);
            setField('file_size', fileSize);
        }
        if (hasFileNameUpdate) {
            const safeFileName = sanitizeUiTemplateFileName(req.body.file_name || template.file_name);
            setField('file_name', safeFileName);
            setField('file_ext', getFileExt(safeFileName));
        }
        if (hasMimeTypeUpdate) {
            setField('mime_type', String(req.body.mime_type || template.mime_type || 'application/json').slice(0, 120));
        }

        // 作者改了名称、简介或文件都要重新审核：名称和简介会原样展示给所有人。
        // 12/20 就有人用盗来的账号只改简介，把脚本放进了已公开的模板。
        const changed = [titleChanged && '名称', descriptionChanged && '简介', hasContentUpdate && '文件'].filter(Boolean);
        const reviewReset = !req.admin && changed.length > 0;
        // 被退回的模板改完重新送审，和卡一样要重新占名额；已公开的模板修改不另占。
        const reserveSlot = reviewReset && template.review_status === 'rejected' && Boolean(req.user)
            && !db.prepare('SELECT 1 FROM card_publication_slots WHERE card_id = ?').get(templateSlotKey(template.id));
        if (reserveSlot) {
            const full = templateQuotaError(req.user.id, Date.now());
            if (full) return res.status(429).json(full);
        }
        if (reviewReset) {
            setField('review_status', 'pending');
            setField('reviewed_by_admin_id', null);
            setField('reviewed_at', null);
            setField('rejection_reason', null);
        }

        if (fields.length === 0) return res.status(400).json({ error: '无更新内容' });
        const editTime = new Date().toISOString();
        setField('updated_at', editTime);
        if (shouldRefreshLatestRank) {
            setField('latest_rank_at', editTime);
        }
        values.push(req.params.id);
        db.prepare(`UPDATE ui_templates SET ${fields.join(', ')} WHERE id = ?`).run(...values);
        if (reserveSlot) recordPublicationSlot(req.user.id, templateSlotKey(template.id), Date.now(), false);

        const updated = db.prepare('SELECT * FROM ui_templates WHERE id = ?').get(req.params.id);
        Object.assign(updated, getUiTemplateCommentCounts(req.params.id));
        logOperation({
            userType: req.admin ? 'admin' : 'user',
            userId: req.admin?.id || req.user?.id,
            username: req.admin?.username || req.user?.username,
            action: 'edit_ui_template',
            targetType: 'ui_template',
            targetId: req.params.id,
            ip: getRequestIp(req),
            details: { title: updated.title, changed, review_reset: reviewReset || undefined, refreshed_latest_rank: shouldRefreshLatestRank }
        });
        res.json({ template: sanitizeUiTemplateRow(updated, { viewer: { admin: req.admin, user: req.user }, includeContent: true }) });
    } catch (err) {
        console.error('Update UI template error:', err);
        res.status(500).json({ error: '更新 UI 模板失败' });
    }
});

app.delete('/api/ui-templates/:id', requireUserOrAdmin, (req, res) => {
    try {
        const template = db.prepare(
            `SELECT id, title, uploader_user_id, review_status, views_count, downloads_count,
                    ${templateCommentHeatCountExpr('ui_templates')} AS comment_heat_count
             FROM ui_templates WHERE id = ?`
        ).get(req.params.id);
        if (!template) return res.status(404).json({ error: '模板不存在' });
        const isOwner = req.user && template.uploader_user_id === req.user.id;
        const isModerator = isModeratorUser(req.user);
        if (!req.admin && !isModerator && !isOwner) return res.status(403).json({ error: '无权删除此模板' });

        const deleteAndReclaim = db.transaction(() => {
            db.prepare('DELETE FROM ui_templates WHERE id = ?').run(req.params.id);
            // 首次过审前删除返还名额；已过审的删了也不还，和卡一样。
            db.prepare('DELETE FROM card_publication_slots WHERE card_id = ? AND approved = 0').run(templateSlotKey(req.params.id));
            if (template.uploader_user_id && template.review_status === 'approved') {
                db.prepare('UPDATE users SET download_credits = MAX(0, download_credits - 3) WHERE id = ?').run(template.uploader_user_id);
            }
            return retainDeletedContentHeat(template);
        });
        const retainedHeat = deleteAndReclaim();
        logOperation({
            userType: req.admin ? 'admin' : 'user',
            userId: req.admin?.id || req.user?.id,
            username: req.admin?.username || req.user?.username,
            action: req.admin ? 'admin_delete_ui_template' : (isModerator ? 'moderator_delete_ui_template' : 'delete_ui_template'),
            targetType: 'ui_template',
            targetId: req.params.id,
            ip: getRequestIp(req),
            details: { title: template.title, retained_heat: retainedHeat }
        });
        res.json([{ id: req.params.id }]);
    } catch (err) {
        console.error('Delete UI template error:', err);
        res.status(500).json({ error: '删除模板失败' });
    }
});

app.get('/api/ui-templates/:id', optionalUserAuth, (req, res) => {
    try {
        markPerf(req, 'ui-template-detail-start', { id: req.params.id });
        const template = db.prepare(
            `SELECT ui_templates.*, u.username AS uploader_username, u.avatar_updated_at AS uploader_avatar_at,
                    EXISTS(SELECT 1 FROM author_follows f WHERE f.author_user_id = ui_templates.uploader_user_id AND f.follower_user_id = ?) AS uploader_followed,
                    (SELECT COUNT(*) FROM author_follows f WHERE f.author_user_id = ui_templates.uploader_user_id) AS uploader_follower_count
             FROM ui_templates
             LEFT JOIN users u ON u.id = ui_templates.uploader_user_id
             WHERE ui_templates.id = ?`
        ).get(req.user?.id || 0, req.params.id);
        markPerf(req, 'ui-template-detail-db-read', { found: Boolean(template), contentBytes: template ? Buffer.byteLength(template.content || '', 'utf8') : 0 });
        if (!template) return res.status(404).json({ error: '模板不存在' });
        const canView = template.review_status === 'approved'
            || (req.admin && req.admin.id)
            || isModeratorUser(req.user)
            || (req.user && template.uploader_user_id === req.user.id);
        if (!canView) return res.status(404).json({ error: '模板不存在' });
        template.already_downloaded = Boolean(req.user && db.prepare(
            'SELECT 1 FROM ui_template_downloads WHERE template_id = ? AND user_id = ? LIMIT 1'
        ).get(req.params.id, req.user.id));

        if (!req.admin && !isModeratorUser(req.user) && !(req.user && template.uploader_user_id === req.user.id)) {
            const viewLimit = recordAccountViewHeat(req, 'ui_template', req.params.id);
            markPerf(req, 'ui-template-detail-view-limit', viewLimit);
            if (viewLimit.counted) {
                db.prepare('UPDATE ui_templates SET views_count = views_count + 1 WHERE id = ?').run(req.params.id);
                template.views_count = (template.views_count || 0) + 1;
                markPerf(req, 'ui-template-detail-view-incremented', { viewsCount: template.views_count });
            }
        }
        Object.assign(template, getUiTemplateCommentCounts(req.params.id));
        markPerf(req, 'ui-template-detail-comments-counted');

        res.json(sanitizeUiTemplateRow(template, { includeContent: true, viewer: { admin: req.admin, user: req.user } }));
        markPerf(req, 'ui-template-detail-response-json');
    } catch (err) {
        console.error('Fetch UI template detail error:', err);
        res.status(500).json({ error: '获取 UI 模板详情失败' });
    }
});

function prepareUiTemplateDownload(req, templateId) {
    const template = db.prepare('SELECT * FROM ui_templates WHERE id = ?').get(templateId);
    if (!template) {
        const error = new Error('模板不存在');
        error.statusCode = 404;
        throw error;
    }
    const isOwner = req.user && template.uploader_user_id === req.user.id;
    const isModerator = isModeratorUser(req.user);
    if (template.review_status !== 'approved' && !req.admin && !isModerator && !isOwner) {
        const error = new Error('模板不存在');
        error.statusCode = 404;
        throw error;
    }

    let newCredits = null;
    let downloadCounted = false;
    let previouslyDownloaded = false;
    const recordDownload = db.transaction(() => {
        if (req.user && !isOwner && !isModerator) {
            previouslyDownloaded = Boolean(db.prepare(
                'SELECT 1 FROM ui_template_downloads WHERE template_id = ? AND user_id = ? LIMIT 1'
            ).get(templateId, req.user.id));
        }
        if (!req.admin && !isModerator) {
            if (!isOwner && !previouslyDownloaded) {
                const result = db.prepare('UPDATE users SET download_credits = download_credits - 1 WHERE id = ? AND download_credits > 0').run(req.user.id);
                if (result.changes === 0) {
                    const error = new Error('下载次数不足');
                    error.statusCode = 403;
                    throw error;
                }
            }
            newCredits = db.prepare('SELECT download_credits FROM users WHERE id = ?').get(req.user.id)?.download_credits ?? null;
        }

        if (!isOwner && !req.admin && !isModerator && !previouslyDownloaded) {
            const inserted = db.prepare(
                `INSERT OR IGNORE INTO ui_template_downloads (template_id, user_id)
                 VALUES (?, ?)`
            ).run(templateId, req.user.id);
            if (inserted.changes > 0) {
                db.prepare('UPDATE ui_templates SET downloads_count = downloads_count + 1 WHERE id = ?').run(templateId);
                downloadCounted = true;
            }
        }
    });
    recordDownload();

    const latestDownloads = db.prepare('SELECT downloads_count FROM ui_templates WHERE id = ?').get(templateId)?.downloads_count ?? template.downloads_count ?? 0;
    return { template, newCredits, downloadCounted, downloadsCount: latestDownloads, previouslyDownloaded };
}

app.get('/api/ui-templates/:id/download', requireUserOrAdmin, (req, res) => {
    try {
        const { template } = prepareUiTemplateDownload(req, req.params.id);
        logOperation({
            userType: req.admin ? 'admin' : 'user',
            userId: req.admin?.id || req.user?.id,
            username: req.admin?.username || req.user?.username,
            action: 'download_ui_template',
            targetType: 'ui_template',
            targetId: req.params.id,
            ip: getRequestIp(req)
        });

        const fileName = sanitizeUiTemplateFileName(template.file_name || `${template.title}.ui`);
        res.setHeader('Content-Type', template.mime_type || 'text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', createAttachmentDisposition(fileName));
        res.send(template.content);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ error: err.message });
        }
        console.error('Download UI template error:', err);
        res.status(500).json({ error: '下载模板失败' });
    }
});

app.post('/api/ui-templates/:id/download', requireUserOrAdmin, (req, res) => {
    try {
        const result = prepareUiTemplateDownload(req, req.params.id);
        logOperation({
            userType: req.admin ? 'admin' : 'user',
            userId: req.admin?.id || req.user?.id,
            username: req.admin?.username || req.user?.username,
            action: 'download_ui_template',
            targetType: 'ui_template',
            targetId: req.params.id,
            ip: getRequestIp(req)
        });

        res.json({
            success: true,
            new_credits: result.newCredits,
            download_counted: result.downloadCounted,
            downloads_count: result.downloadsCount,
            previously_downloaded: result.previouslyDownloaded,
            download_url: `/api/ui-templates/${encodeURIComponent(req.params.id)}/download/file`
        });
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ error: err.message });
        }
        console.error('Prepare UI template download error:', err);
        res.status(500).json({ error: '下载模板失败' });
    }
});

app.get('/api/ui-templates/:id/download/file', optionalUserAuth, (req, res) => {
    try {
        const template = db.prepare('SELECT id, title, file_name, mime_type, content, review_status, uploader_user_id FROM ui_templates WHERE id = ?').get(req.params.id);
        if (!template) return res.status(404).json({ error: '模板不存在' });
        const canView = template.review_status === 'approved'
            || (req.admin && req.admin.id)
            || isModeratorUser(req.user)
            || (req.user && template.uploader_user_id === req.user.id);
        if (!canView) {
            return res.status(404).json({ error: '模板不存在' });
        }

        const fileName = sanitizeUiTemplateFileName(template.file_name || `${template.title}.ui`);
        res.set('Content-Type', template.mime_type || 'text/plain; charset=utf-8');
        res.set('Cache-Control', 'no-store');
        res.set('Content-Disposition', createAttachmentDisposition(fileName));
        res.send(template.content);
    } catch (err) {
        console.error('Download UI template file error:', err);
        res.status(500).json({ error: '下载模板失败' });
    }
});

function buildPlaceholderSvg(name, seed, width, height, fontSize) {
    const initial = Array.from(String(name || '?').trim())[0] || '?';
    const firstChar = initial.replace(/[\u0000-\u001f\ud800-\udfff\ufffe\uffff]/u, '?')
        .replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;');
    const colors = ['#6366f1', '#8b5cf6', '#ec4899', '#f43f5e', '#f97316', '#14b8a6', '#3b82f6', '#10b981'];
    const key = String(seed || name || '?');
    const colorIndex = Array.from(key).reduce((sum, char) => sum + char.charCodeAt(0), 0) % colors.length;
    const color = colors[colorIndex];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <rect width="${width}" height="${height}" fill="${color}"/>
        <text x="${width / 2}" y="${height / 2 + fontSize * 0.08}" font-size="${fontSize}" fill="white" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif">${firstChar}</text>
    </svg>`;
}

function isCorruptedAvatarUrl(avatarUrl, cardId) {
    if (!avatarUrl) return false;
    const normalized = String(avatarUrl).trim();
    if (!normalized) return false;
    if (normalized.startsWith('blob:') || normalized.startsWith('file:')) return true;
    return new RegExp(`/api/cards/${cardId}/(?:avatar|thumbnail|preview-image)(?:\\?.*)?$`, 'i').test(normalized);
}

function sanitizeAvatarUrl(avatarUrl, cardId) {
    if (!avatarUrl) return '';
    const normalized = String(avatarUrl).trim();
    if (!normalized || isCorruptedAvatarUrl(normalized, cardId)) return '';
    if (normalized.startsWith('data:')) return normalized;
    if (/^https?:\/\//i.test(normalized)) return normalized;
    return '';
}

function parseDataUrlAsset(dataUrl) {
    const match = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
    if (!match) {
        throw new Error('无效的 data URL');
    }
    return {
        buffer: Buffer.from(match[2], 'base64'),
        contentType: match[1],
        cacheControl: 'public, max-age=604800, immutable'
    };
}

// 外链封面只连公网地址（见 remote-fetch.js）：12/20 有人把待审卡的封面改成 0.0.0.0 的各个端口，借服务器扫自己的端口。
// 被拦下的写一行日志，方便以后查是谁、指向了哪里。
async function fetchRemoteAvatarAsset(url) {
    for (let attempt = 0; attempt <= MAX_REMOTE_FETCH_RETRIES; attempt++) {
        try {
            const result = await fetchPublicResource(url, {
                timeoutMs: REMOTE_FETCH_TIMEOUT_MS,
                maxBytes: MAX_REMOTE_IMAGE_BYTES,
                headers: {
                    'User-Agent': 'RP-Forum-ImageProxy/1.0',
                    Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1'
                }
            });
            return {
                buffer: result.buffer,
                contentType: result.headers['content-type'] || 'application/octet-stream',
                cacheControl: result.headers['cache-control'] || 'public, max-age=86400'
            };
        } catch (error) {
            if (error.blocked) {
                let where = '';
                try { where = new URL(url).host; } catch { where = String(url).slice(0, 80); }
                console.warn(`[RemoteCover] blocked ${where.replace(/[^\w.:\[\]-]/g, '?').slice(0, 120)}: ${error.message}`);
            }
            if (!(attempt < MAX_REMOTE_FETCH_RETRIES && error.retryable)) throw error;
        }
    }
    throw new Error('远程图片请求失败');
}

async function resolveAvatarAsset(avatarUrl) {
    if (!avatarUrl) return null;
    if (avatarUrl.startsWith('data:')) {
        return parseDataUrlAsset(avatarUrl);
    }
    return fetchRemoteAvatarAsset(avatarUrl);
}

function sanitizeDownloadFilename(name) {
    const normalizedName = String(name || 'character-card')
        .trim()
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '') || 'character-card';
    const baseName = normalizedName
        .replace(/\.(png|jpe?g|webp|gif|bmp|svg)$/i, '')
        .slice(0, 120) || 'character-card';
    return `${baseName}.png`;
}

function createAttachmentDisposition(filename) {
    const asciiFallback = filename
        .replace(/[^\x20-\x7E]/g, '_')
        .replace(/["]/g, '_') || 'character-card.png';
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function cardCoverPng(source, validatePng = false) {
    const asset = await resolveAvatarAsset(source);
    const isPng = String(asset.contentType || '').toLowerCase().includes('png')
        && asset.buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
    if (isPng) {
        // 验证新版图片能解码，仍沿用原始 PNG 字节及水印。
        if (validatePng && sharp) await sharp(asset.buffer).resize(1, 1).raw().toBuffer();
        return asset.buffer;
    }
    if (!sharp) throw new Error('sharp 不可用，无法转换下载卡图片');
    return sharp(asset.buffer).png().toBuffer();
}

async function buildCardDownloadFile(card, revisionRequest = null) {
    const source = sanitizeAvatarUrl(card.avatar_url, card.id);
    const payload = sanitizeCardDataForStorage(card.data).value;
    // 待审稿与队列缩略图保持一致。只尝试随卡图片，失败时仍导出本次送审的内容。
    if (source && !revisionRequest) return buildCardPng(await cardCoverPng(source), payload);
    if (source && source.startsWith('data:')) {
        try {
            return buildCardPng(await cardCoverPng(source, true), payload);
        } catch (error) {
            reportRequestFailure(revisionRequest, 'revision-download-invalid', error);
        }
    } else if (source) {
        reportRequestFailure(revisionRequest, 'revision-download-external');
    }
    if (!sharp) throw new Error('sharp 不可用，无法生成下载卡图片');
    const placeholder = buildPlaceholderSvg(card.name, card.id, 800, 1067, 320);
    return buildCardPng(await sharp(Buffer.from(placeholder)).png().toBuffer(), payload);
}

const CARD_DOWNLOAD_CACHE_VERSION = 'card-download-v3';
const CARD_DOWNLOAD_CACHE_DIR = path.join(SERVER_DATA_DIR, 'card-download-cache');
const CARD_DOWNLOAD_MEMORY_MAX = 50;
const cardDownloadCache = new Map();
const cardDownloadBuildPromises = new Map();

function rememberCardDownload(cacheKey, buffer) {
    cardDownloadCache.delete(cacheKey);
    while (cardDownloadCache.size >= CARD_DOWNLOAD_MEMORY_MAX) {
        cardDownloadCache.delete(cardDownloadCache.keys().next().value);
    }
    cardDownloadCache.set(cacheKey, buffer);
    return buffer;
}

function makeCardDownloadCacheKey(card) {
    const signature = crypto.createHash('sha1')
        .update(CARD_DOWNLOAD_CACHE_VERSION)
        .update('\0')
        .update(String(card.id || ''))
        .update('\0')
        .update(String(card.avatar_url || ''))
        .update('\0')
        .update(JSON.stringify(card.data ?? null))
        .digest('hex')
        .slice(0, 24);
    return `${getCardCacheFilePrefix(card.id)}-${signature}.${CARD_DOWNLOAD_CACHE_VERSION}.png`;
}

async function getCardDownloadFile(card) {
    const cacheKey = makeCardDownloadCacheKey(card);
    if (cardDownloadCache.has(cacheKey)) return rememberCardDownload(cacheKey, cardDownloadCache.get(cacheKey));

    const cachePath = path.join(CARD_DOWNLOAD_CACHE_DIR, cacheKey);
    try {
        const cached = await fs.promises.readFile(cachePath);
        return rememberCardDownload(cacheKey, cached);
    } catch {}

    if (cardDownloadBuildPromises.has(cacheKey)) return cardDownloadBuildPromises.get(cacheKey);
    const buildPromise = buildCardDownloadFile(card).then((buffer) => {
        rememberCardDownload(cacheKey, buffer);
        fs.promises.mkdir(CARD_DOWNLOAD_CACHE_DIR, { recursive: true })
            .then(() => fs.promises.writeFile(cachePath, buffer))
            .catch(err => console.warn('[CardDownload] cache write failed:', err.message));
        return buffer;
    }).finally(() => cardDownloadBuildPromises.delete(cacheKey));
    cardDownloadBuildPromises.set(cacheKey, buildPromise);
    return buildPromise;
}

function clearCardDownloadCache(cardId) {
    const prefix = `${getCardCacheFilePrefix(cardId)}-`;
    for (const key of cardDownloadCache.keys()) {
        if (key.startsWith(prefix)) cardDownloadCache.delete(key);
    }
    clearCardCacheFiles(CARD_DOWNLOAD_CACHE_DIR, cardId, 'card-download');
}

function warmCardDownloadCache(cardId) {
    setImmediate(() => {
        const card = db.prepare('SELECT id, name, avatar_url, data FROM character_cards WHERE id = ?').get(cardId);
        if (!card) return;
        try {
            card.data = card.data ? JSON.parse(card.data) : null;
        } catch {
            card.data = null;
        }
        getCardDownloadFile(card).catch(err => console.warn('[CardDownload] warmup failed:', err.message));
    });
}

function cacheThumbnail(cardId, body, contentType, cacheControl, cacheKey = '') {
    if (thumbnailCache.size >= THUMBNAIL_MAX_CACHE) {
        const firstKey = thumbnailCache.keys().next().value;
        thumbnailCache.delete(firstKey);
    }
    thumbnailCache.set(cardId, { body, contentType, cacheControl, cacheKey });
}

function getCachedThumbnail(cardId, expectedCacheKey = '') {
    const cached = thumbnailCache.get(cardId);
    if (!cached) return null;
    if (expectedCacheKey && cached.cacheKey !== expectedCacheKey) {
        thumbnailCache.delete(cardId);
        return null;
    }
    thumbnailCache.delete(cardId);
    thumbnailCache.set(cardId, cached);
    return cached;
}

function clearCardImageCaches(cardId) {
    thumbnailCache.delete(cardId);
    THUMBNAIL_VARIANT_WIDTHS.forEach(width => thumbnailCache.delete(`${cardId}@w${width}`));
    previewImageCache.delete(cardId);
    clearCardDownloadCache(cardId);
    clearCardCacheFiles(THUMBNAIL_CACHE_DIR, cardId, 'thumbnail');
    clearCardCacheFiles(PREVIEW_IMAGE_CACHE_DIR, cardId, 'preview-image');
}

app.get('/api/cards/:id/avatar', optionalUserAuth, requireVisibleCardAsset, guardAsync(async (req, res) => {
    markPerf(req, 'avatar-redirect-start', { cardId: req.params.id });
    const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    const target = `/api/cards/${encodeURIComponent(req.params.id)}/thumbnail${query}`;
    markPerf(req, 'avatar-redirect', { target });
    res.redirect(302, target);
}));

// Thumbnail endpoint - compressed preview for card listing and detail cover.
const thumbnailCache = new Map();
const THUMBNAIL_MAX_CACHE = Math.max(100, parseInt(process.env.THUMBNAIL_MAX_CACHE || '1200', 10) || 1200);
const thumbnailBuildPromises = new Map();
const THUMBNAIL_CACHE_DIR = path.join(SERVER_DATA_DIR, 'thumbnail-cache');
const THUMBNAIL_CACHE_VERSION = 'thumbnail-v3-w800-q84';
// Smaller copies for the plaza (?w=480 for tiles, ?w=240 for the audience gate); 800 stays the default for the detail view.
const THUMBNAIL_VARIANT_WIDTHS = new Set([240, 352, 480]);
const previewImageCache = new Map();
const PREVIEW_IMAGE_MAX_CACHE = 300;
const previewImageBuildPromises = new Map();
const PREVIEW_IMAGE_CACHE_DIR = path.join(SERVER_DATA_DIR, 'preview-image-cache');
const PREVIEW_IMAGE_CACHE_VERSION = 'preview-image-v2-w800-q84';
const REMOTE_FETCH_TIMEOUT_MS = 5000;
const MAX_REMOTE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_REMOTE_FETCH_RETRIES = 2;

function getCardCacheFilePrefix(cardId) {
    return String(cardId || 'card').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'card';
}

function clearCardCacheFiles(cacheDir, cardId, label) {
    try {
        if (!fs.existsSync(cacheDir)) return;
        const prefix = `${getCardCacheFilePrefix(cardId)}-`;
        let removed = 0;
        for (const entry of fs.readdirSync(cacheDir, { withFileTypes: true })) {
            if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
            fs.rmSync(path.join(cacheDir, entry.name), { force: true });
            removed += 1;
        }
        if (removed > 0) console.info(`[ImageCache] cleared ${removed} ${label} file(s) for card=${cardId}`);
    } catch (err) {
        console.warn(`[ImageCache] failed to clear ${label} files for card=${cardId}:`, err.message);
    }
}

function ensureImageCacheVersion(cacheDir, version, label) {
    try {
        fs.mkdirSync(cacheDir, { recursive: true });
        const markerPath = path.join(cacheDir, '.cache-version');
        const currentVersion = fs.existsSync(markerPath) ? fs.readFileSync(markerPath, 'utf8').trim() : '';
        if (currentVersion === version) return;

        fs.writeFileSync(markerPath, version);
        console.info(`[ImageCache] ${label} cache version ${currentVersion || 'none'} -> ${version}, cleanup scheduled`);

        fs.promises.readdir(cacheDir, { withFileTypes: true })
            .then((entries) => {
                // Downloads may already have populated the new cache before the delayed startup cleanup.
                const targets = entries.filter(entry => entry.name !== '.cache-version' && !entry.name.endsWith(`.${version}.png`));
                let index = 0;
                let removed = 0;
                const removeNextBatch = () => {
                    const batch = targets.slice(index, index + 25);
                    index += batch.length;
                    Promise.all(batch.map(entry => (
                        fs.promises.rm(path.join(cacheDir, entry.name), { recursive: true, force: true })
                            .then(() => { removed += 1; })
                            .catch(() => {})
                    ))).finally(() => {
                        if (index < targets.length) {
                            setTimeout(removeNextBatch, 20);
                        } else {
                            console.info(`[ImageCache] ${label} old cache cleanup complete removed=${removed}`);
                        }
                    });
                };
                removeNextBatch();
            })
            .catch((err) => console.warn(`[ImageCache] failed to list ${label} cache for cleanup:`, err.message));
    } catch (err) {
        console.warn(`[ImageCache] failed to prepare ${label} cache:`, err.message);
    }
}

function cleanupOutdatedImageCaches() {
    ensureImageCacheVersion(THUMBNAIL_CACHE_DIR, THUMBNAIL_CACHE_VERSION, 'thumbnail');
    ensureImageCacheVersion(PREVIEW_IMAGE_CACHE_DIR, PREVIEW_IMAGE_CACHE_VERSION, 'preview-image');
    ensureImageCacheVersion(CARD_DOWNLOAD_CACHE_DIR, CARD_DOWNLOAD_CACHE_VERSION, 'card-download');
}

function warmPublicAssetCache() {
    ['index.html', 'admin.html'].forEach(fileName => {
        try {
            const asset = getCachedHtmlAsset(fileName);
            console.info(`[AssetCache] warmed html ${fileName} bytes=${asset.body.length} gzip=${asset.gzip.length}`);
        } catch (err) {
            console.warn(`[AssetCache] failed to warm html ${fileName}:`, err.message);
        }
    });
    for (const fileName of CACHED_PUBLIC_ASSETS) {
        try {
            const asset = getCachedPublicAsset(fileName);
            if (!asset) {
                console.warn(`[AssetCache] missing asset ${fileName}`);
                continue;
            }
            console.info(`[AssetCache] warmed asset ${fileName} bytes=${asset.body.length} gzip=${asset.gzip.length}`);
        } catch (err) {
            console.warn(`[AssetCache] failed to warm asset ${fileName}:`, err.message);
        }
    }
}

function makeThumbnailCacheKey(cardId, row, width = 800) {
    const signature = crypto
        .createHash('sha1')
        .update(THUMBNAIL_CACHE_VERSION)
        .update(width === 800 ? '' : `\0w${width}`)
        .update('\0')
        .update(String(cardId || ''))
        .update('\0')
        .update(String(row?.name || ''))
        .update('\0')
        .update(String(row?.avatar_url || ''))
        .digest('hex')
        .slice(0, 24);
    const safeId = getCardCacheFilePrefix(cardId);
    return `${safeId}-${signature}.webp`;
}

function getThumbnailCachePath(cacheKey) {
    return path.join(THUMBNAIL_CACHE_DIR, cacheKey);
}

async function readThumbnailFromDisk(cacheKey) {
    try {
        const body = await fs.promises.readFile(getThumbnailCachePath(cacheKey));
        return {
            body,
            contentType: 'image/webp',
            cacheControl: 'public, max-age=2592000, immutable'
        };
    } catch {
        return null;
    }
}

async function writeThumbnailToDisk(cacheKey, body) {
    try {
        await fs.promises.mkdir(THUMBNAIL_CACHE_DIR, { recursive: true });
        const finalPath = getThumbnailCachePath(cacheKey);
        const tempPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tempPath, body);
        await fs.promises.rename(tempPath, finalPath);
    } catch (err) {
        console.warn('[Thumbnail] disk cache write failed:', err.message);
    }
}

function writeThumbnailToDiskLater(cacheKey, body) {
    writeThumbnailToDisk(cacheKey, body)
        .then(() => console.info(`[Thumbnail] disk cache written key=${cacheKey} bytes=${body.length}`))
        .catch((err) => console.warn('[Thumbnail] background disk cache write failed:', err.message));
}

function cachePreviewImage(cardId, body, contentType, cacheControl, cacheKey = '') {
    if (previewImageCache.size >= PREVIEW_IMAGE_MAX_CACHE) {
        const firstKey = previewImageCache.keys().next().value;
        previewImageCache.delete(firstKey);
    }
    previewImageCache.set(cardId, { body, contentType, cacheControl, cacheKey });
}

function makePreviewImageCacheKey(cardId, row) {
    const signature = crypto
        .createHash('sha1')
        .update(PREVIEW_IMAGE_CACHE_VERSION)
        .update('\0')
        .update(String(cardId || ''))
        .update('\0')
        .update(String(row?.name || ''))
        .update('\0')
        .update(String(row?.avatar_url || ''))
        .digest('hex')
        .slice(0, 24);
    const safeId = getCardCacheFilePrefix(cardId);
    return `${safeId}-${signature}.webp`;
}

function getPreviewImageCachePath(cacheKey) {
    return path.join(PREVIEW_IMAGE_CACHE_DIR, cacheKey);
}

async function readPreviewImageFromDisk(cacheKey) {
    try {
        const body = await fs.promises.readFile(getPreviewImageCachePath(cacheKey));
        return {
            body,
            contentType: 'image/webp',
            cacheControl: 'public, max-age=2592000, immutable'
        };
    } catch {
        return null;
    }
}

async function writePreviewImageToDisk(cacheKey, body) {
    try {
        await fs.promises.mkdir(PREVIEW_IMAGE_CACHE_DIR, { recursive: true });
        const finalPath = getPreviewImageCachePath(cacheKey);
        const tempPath = `${finalPath}.${process.pid}.${Date.now()}.tmp`;
        await fs.promises.writeFile(tempPath, body);
        await fs.promises.rename(tempPath, finalPath);
    } catch (err) {
        console.warn('[PreviewImage] disk cache write failed:', err.message);
    }
}

function writePreviewImageToDiskLater(cacheKey, body) {
    writePreviewImageToDisk(cacheKey, body)
        .then(() => console.info(`[PreviewImage] disk cache written key=${cacheKey} bytes=${body.length}`))
        .catch((err) => console.warn('[PreviewImage] background disk cache write failed:', err.message));
}

// 待审新版的封面：只给审核员和作者，不进公开缓存，也不动公开封面的缓存记录。
async function sendRevisionThumbnail(req, res, cardId, revision, width) {
    res.set('Cache-Control', 'private, no-store');
    const source = sanitizeAvatarUrl(revision.avatar_url, cardId);
    // 队列和作者预览只处理随卡提交的图片，不让请求等待外站或重试。
    let thumbnail;
    if (sharp && source.startsWith('data:')) {
        try {
            const asset = parseDataUrlAsset(source);
            thumbnail = await sharp(asset.buffer).resize(width, null).webp({ quality: 80 }).toBuffer();
        } catch (error) {
            reportRequestFailure(req, 'revision-image-invalid', error);
        }
    } else if (source && !source.startsWith('data:')) {
        reportRequestFailure(req, 'revision-image-external');
    }
    if (thumbnail) {
        res.set('Content-Type', 'image/webp');
        return sendCardMedia(req, res, thumbnail);
    }
    const svg = buildPlaceholderSvg(revision.name, cardId, width, Math.round(width * 4 / 3), Math.round(width * 0.4));
    res.set('Content-Type', 'image/svg+xml');
    return sendCardMedia(req, res, Buffer.from(svg));
}

app.get('/api/cards/:id/thumbnail', optionalUserAuth, requireVisibleCardAsset, guardAsync(async (req, res) => {
    try {
        const cardId = req.params.id;
        const requestedWidth = Number(req.query.w);
        const width = THUMBNAIL_VARIANT_WIDTHS.has(requestedWidth) ? requestedWidth : 800;
        if (req.query.revision) {
            const owner = db.prepare('SELECT id, uploader_user_id FROM character_cards WHERE id = ?').get(cardId);
            const revision = visibleRevision(req, owner);
            if (revision) return await sendRevisionThumbnail(req, res, cardId, revision, width);
        }
        const memoryKey = width === 800 ? cardId : `${cardId}@w${width}`;
        markPerf(req, 'thumbnail-start', { cardId, width });

        let cacheKey = db.prepare(
            'SELECT cache_key FROM card_thumbnail_keys WHERE card_id = ? AND width = ? AND cache_version = ?'
        ).pluck().get(cardId, width, THUMBNAIL_CACHE_VERSION);
        const cached = cacheKey && getCachedThumbnail(memoryKey, cacheKey);
        if (cached) {
            markPerf(req, 'thumbnail-memory-hit', { bytes: cached.body.length });
            res.set('Content-Type', cached.contentType);
            return sendCardMedia(req, res, cached.body);
        }

        // Old thumbnails retain their content-addressed filenames across this migration.
        let row;
        function loadSource() {
            row = db.prepare('SELECT avatar_url, name FROM character_cards WHERE id = ?').get(cardId);
            markPerf(req, 'thumbnail-db-read', { found: Boolean(row) });
            if (!row) return false;
            const sourceKey = makeThumbnailCacheKey(cardId, row, width);
            if (sourceKey !== cacheKey) {
                db.prepare('INSERT OR REPLACE INTO card_thumbnail_keys (card_id, width, cache_version, cache_key) VALUES (?, ?, ?, ?)')
                    .run(cardId, width, THUMBNAIL_CACHE_VERSION, sourceKey);
                cacheKey = sourceKey;
            }
            return true;
        }
        if (!cacheKey && !loadSource()) return res.status(404).end();

        const diskCached = await readThumbnailFromDisk(cacheKey);
        if (diskCached) {
            markPerf(req, 'thumbnail-disk-hit', { bytes: diskCached.body.length });
            cacheThumbnail(memoryKey, diskCached.body, diskCached.contentType, diskCached.cacheControl, cacheKey);
            res.set('Content-Type', diskCached.contentType);
            return sendCardMedia(req, res, diskCached.body);
        }

        if (!row && !loadSource()) return res.status(404).end();

        if (thumbnailBuildPromises.has(cacheKey)) {
            markPerf(req, 'thumbnail-wait-existing-build');
            const generated = await thumbnailBuildPromises.get(cacheKey);
            cacheThumbnail(memoryKey, generated.body, generated.contentType, generated.cacheControl, cacheKey);
            res.set('Content-Type', generated.contentType);
            return sendCardMedia(req, res, generated.body);
        }

        const buildThumbnail = async () => {
            const safeAvatarUrl = sanitizeAvatarUrl(row.avatar_url, cardId);
            // No avatar data — generate placeholder thumbnail with first character
            if (!safeAvatarUrl) {
                const svg = buildPlaceholderSvg(row.name, cardId, width, Math.round(width * 4 / 3), Math.round(width * 0.4));
                if (!sharp) {
                    return {
                        body: Buffer.from(svg),
                        contentType: 'image/svg+xml',
                        cacheControl: 'public, max-age=86400'
                    };
                }
                const placeholder = await sharp(Buffer.from(svg)).webp({ quality: 84 }).toBuffer();
                return {
                    body: placeholder,
                    contentType: 'image/webp',
                    cacheControl: 'public, max-age=2592000, immutable',
                    persist: true
                };
            }

            if (!sharp) {
                const svg = buildPlaceholderSvg(row.name, cardId, 800, 1067, 320);
                return {
                    body: Buffer.from(svg),
                    contentType: 'image/svg+xml',
                    cacheControl: 'public, max-age=86400'
                };
            }

            markPerf(req, 'thumbnail-resolve-asset-start');
            const asset = await resolveAvatarAsset(safeAvatarUrl);
            markPerf(req, 'thumbnail-resolve-asset-done', { bytes: asset.buffer.length, contentType: asset.contentType });

            const thumbnail = await sharp(asset.buffer)
                .resize(width, null)
                .webp({ quality: width === 800 ? 84 : 80 })
                .toBuffer();

            markPerf(req, 'thumbnail-sharp-generate', { bytes: thumbnail.length });
            return {
                body: thumbnail,
                contentType: 'image/webp',
                cacheControl: 'public, max-age=2592000, immutable',
                persist: true
            };
        };

        const buildPromise = buildThumbnail();
        thumbnailBuildPromises.set(cacheKey, buildPromise);
        const generated = await buildPromise;
        thumbnailBuildPromises.delete(cacheKey);
        cacheThumbnail(memoryKey, generated.body, generated.contentType, generated.cacheControl, cacheKey);

        res.set('Content-Type', generated.contentType);
        sendCardMedia(req, res, generated.body);
        markPerf(req, 'thumbnail-response', { bytes: generated.body.length });
        if (generated.persist) {
            markPerf(req, 'thumbnail-disk-write-queued', { bytes: generated.body.length });
            writeThumbnailToDiskLater(cacheKey, generated.body);
        }
    } catch (err) {
        if (req.params?.id) {
            const cacheKeyPrefix = String(req.params.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
            for (const key of thumbnailBuildPromises.keys()) {
                if (key.startsWith(cacheKeyPrefix)) thumbnailBuildPromises.delete(key);
            }
        }
        reportRequestFailure(req, 'thumbnail', err);
        try {
            const row = db.prepare('SELECT avatar_url, name FROM character_cards WHERE id = ?').get(req.params.id);
            if (row) {
                const svg = buildPlaceholderSvg(row.name, req.params.id, 800, 1067, 320);
                if (!sharp) {
                    res.set('Content-Type', 'image/svg+xml');
                    return sendCardMedia(req, res, svg);
                }
                const placeholder = await sharp(Buffer.from(svg)).webp({ quality: 84 }).toBuffer();
                res.set('Content-Type', 'image/webp');
                return sendCardMedia(req, res, placeholder);
            }
        } catch {}
        res.status(500).end();
    }
}));

app.get('/api/cards/:id/preview-image', optionalUserAuth, requireVisibleCardAsset, guardAsync(async (req, res) => {
    try {
        const cardId = req.params.id;
        markPerf(req, 'preview-image-start', { cardId });

        if (previewImageCache.has(cardId)) {
            const cached = previewImageCache.get(cardId);
            markPerf(req, 'preview-image-memory-hit', { bytes: cached.body.length });
            res.set('Content-Type', cached.contentType);
            return sendCardMedia(req, res, cached.body);
        }

        const row = db.prepare('SELECT avatar_url, name FROM character_cards WHERE id = ?').get(cardId);
        markPerf(req, 'preview-image-db-read', { found: Boolean(row) });
        if (!row) return res.status(404).end();
        const safeAvatarUrl = sanitizeAvatarUrl(row.avatar_url, cardId);
        const cacheKey = makePreviewImageCacheKey(cardId, row);

        const diskCached = await readPreviewImageFromDisk(cacheKey);
        if (diskCached) {
            markPerf(req, 'preview-image-disk-hit', { bytes: diskCached.body.length });
            cachePreviewImage(cardId, diskCached.body, diskCached.contentType, diskCached.cacheControl, cacheKey);
            res.set('Content-Type', diskCached.contentType);
            return sendCardMedia(req, res, diskCached.body);
        }

        if (previewImageBuildPromises.has(cacheKey)) {
            markPerf(req, 'preview-image-wait-existing-build');
            const generated = await previewImageBuildPromises.get(cacheKey);
            cachePreviewImage(cardId, generated.body, generated.contentType, generated.cacheControl, cacheKey);
            res.set('Content-Type', generated.contentType);
            return sendCardMedia(req, res, generated.body);
        }

        const buildPreviewImage = async () => {
            if (!safeAvatarUrl) {
                const svg = buildPlaceholderSvg(row.name, cardId, 800, 1067, 320);
                if (!sharp) {
                    return {
                        body: Buffer.from(svg),
                        contentType: 'image/svg+xml',
                        cacheControl: 'public, max-age=86400'
                    };
                }
                const placeholder = await sharp(Buffer.from(svg)).webp({ quality: 84 }).toBuffer();
                return {
                    body: placeholder,
                    contentType: 'image/webp',
                    cacheControl: 'public, max-age=2592000, immutable',
                    persist: true
                };
            }

            if (!sharp) {
                const svg = buildPlaceholderSvg(row.name, cardId, 800, 1067, 320);
                return {
                    body: Buffer.from(svg),
                    contentType: 'image/svg+xml',
                    cacheControl: 'public, max-age=86400'
                };
            }

            markPerf(req, 'preview-image-resolve-asset-start');
            const asset = await resolveAvatarAsset(safeAvatarUrl);
            markPerf(req, 'preview-image-resolve-asset-done', { bytes: asset.buffer.length, contentType: asset.contentType });

            const preview = await sharp(asset.buffer)
                .resize(800, null)
                .webp({ quality: 84 })
                .toBuffer();

            markPerf(req, 'preview-image-sharp-generate', { bytes: preview.length });
            return {
                body: preview,
                contentType: 'image/webp',
                cacheControl: 'public, max-age=2592000, immutable',
                persist: true
            };
        };

        const buildPromise = buildPreviewImage();
        previewImageBuildPromises.set(cacheKey, buildPromise);
        const generated = await buildPromise;
        previewImageBuildPromises.delete(cacheKey);
        cachePreviewImage(cardId, generated.body, generated.contentType, generated.cacheControl, cacheKey);

        res.set('Content-Type', generated.contentType);
        sendCardMedia(req, res, generated.body);
        markPerf(req, 'preview-image-response', { bytes: generated.body.length });
        if (generated.persist) {
            markPerf(req, 'preview-image-disk-write-queued', { bytes: generated.body.length });
            writePreviewImageToDiskLater(cacheKey, generated.body);
        }
    } catch (err) {
        if (req.params?.id) {
            const cacheKeyPrefix = String(req.params.id).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
            for (const key of previewImageBuildPromises.keys()) {
                if (key.startsWith(cacheKeyPrefix)) previewImageBuildPromises.delete(key);
            }
        }
        reportRequestFailure(req, 'preview-image', err);
        try {
            const row = db.prepare('SELECT name FROM character_cards WHERE id = ?').get(req.params.id);
            if (!row) return res.status(404).end();
            const svg = buildPlaceholderSvg(row.name, req.params.id, 800, 1067, 320);
            if (!sharp) {
                res.set('Content-Type', 'image/svg+xml');
                return sendCardMedia(req, res, svg);
            }
            const placeholder = await sharp(Buffer.from(svg)).webp({ quality: 84 }).toBuffer();
            res.set('Content-Type', 'image/webp');
            return sendCardMedia(req, res, placeholder);
        } catch (fallbackError) {
            reportRequestFailure(req, 'preview-placeholder', fallbackError);
            res.status(500).end();
        }
    }
}));

app.get('/api/cards/:id/approval-notes', authenticateUser, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const rows = db.prepare(
            `SELECT n.approval_note, n.created_at
             FROM character_cards c
             LEFT JOIN card_approval_notes n ON n.card_id = c.id AND n.user_id = c.uploader_user_id
             WHERE c.id = ? AND c.uploader_user_id = ?
             ORDER BY n.created_at DESC`
        ).all(req.params.id, req.user.id);
        if (!rows.length) return res.status(404).json({ error: '卡片不存在' });
        res.json({ notes: rows.filter(row => row.approval_note !== null) });
    } catch (err) {
        console.error('Fetch card approval notes error:', err);
        res.status(500).json({ error: '获取审核建议失败' });
    }
});

app.get('/api/cards/:id', optionalUserAuth, requireVisibleCard, guardAsync(async (req, res) => {
    try {
        markPerf(req, 'card-detail-start', { id: req.params.id });
        const readCard = () => db.prepare(
            `SELECT cc.id, cc.name, cc.description, cc.detail_preview, ${favoriteCountSql} AS favorite_count,
                    cc.worldbook_entry_count, cc.has_ui_templates, cc.ui_template_count, cc.ui_template_variable_count,
                    cc.creator_notes, cc.downloads_count, cc.comment_count_override,
                    cc.uploader_user_id, cc.review_status, cc.reviewed_by_admin_id,
                    cc.reviewed_at, cc.rejection_reason, cc.uploader_ip_address,
                    cc.heat_email_milestone, cc.created_at, cc.latest_rank_at, cc.updated_at,
                    cc.views_count, cc.is_featured, cc.audience, ${CARD_VISIBILITY_FIELDS},
                    u.username AS uploader_username, u.avatar_updated_at AS uploader_avatar_at,
                    EXISTS(SELECT 1 FROM author_follows f WHERE f.author_user_id = cc.uploader_user_id AND f.follower_user_id = ?) AS uploader_followed,
                    (SELECT COUNT(*) FROM author_follows f WHERE f.author_user_id = cc.uploader_user_id) AS uploader_follower_count
             FROM character_cards cc
             LEFT JOIN card_visibility v ON v.card_id = cc.id
             LEFT JOIN users u ON u.id = cc.uploader_user_id
             WHERE cc.id = ?`
        ).get(req.user?.id || 0, req.params.id);
        let card = readCard();
        let access = res.locals.cardAccess;
        markPerf(req, 'card-detail-db-read', {
            found: Boolean(card),
            previewBytes: card ? Buffer.byteLength(card.detail_preview || '', 'utf8') : 0,
            reviewStatus: card?.review_status || null
        });
        if (!card) return res.status(404).json({ error: '卡片不存在' });
        const storedPreview = parseCardDetailPreview(card.detail_preview);
        if (storedPreview?.version !== CARD_DETAIL_PREVIEW_VERSION) {
            await refreshStoredCardPreview(card.id, req);
            // The card may have changed, been hidden or been deleted while rendering.
            card = readCard();
            access = cardAccess(req.params.id);
            if (!card || !canReadCard(req, access)) {
                return res.status(404).json({ error: '卡片不存在' });
            }
        }
        card.is_r18 = Boolean(access.is_r18);
        // 分享链接直接进详情时也会把卡加入浏览列表。卡面始终取公开文案，避免混入下方的待审稿。
        if (!access.restricted && isPublicCardStatus(card.review_status)) {
            card.list_copy = readListCopy(card, { author: true });
        }
        // 审核员和作者看到的是待审新版（审核台脚本也是在这里认卡），玩家看到的仍是公开的旧版。
        const revision = visibleRevision(req, card);
        if (canSeeRevision(req, card.uploader_user_id)) {
            card.card_version = cardVersion(card, revision);
            card.free_zone = inFreeZone(card.id);
        }
        if (revision) {
            card.pending_revision = revisionSummary(revision);
            overlayRevision(card, revision);
        }
        card.already_downloaded = Boolean(req.user && db.prepare(
            'SELECT 1 FROM card_downloads WHERE card_id = ? AND user_id = ? LIMIT 1'
        ).get(req.params.id, req.user.id));
        Object.assign(card, getCardMetrics(req.params.id, { viewer: { admin: req.admin, user: req.user } }));
        markPerf(req, 'card-detail-metrics');
        attachCardDetailPreview(card, { req });
        markPerf(req, 'card-detail-preview-attached');
        attachUiTemplateSummary(card, { preferStoredSummary: true });
        markPerf(req, 'card-detail-summary');
        res.json(sanitizeCharacterCardForClient(card, { viewer: { admin: req.admin, user: req.user } }));
        markPerf(req, 'card-detail-response-json');
    } catch (err) {
        if (err instanceof PreviewBusyError) return res.status(503).set('Retry-After', '2').json({ error: err.message });
        console.error('Fetch card detail error:', err);
        res.status(500).json({ error: '获取卡片详情失败' });
    }
}));

const WEEKLY_CARD_LIMIT = 3;
function submissionWeekStart(now) {
    // Monday 00:00 in UTC+8. Keep all persisted instants in UTC.
    const local = new Date(now + 8 * 3600000);
    local.setUTCHours(0, 0, 0, 0);
    local.setUTCDate(local.getUTCDate() - (local.getUTCDay() + 6) % 7);
    return (local.getTime() - 8 * 3600000) / 1000;
}
// Return null for unsupported inputs. Older review clients omit pause_hours.
function reviewPauseHours(body, status) {
    const hours = body.pause_hours === undefined ? 0 : body.pause_hours;
    if (!Number.isSafeInteger(hours) || hours < 0 || (hours && status !== 'rejected')) return null;
    return Number.isFinite(new Date(Date.now() + hours * 3600000).getTime()) ? hours : null;
}
function applySubmissionPause(userId, scope, hours, now) {
    if (!hours) return;
    db.prepare(`INSERT INTO submission_pauses(user_id,scope,until_ms) VALUES(?,?,?)
        ON CONFLICT(user_id,scope) DO UPDATE SET until_ms=MAX(until_ms,excluded.until_ms)`)
        .run(userId, scope, now + hours * 3600000);
}

function cardSubmissionQuota(userId, now = Date.now()) {
    const start = submissionWeekStart(now);
    const { used, approved } = db.prepare(`SELECT COUNT(*) AS used, COALESCE(SUM(approved), 0) AS approved
        FROM card_publication_slots WHERE user_id = ? AND reserved_at >= ? AND reserved_at < ?`)
        .get(userId, start, start + 604800);
    const { extra } = db.prepare(`SELECT COALESCE(SUM(granted), 0) AS extra FROM card_submission_requests
        WHERE user_id = ? AND week_start = ? AND status = 'approved'`).get(userId, start);
    const pauses = db.prepare(`SELECT MAX(CASE WHEN scope='upload' THEN until_ms END) AS upload_paused_until,
        MAX(CASE WHEN scope='request' THEN until_ms END) AS request_paused_until
        FROM submission_pauses WHERE user_id=? AND until_ms>?`).get(userId, now);
    return { used, approved, pending: used - approved, extra, limit: WEEKLY_CARD_LIMIT + extra, resets_at: new Date((start + 604800) * 1000).toISOString(), ...pauses };
}

function authorQuota(userId, now) {
    const request = db.prepare(`SELECT id, status, requested, granted, reply FROM card_submission_requests
        WHERE user_id = ? AND week_start = ? ORDER BY id DESC LIMIT 1`).get(userId, submissionWeekStart(now));
    return { ...cardSubmissionQuota(userId, now), request: request || null };
}

function cardSubmissionPause(userId, now = Date.now()) {
    if (userId == null) return null;
    const paused = db.prepare(`SELECT 1 FROM submission_pauses
        WHERE user_id = ? AND scope = 'upload' AND until_ms > ?`).get(userId, now);
    return paused ? {
        code: 'CARD_SUBMISSION_PAUSED',
        error: '角色卡投稿已暂停，恢复后可上传新卡或修改原卡并重新送审。',
        quota: authorQuota(userId, now)
    } : null;
}

// Check and record a slot in the same write transaction as the card state change.
function publicationLimitError(userId, cardId, now) {
    if (userId == null || db.prepare('SELECT 1 FROM card_publication_slots WHERE card_id = ?').get(cardId)) return null;
    const quota = authorQuota(userId, now);
    if (quota.used < quota.limit) return null;
    return {
        code: 'CARD_WEEKLY_QUOTA_FULL',
        error: '本周新卡名额已满，首次过审前送审需有空位。可等名额释放、申请补档或在下周重试。',
        quota
    };
}

// UI 模板和角色卡共用每周投稿名额。名额表里模板的键加前缀，和卡的编号分开；规则和卡一样：
// 送审占名额，过审转正，首次过审前被退回或删除返还，已过审的删了也不还，改已公开的不另占。
const templateSlotKey = id => 'ui_template:' + id;
function templateQuotaError(userId, now) {
    const quota = authorQuota(userId, now);
    if (quota.used < quota.limit) return null;
    return {
        code: 'CARD_WEEKLY_QUOTA_FULL',
        error: '本周投稿名额已满（角色卡和 UI 模板合计）。可等名额释放、申请补档或在下周再传。',
        quota
    };
}

function recordPublicationSlot(userId, cardId, now, approved) {
    if (userId == null) return;
    db.prepare(`INSERT INTO card_publication_slots (card_id, user_id, reserved_at, approved) VALUES (?, ?, ?, ?)
        ON CONFLICT(card_id) DO UPDATE SET approved = 1 WHERE excluded.approved = 1 AND approved = 0`)
        .run(cardId, userId, Math.floor(now / 1000), Number(approved));
}

app.get('/api/user/card-submission-quota', authenticateUser, (req, res) => {
    res.set('Cache-Control', 'no-store').json(authorQuota(req.user.id, Date.now()));
});

app.post('/api/user/submission-requests', authenticateUser, (req, res) => {
    const { requested, reason } = req.body || {};
    if (!Number.isSafeInteger(requested) || requested < 1 || typeof reason !== 'string' ||
        !reason.trim() || reason.length > 500) return res.status(400).json({ error: '请填写申请数量和申请理由（理由最多 500 字）' });
    const userId = req.user.id;
    const result = db.transaction(() => {
        const now = Date.now();
        const quota = authorQuota(userId, now);
        if (quota.request_paused_until) return { error: '暂时无法申请补档', request_paused_until: quota.request_paused_until };
        if (quota.used < quota.limit) return { error: '当前仍有可用名额' };
        if (quota.request?.status === 'pending') return { error: '已有补档申请等待审核' };
        db.prepare('INSERT INTO card_submission_requests (user_id, week_start, requested, reason) VALUES (?, ?, ?, ?)')
            .run(userId, submissionWeekStart(now), requested, reason.trim());
        return authorQuota(userId, now);
    }).immediate();
    res.status(result.request_paused_until ? 429 : result.error ? 409 : 201).json(result);
});

// A Beijing review day begins at 04:00, or 20:00 UTC on the preceding date.
function reviewDayStart(now) {
    const day = 24 * 3600000;
    const offset = 4 * 3600000;
    return Math.floor((now + offset) / day) * day - offset;
}

// Reviewers only need the affected card and the stage of the timeout.
// Never return the underlying operation log, account, IP or card payload.
app.get('/api/moderation/preview-timeouts', requireModeration, guardAsync(async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const offset = req.query.offset ?? '0';
    if (typeof offset !== 'string' || !/^\d{1,9}$/.test(offset)) {
        return res.status(400).json({ error: '分页参数无效' });
    }
    const where = `l.action = 'card_preview_skipped' AND l.target_type = 'card'
        AND l.created_at >= ?
        AND CASE WHEN json_valid(l.details) THEN json_extract(l.details, '$.reason') END = 'timeout'`;
    const since = new Date(Date.now() - 90 * 86400000).toISOString();
    try {
        const rows = await sqliteReadPool.all(`
            SELECT l.id, l.target_id AS card_id, c.name, l.created_at,
                   CASE json_extract(l.details, '$.operation')
                       WHEN 'create' THEN 'create' WHEN 'edit' THEN 'edit'
                       WHEN 'backfill' THEN 'backfill' WHEN 'detail' THEN 'detail'
                       ELSE 'unknown' END AS operation
            FROM operation_logs l LEFT JOIN character_card_catalog c ON c.id = l.target_id
            WHERE ${where} ORDER BY l.id DESC LIMIT 20 OFFSET ?`, [since, Number(offset)]);
        const { total } = await sqliteReadPool.get(`SELECT COUNT(*) AS total FROM operation_logs l WHERE ${where}`, [since]);
        res.json({ total, rows });
    } catch (err) { next(err); }
}));

app.get('/api/moderation/card-rejections', requireModeration, guardAsync(async (req, res, next) => {
    const day = req.query.day ?? 'today';
    if (!['summary', 'today', 'previous'].includes(day)) return res.status(400).json({ error: '审核日期无效' });
    res.set('Cache-Control', 'private, no-store');
    try {
        const now = Date.now();
        const dayMs = 24 * 3600000;
        const todayStart = reviewDayStart(now);
        const start = day === 'previous' ? todayStart - dayMs : todayStart;
        const bounds = from => [new Date(from).toISOString(), new Date(from + dayMs).toISOString()];
        const where = `l.target_type = 'card' AND l.action IN ('admin_reject_card','moderator_reject_card')
            AND julianday(l.created_at) >= julianday(?) AND julianday(l.created_at) < julianday(?)`;
        const rows = day === 'summary' ? [] : await sqliteReadPool.all(`
            SELECT l.id, l.target_id AS card_id, strftime('%Y-%m-%dT%H:%M:%fZ', l.created_at) AS created_at, l.username AS reviewer,
                   COALESCE(json_extract(l.details,'$.name'), c.name) AS name,
                   json_extract(l.details,'$.reason') AS reason,
                   json_extract(l.details,'$.pause_hours') AS pause_hours, c.review_status AS current_status,
                   EXISTS (SELECT 1 FROM submission_pauses p WHERE p.user_id = c.uploader_user_id AND p.scope = 'upload' AND p.until_ms > ?) AS paused
            FROM operation_logs l LEFT JOIN character_card_catalog c ON c.id = l.target_id
            WHERE ${where} ORDER BY julianday(l.created_at) DESC, l.id DESC`, [now, ...bounds(start)]);
        const todayCount = day === 'today' ? rows.length : (await sqliteReadPool.get(
            `SELECT COUNT(*) AS n FROM operation_logs l WHERE ${where}`, bounds(todayStart))).n;
        res.json({ rows, todayCount, todayStart, start, resetInMs: Math.max(0, todayStart + dayMs - Date.now()) });
    } catch (err) { next(err); }
}));

// These two restrictions can coexist. Only deleting the last one makes the card
// eligible for public queries again. Neither action is a new publication.
const CARD_VISIBILITY_FIELDS = `COALESCE(v.author_hidden, 0) AS author_hidden,
    v.moderation_state, v.moderation_reason, v.moderated_at, v.revised_at, v.visibility_version`;

function cardVisibility(id) {
    return db.prepare(`SELECT cc.id, cc.review_status, ${CARD_VISIBILITY_FIELDS}
        FROM character_cards cc LEFT JOIN card_visibility v ON v.card_id = cc.id WHERE cc.id = ?`).get(id);
}

function saveCardVisibility(id, hidden, hold) {
    if (!hidden && !hold) {
        db.prepare('DELETE FROM card_visibility WHERE card_id = ?').run(id);
        return;
    }
    db.prepare(`INSERT INTO card_visibility
        (card_id, author_hidden, moderation_state, moderation_reason, moderated_at, revised_at, visibility_version)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(card_id) DO UPDATE SET author_hidden = excluded.author_hidden,
            moderation_state = excluded.moderation_state, moderation_reason = excluded.moderation_reason,
            moderated_at = excluded.moderated_at, revised_at = excluded.revised_at,
            visibility_version = excluded.visibility_version`)
        .run(id, Number(hidden), hold?.moderation_state ?? null, hold?.moderation_reason ?? null,
            hold?.moderated_at ?? null, hold?.revised_at ?? null, hold?.visibility_version ?? null);
}

app.put('/api/cards/:id/visibility', authenticateUser, (req, res) => {
    const { hidden } = req.body || {};
    if (typeof hidden !== 'boolean') return res.status(400).json({ error: '请选择是否隐藏卡片' });
    const { id } = req.params;
    const result = db.transaction(() => {
        const card = db.prepare('SELECT name, uploader_user_id FROM character_cards WHERE id = ?').get(id);
        if (!card) return { status: 404, error: '卡片不存在' };
        if (card.uploader_user_id !== req.user.id) return { status: 403, error: '只有作者可以设置隐藏' };
        const current = cardVisibility(id);
        if (Boolean(current.author_hidden) === hidden) return { card: current };
        saveCardVisibility(id, hidden, current.moderation_state ? current : null);
        logOperation({ ...getModerationActor(req), action: hidden ? 'card_hide' : 'card_unhide',
            targetType: 'card', targetId: id, ip: getRequestIp(req), details: { name: card.name } });
        return { card: cardVisibility(id), changed: true };
    }).immediate();
    if (result.error) return res.status(result.status).json({ error: result.error });
    if (result.changed) visibilityChanged('card-visibility');
    res.set('Cache-Control', 'no-store').json({ success: true, card: result.card });
});

// 下架管理：被审核员下架的卡、被退回的卡和关闭无审核区时系统下架的卡，审核员都能在这里查看和删除。
// 四类互不重叠：有下架状态的按下架算；其余退回的卡看退回原因是不是关闭无审核区时系统写的那句，
// 和作者那边显示「系统下架」是同一条规则，所以这些卡后来重新提交又被审核员退回时算作已退回。
// 先从下架表和已退回的索引里挑出卡，再去目录表取详情，不扫整张目录表（简介很长时会很慢）。
// 「全部」按要处理的先后排：已修改待复核、待修改、已退回，原无审核区一次下架了上百张，放在最后；同类按时间从新到旧。
const HELD_OR_RETURNED_CARDS = `WITH picked(id) AS (
        SELECT card_id FROM card_visibility WHERE moderation_state IS NOT NULL
        UNION SELECT id FROM character_card_catalog WHERE review_status = 'rejected')`;
const ZONE_CLOSED_REASON = "COALESCE(cc.rejection_reason, '') LIKE '无审核区已关闭%'";
const CARD_HOLD_FILTERS = {
    '': '1',
    needs_changes: "v.moderation_state = 'needs_changes'",
    revised: "v.moderation_state = 'revised'",
    rejected: `v.moderation_state IS NULL AND NOT ${ZONE_CLOSED_REASON}`,
    zone: `v.moderation_state IS NULL AND ${ZONE_CLOSED_REASON}`
};
app.get('/api/moderation/card-holds', requireModeration, (req, res) => {
    const { state = '' } = req.query;
    if (!Object.hasOwn(CARD_HOLD_FILTERS, state)) return res.status(400).json({ error: '下架状态无效' });
    const page = Math.max(1, Math.min(1000000, parseInt(req.query.page, 10) || 1));
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 20));
    const from = `FROM picked p JOIN character_card_catalog cc ON cc.id = p.id
        LEFT JOIN card_visibility v ON v.card_id = cc.id`;
    const counts = db.prepare(`${HELD_OR_RETURNED_CARDS} SELECT
            COUNT(*) AS total,
            COALESCE(SUM(${CARD_HOLD_FILTERS.needs_changes}), 0) AS needs_changes,
            COALESCE(SUM(${CARD_HOLD_FILTERS.revised}), 0) AS revised,
            COALESCE(SUM(${CARD_HOLD_FILTERS.rejected}), 0) AS rejected,
            COALESCE(SUM(${CARD_HOLD_FILTERS.zone}), 0) AS zone
        ${from}`).get();
    const total = state ? counts[state] : counts.total;
    const rows = db.prepare(`${HELD_OR_RETURNED_CARDS} SELECT cc.id, cc.name, cc.review_status, cc.uploader_user_id, cc.updated_at,
            cc.rejection_reason, cc.reviewed_at, ${CARD_HOLD_FILTERS.zone} AS zone_closed,
            u.username AS uploader_name, ${CARD_VISIBILITY_FIELDS}
        ${from} LEFT JOIN users u ON u.id = cc.uploader_user_id WHERE ${CARD_HOLD_FILTERS[state]}
        ORDER BY CASE WHEN v.moderation_state = 'revised' THEN 0 WHEN v.moderation_state IS NOT NULL THEN 1
                WHEN ${ZONE_CLOSED_REASON} THEN 3 ELSE 2 END,
            COALESCE(v.revised_at, v.moderated_at, cc.reviewed_at, cc.updated_at) DESC, cc.id LIMIT ? OFFSET ?`)
        .all(limit, (page - 1) * limit);
    res.set('Cache-Control', 'private, no-store').json({ rows, total, page, limit, counts });
});

app.put('/api/moderation/cards/:id/hold', requireModeration, (req, res) => {
    const { action, reason, visibility_version: version } = req.body || {};
    if (!['hold', 'restore'].includes(action)) return res.status(400).json({ error: '下架操作无效' });
    const hold = action === 'hold';
    if (hold && (typeof reason !== 'string' || !reason.trim() || reviewTextTooLong(reason.trim()))) {
        return res.status(400).json({ error: `请填写下架原因，最多 ${REVIEW_TEXT_MAX} 字，作者会看到这段话` });
    }
    const { id } = req.params;
    const result = db.transaction(() => {
        const card = db.prepare('SELECT name, uploader_user_id FROM character_cards WHERE id = ?').get(id);
        if (!card) return { status: 404, error: '卡片不存在' };
        if (req.user && card.uploader_user_id === req.user.id) return { status: 403, error: '自己的卡片请交给其他审核员处理' };
        const current = cardVisibility(id);
        const active = current.moderation_state;
        if (!isPublicCardStatus(current.review_status)) return { status: 409, error: '仅已发布的卡片可以暂时下架' };
        // 有一份待审的新版时先审新版（通过或退回），再决定要不要下架，免得两条流程交叉。
        if (hold && !active && db.prepare("SELECT 1 FROM card_revisions WHERE card_id = ? AND status = 'pending'").get(id)) {
            return { status: 409, error: '这张卡有待审的新版，请先在审核队列处理' };
        }
        // A fresh hold may be applied immediately. Re-review always targets the version the reviewer saw.
        if ((active && version !== current.visibility_version) || (!active && (!hold || version != null))
            || (hold && active === 'needs_changes')) {
            return { status: 409, error: '卡片或下架状态已更新，请刷新后再复核' };
        }
        if (hold) rememberReturn(id, card.uploader_user_id);
        saveCardVisibility(id, current.author_hidden, hold ? {
            moderation_state: 'needs_changes', moderation_reason: reason.trim(),
            moderated_at: new Date().toISOString(), visibility_version: crypto.randomUUID()
        } : null);
        if (card.uploader_user_id) {
            db.prepare("DELETE FROM user_notifications WHERE user_id = ? AND card_id = ? AND type = 'card_hold'")
                .run(card.uploader_user_id, id);
            if (hold) insertNotification({ userId: card.uploader_user_id, type: 'card_hold', cardId: id });
        }
        logOperation({ ...getModerationActor(req), action: hold ? 'card_hold' : 'card_restore',
            targetType: 'card', targetId: id, ip: getRequestIp(req),
            details: { name: card.name, previous_state: active, reason: hold ? reason.trim() : current.moderation_reason } });
        return { card: cardVisibility(id) };
    }).immediate();
    if (result.error) return res.status(result.status).json({ error: result.error });
    visibilityChanged('card-' + action);
    res.set('Cache-Control', 'no-store').json({ success: true, card: result.card });
});

app.get('/api/moderation/submission-requests', requireModeration, (req, res) => {
    const rows = db.prepare(`SELECT r.id, r.user_id, u.username, r.requested, r.reason
        FROM card_submission_requests r JOIN users u ON u.id = r.user_id
        WHERE r.week_start = ? AND r.status = 'pending' ORDER BY r.id`).all(submissionWeekStart(Date.now()));
    res.set('Cache-Control', 'no-store').json(rows);
});

app.put('/api/moderation/submission-requests/:id', requireModeration, (req, res) => {
    const { status, granted, reply = '' } = req.body || {};
    const pauseHours = reviewPauseHours(req.body || {}, status);
    if (pauseHours === null) return res.status(400).json({ error: '暂停时长无效' });
    if (!['approved', 'rejected'].includes(status) || typeof reply !== 'string' || reply.length > 500 ||
        (status === 'rejected' && !reply.trim()) ||
        (status === 'approved' && (!Number.isSafeInteger(granted) || granted < 1))) {
        return res.status(400).json({ error: '请填写批准张数或退回原因' });
    }
    const actor = getModerationActor(req);
    const result = db.transaction(() => {
        const row = db.prepare('SELECT * FROM card_submission_requests WHERE id = ?').get(req.params.id);
        if (!row) return [404, { error: '申请不存在' }];
        if (req.user?.id === row.user_id) return [403, { error: '自己的申请请交由其他审核员处理' }];
        const now = Date.now();
        if (row.status !== 'pending' || row.week_start !== submissionWeekStart(now)) {
            return [409, { error: '申请已处理或本周已结束' }];
        }
        const amount = status === 'approved' ? granted : 0;
        if (amount > row.requested || !Number.isSafeInteger(amount + cardSubmissionQuota(row.user_id, now).limit)) {
            return [400, { error: '批准张数超出可用范围' }];
        }
        db.prepare(`UPDATE card_submission_requests SET status = ?, granted = ?, reply = ?,
            reviewer_type = ?, reviewer_id = ?, reviewed_at = unixepoch() WHERE id = ?`)
            .run(status, amount, reply.trim(), actor.reviewerType, actor.userId, row.id);
        applySubmissionPause(row.user_id, 'request', pauseHours, now);
        if (pauseHours) logOperation({ ...actor, action: 'pause_archive_requests', targetType: 'user',
            targetId: String(row.user_id), ip: getRequestIp(req), details: { request_id: row.id, hours: pauseHours, reason: reply.trim() } });
        return [200, { status, granted: amount }];
    }).immediate();
    res.status(result[0]).json(result[1]);
});

// 冷静期：退回角色卡时可以暂停作者投稿，退回补档申请时可以暂停再次申请。到期自动恢复，审核员也能提前解除。
// 谁设的、因为什么，从当时的操作日志里找（只找还没到期的），用结束时间对上是哪一次。作者删了那张卡，就靠投稿时的日志认人。
const PAUSE_SCOPES = { upload: '投稿', request: '补档申请' };
const PAUSE_ORIGINS = `
    SELECT 'upload' AS scope, l.username AS reviewer, l.target_id AS card_id, c.id IS NULL AS card_gone,
           COALESCE(json_extract(l.details,'$.name'), c.name) AS card_name, json_extract(l.details,'$.reason') AS reason,
           json_extract(l.details,'$.pause_hours') AS hours, strftime('%Y-%m-%dT%H:%M:%fZ', l.created_at) AS created_at,
           COALESCE(c.uploader_user_id, (SELECT u.user_id FROM operation_logs u WHERE u.target_id = l.target_id
               AND u.target_type = 'card' AND u.action = 'upload_pending' AND u.user_type = 'user' LIMIT 1)) AS user_id
    FROM operation_logs l LEFT JOIN character_card_catalog c ON c.id = l.target_id
    WHERE l.action IN ('admin_reject_card','moderator_reject_card','reject_card_revision')
      AND julianday(l.created_at) + json_extract(l.details,'$.pause_hours') / 24.0 > julianday('now')
    UNION ALL
    SELECT 'request', l.username, NULL, 0, NULL, json_extract(l.details,'$.reason'), json_extract(l.details,'$.hours'),
           strftime('%Y-%m-%dT%H:%M:%fZ', l.created_at), CAST(l.target_id AS INTEGER)
    FROM operation_logs l WHERE l.action = 'pause_archive_requests'
      AND julianday(l.created_at) + json_extract(l.details,'$.hours') / 24.0 > julianday('now')`;

app.get('/api/moderation/submission-pauses', requireModeration, guardAsync(async (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    try {
        const pauses = db.prepare(`SELECT p.user_id, p.scope, p.until_ms, u.username
            FROM submission_pauses p JOIN users u ON u.id = p.user_id WHERE p.until_ms > ?`).all(Date.now());
        const origins = pauses.length ? await sqliteReadPool.all(PAUSE_ORIGINS) : [];
        const rows = pauses.map(pause => {
            const origin = origins.find(log => log.user_id === pause.user_id && log.scope === pause.scope
                && Math.abs(Date.parse(log.created_at) + log.hours * 3600000 - pause.until_ms) < 60000);
            const { reviewer, hours, reason, created_at, card_id, card_name, card_gone } = origin || {};
            return { ...pause, reviewer, hours, reason, created_at, card_id: card_gone ? null : card_id, card_name };
        });
        rows.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || '') || b.until_ms - a.until_ms);
        res.json({ rows, now: Date.now() });
    } catch (err) { next(err); }
}));

app.delete('/api/moderation/submission-pauses/:userId/:scope', requireModeration, (req, res) => {
    const userId = Number(req.params.userId), { scope } = req.params;
    if (!Number.isSafeInteger(userId) || !Object.hasOwn(PAUSE_SCOPES, scope)) return res.status(400).json({ error: '冷静期无效' });
    if (req.user?.id === userId) return res.status(403).json({ error: '自己的冷静期请交由其他审核员解除' });
    const lifted = db.transaction(() => {
        const pause = db.prepare('DELETE FROM submission_pauses WHERE user_id = ? AND scope = ? AND until_ms > ? RETURNING until_ms')
            .get(userId, scope, Date.now());
        if (!pause) return false;
        logOperation({ ...getModerationActor(req), action: 'lift_submission_pause', targetType: 'user', targetId: String(userId), ip: getRequestIp(req),
            details: { username: db.prepare('SELECT username FROM users WHERE id = ?').pluck().get(userId), scope: PAUSE_SCOPES[scope], until: new Date(pause.until_ms).toISOString() } });
        return true;
    }).immediate();
    if (!lifted) return res.status(404).json({ error: '这个冷静期已经结束，或刚刚被解除了' });
    addNotification({ userId, type: scope + '_resumed' });
    res.set('Cache-Control', 'no-store').json({ success: true });
});

// A PNG is a single binary form part. Existing JSON clients keep their original request contract.
const readPngFormBody = express.raw({ type: 'multipart/form-data', limit: '50mb' });
function readCardSubmission(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    readPngFormBody(req, res, err => {
        if (err) {
            if (err.type === 'entity.too.large') return res.status(413).json({ error: '提交内容超过 50 MiB 限制' });
            return next(err);
        }
        return parseCardForm(req, res, next);
    });
}

const parseCardForm = guardAsync(async (req, res, next) => {
    let form;
    try {
        form = await new Response(req.body, { headers: { 'Content-Type': req.get('Content-Type') } }).formData();
        req.body = undefined; // Release the raw request before decoding a large card.
    } catch {
        return res.status(400).json({ error: '无法读取 PNG 上传表单' });
    }
    const file = form.get('card_png');
    if (!(file instanceof Blob) || form.getAll('card_png').length !== 1) {
        return res.status(400).json({ error: '请选择一个角色卡 PNG 文件' });
    }
    if (req.method === 'POST' && file.size > MAX_UPLOAD_SIZE_BYTES) {
        return res.status(413).json({ error: '文件大小超过 30 MiB 限制' });
    }
    let metadata;
    try {
        metadata = JSON.parse(form.get('metadata'));
    } catch { /* Report malformed and missing metadata together below. */ }
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata) || 'data' in metadata) {
        return res.status(400).json({ error: 'PNG 上传表单中的作品信息无效' });
    }
    try {
        const source = Buffer.from(await file.arrayBuffer());
        const data = readCardPng(source);
        if (!data || typeof data !== 'object') throw new Error('PNG 中没有有效角色卡数据');
        req.body = { ...metadata, data, avatar_url: metadata.avatar_url ?? ('data:image/png;base64,' + source.toString('base64')) };
    } catch (error) {
        return res.status(400).json({ error: error.message });
    }
    next();
});

function requireCardSubmissionAccess(req, res, next) {
    if (req.admin) return next();
    if (!req.user.is_certified_author) {
        return res.status(403).json({ code: 'AUTHOR_CERTIFICATION_REQUIRED', error: '请先完成作者认证，再投稿角色卡。' });
    }
    const pause = cardSubmissionPause(req.user.id);
    if (pause) return res.status(429).json(pause);
    next();
}

// ---------- 脚本检查和无收益区 ----------
const SCAN_RULES = CardScan.RULES * 1000 + CardWords.VERSION;
const inFreeZone = id => Boolean(db.prepare('SELECT 1 FROM free_zone_cards WHERE card_id = ?').get(id));
const freeZoneAmong = cards => new Set(db.prepare('SELECT card_id FROM free_zone_cards WHERE card_id IN (SELECT value FROM json_each(?))')
    .pluck().all(JSON.stringify(cards.map(card => card.id))));
function setFreeZone(id, free, at) {
    if (free) db.prepare('INSERT OR IGNORE INTO free_zone_cards (card_id, joined_at) VALUES (?, ?)').run(id, at);
    else db.prepare('DELETE FROM free_zone_cards WHERE card_id = ?').run(id);
}
// 查的是哪一稿：待审新版用新版的编号，其余用作品的更新时间。
const scanVersion = (card, revision) => revision?.status === 'pending' ? 'revision:' + revision.revision_version : 'card:' + card.updated_at;
// 检查只是帮审核员看，出了错不能挡住投稿：记一笔，当作没查过。
async function scanCardText(data, listing, free) {
    try {
        const row = await sqliteReadPool.get('SELECT scan_card(?, ?, ?) AS result',
            [data || '{}', JSON.stringify(listing || {}), free ? extractCardTags(listing?.creator_notes).join(' ') : null]);
        return JSON.parse(row.result);
    } catch (err) {
        console.error('Card scan failed:', err);
        return null;
    }
}
function saveCardScan(id, version, scan) {
    if (scan) db.prepare(`INSERT INTO card_scans (card_id, version, rules, kind, alerts, result) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(card_id) DO UPDATE SET version = excluded.version, rules = excluded.rules, kind = excluded.kind,
            alerts = excluded.alerts, result = excluded.result`)
        .run(id, version, SCAN_RULES, scan.kind, scan.alerts.length, JSON.stringify(scan));
}
// 队列的卡面上只写有哪些动作要留意、来自哪个网站，代码在详情里看。
// 没查过、规则改过、内容变过的都取不到，由审核台打开队列时补查。
function savedCardScans(cards) {
    return new Map(db.prepare('SELECT card_id, version, result FROM card_scans WHERE rules = ? AND card_id IN (SELECT value FROM json_each(?))')
        .all(SCAN_RULES, JSON.stringify(cards.map(card => card.id)))
        .map(row => [row.card_id + '/' + row.version, CardScan.brief(JSON.parse(row.result))]));
}
// 投无收益区的卡能不能不经人看就上架。查出东西的、没查成的、有前科的，都交给审核员快审，并写明原因。
// 关无审核区时统一退回的旧卡不算前科。
const FREE_ZONE_WATCH_DAYS = 30;
function freeZonePasses(scan, userId, cover, card = null) {
    if (!scan) return false;
    // 封面写的是外面的地址，上架以后还能换成别的图。
    const outside = /^\s*(?:https?:)?[\\/]{2}/i.test(cover || '');
    if (outside) scan.why.unshift({ where: '封面', reason: '用了外部图片' });
    const returned = card && (db.prepare('SELECT 1 FROM hand_reviewed_cards WHERE card_id = ?').get(card.id)
        || (card.review_status === 'rejected' && !String(card.rejection_reason || '').startsWith('无审核区已关闭')));
    const watched = userId != null && db.prepare('SELECT 1 FROM free_zone_watch WHERE user_id = ? AND until_at > ?').get(userId, new Date().toISOString());
    if (returned) scan.why.unshift({ where: '这张卡', reason: '之前被审核员退回或下架过' });
    else if (watched) scan.why.unshift({ where: '这位作者', reason: `${FREE_ZONE_WATCH_DAYS} 天内有无收益区的作品被退回或下架` });
    return Boolean(scan.clean && !scan.words.length && !outside && !returned && !watched);
}
function rememberReturn(cardId, userId) {
    db.prepare('INSERT OR IGNORE INTO hand_reviewed_cards (card_id) VALUES (?)').run(cardId);
    if (userId != null && inFreeZone(cardId)) db.prepare(`INSERT INTO free_zone_watch (user_id, until_at) VALUES (?, ?)
        ON CONFLICT(user_id) DO UPDATE SET until_at = excluded.until_at`).run(userId, new Date(Date.now() + FREE_ZONE_WATCH_DAYS * 86400000).toISOString());
}

// 审核员看一张卡的脚本检查。待审新版查新版，其余查作品本身。
app.get('/api/moderation/cards/:id/scan', requireModeration, guardAsync(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const card = db.prepare('SELECT id, updated_at FROM character_cards WHERE id = ?').get(req.params.id);
    if (!card) return res.status(404).json({ error: '卡片不存在' });
    const revision = db.prepare("SELECT revision_version, status FROM card_revisions WHERE card_id = ? AND status = 'pending'").get(card.id);
    const version = scanVersion(card, revision);
    const saved = db.prepare('SELECT result FROM card_scans WHERE card_id = ? AND version = ? AND rules = ?').pluck().get(card.id, version, SCAN_RULES);
    if (saved) return res.json(JSON.parse(saved));
    const notes = inFreeZone(card.id) && db.prepare(`SELECT creator_notes FROM ${revision ? 'card_revisions WHERE card_id' : 'character_card_catalog WHERE id'} = ?`).pluck().get(card.id);
    const row = await sqliteReadPool.get(`SELECT scan_card(data, json_object('name', name, 'description', description, 'creator_notes', creator_notes), ?) AS result
        FROM ${revision ? 'card_revisions WHERE card_id' : 'character_cards WHERE id'} = ?`, [notes === false ? null : extractCardTags(notes).join(' '), card.id]);
    if (!row) return res.status(404).json({ error: '卡片不存在' });
    const scan = JSON.parse(row.result);
    saveCardScan(card.id, version, scan);
    res.json(scan);
}));

async function createCharacterCard(req, res) {
    try {
        const uploaderUserId = req.user?.id ?? null;
        const { name, description, avatar_url, data, creator_notes } = req.body;
        const free = req.body.zone === 'free';
        const audience = parseCardAudience(req.body.audience) || 'general';
        if (!name) {
            return res.status(400).json({ error: '卡片名称不能为空' });
        }

        if (!hasRpHubWatermark(data)) {
            return res.status(400).json({ error: NON_RPH_CARD_UPLOAD_MESSAGE });
        }

        // File size check: estimate original size from base64 avatar_url
        if (avatar_url && typeof avatar_url === 'string' && avatar_url.startsWith('data:')) {
            const base64Part = avatar_url.split(',')[1] || '';
            const estimatedBytes = Math.ceil(base64Part.length * 3 / 4);
            if (estimatedBytes > MAX_UPLOAD_SIZE_BYTES) {
                return res.status(400).json({ error: `文件大小超过 30MB 限制 (${(estimatedBytes / 1024 / 1024).toFixed(1)}MB)` });
            }
        }

        // Upload rate limiting (admin exempt)
        if (!req.admin) {
            const rateKey = req.user ? `user:${req.user.id}` : `ip:${getRequestIp(req)}`;
            if (!checkUploadRate(rateKey)) {
                return res.status(429).json({ error: '上传太频繁，每分钟最多上传 2 张角色卡，请稍后再试' });
            }
            recordUpload(rateKey);
        }

        const sanitizedCardData = sanitizeCardDataForStorage(data).value;

        // Duplicate detection via stable hash of card data (atomic via UNIQUE index)
        const dataHash = hashCardData(sanitizedCardData);
        if (dataHash) {
            const existing = db.prepare('SELECT id FROM character_cards WHERE data_hash = ?').get(dataHash);
            if (existing) {
                return res.status(409).json({ error: '已存在完全相同的角色卡，禁止重复上传' });
            }
        }

        const id = generateId();
        const dataStr = sanitizedCardData ? JSON.stringify(sanitizedCardData) : null;
        const scan = await scanCardText(dataStr, { name, description, creator_notes }, free);
        const pass = free && !req.admin && freeZonePasses(scan, uploaderUserId, avatar_url);
        const uiSummary = buildCardUiTemplateSummary(dataStr);
        const detailPreview = await buildIsolatedCardDetailPreviewJson(dataStr, {
            id, name, operation: 'create', onSkipped: logSkippedOpening,
            actorType: req.admin ? 'admin' : 'user', actorId: req.admin?.id ?? uploaderUserId,
            description: description || ''
        });
        const safeAvatarUrl = sanitizeAvatarUrl(avatar_url, id);
        const reviewStatus = free && (pass || req.admin) ? 'unreviewed' : req.admin ? 'approved' : 'pending';
        const reviewedBy = req.admin ? req.admin.id : null;
        const uploaderIp = getRequestIp(req);

        const createCard = db.transaction(() => {
            const submittedAt = Date.now();
            const restriction = cardSubmissionPause(uploaderUserId, submittedAt) || publicationLimitError(uploaderUserId, id, submittedAt);
            if (restriction) return restriction;
            const now = new Date(submittedAt).toISOString();
            const reviewedAt = reviewStatus === 'pending' ? null : now;
            recordPublicationSlot(uploaderUserId, id, submittedAt, pass);
            db.prepare(
                `INSERT INTO character_cards
                 (id, name, description, avatar_url, data, detail_preview, has_ui_templates, ui_template_count, ui_template_variable_count, worldbook_entry_count,
                  creator_notes, uploader_user_id, data_hash, review_status, reviewed_by_admin_id, reviewed_at, uploader_ip_address, created_at, latest_rank_at, updated_at, audience)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
                id, name, description || '', safeAvatarUrl, dataStr, detailPreview,
                uiSummary.has_ui_templates, uiSummary.ui_template_count, uiSummary.ui_template_variable_count, uiSummary.worldbook_entry_count,
                creator_notes || '', uploaderUserId, dataHash, reviewStatus, reviewedBy, reviewedAt, uploaderIp, now, now, now, audience
            );
            if (free) setFreeZone(id, true, now);
            saveCardScan(id, 'card:' + now, scan);
            if (reviewStatus === 'approved') recommendations.approve(db, id, now);
            syncCardTags(id, creator_notes || '');
            syncCardDiscovery(id, sanitizedCardData, name, description, creator_notes);
            return null;
        });
        let denied;
        try {
            denied = createCard.immediate();
        } catch (err) {
            if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' && dataHash) {
                return res.status(409).json({ error: '已存在完全相同的角色卡，禁止重复上传' });
            }
            throw err;
        }
        if (denied) return res.status(429).json(denied);

        const card = db.prepare('SELECT * FROM character_cards WHERE id = ?').get(id);
        attachCardDetailPreview(card, { req });
        attachUiTemplateSummary(card, { preferStoredSummary: true });
        clearCardListCache('card-upload');
        logOperation({
            userType: req.user ? 'user' : 'admin',
            userId: uploaderUserId || req.admin?.id,
            username: req.user?.username || req.admin?.username,
            action: req.admin ? 'upload' : 'upload_pending',
            targetType: 'card',
            targetId: id,
            ip: uploaderIp,
            details: { name, review_status: reviewStatus, zone: free ? (pass ? '无收益区（检查通过，直接上架）' : '无收益区') : undefined, scan_alerts: scan?.alerts.length || undefined }
        });
        if (reviewStatus === 'pending') {
            sendAdminReviewPendingEmail({
                itemType: free ? '无收益区角色卡' : '角色卡',
                title: name,
                uploader: req.user?.username || '',
                ip: uploaderIp
            });
        }
        warmCardDownloadCache(id);

        res.json([
            sanitizeCharacterCardForClient(card, { viewer: { admin: req.admin, user: req.user } }),
            // 只说有词要人看，不说是哪个。
            { pending_review: reviewStatus === 'pending', ...(free && scan?.words.length && { has_words: true }), ...(req.user && { quota: cardSubmissionQuota(req.user.id) }) }
        ]);
    } catch (err) {
        if (err instanceof PreviewBusyError) return res.status(503).set('Retry-After', '2').json({ error: err.message });
        console.error('Create card error:', err);
        res.status(500).json({ error: '创建卡片失败' });
    }
}

app.delete('/api/cards/:id', (req, res) => {
    const token = getRequestAuthToken(req);
    if (!token) {
        return res.status(401).json({ error: '请先登录' });
    }
    try {
        let isAdmin = false;
        let isModerator = false;
        let userId = null;
        let username = '';
        try {
            const decoded = jwt.verify(token, JWT_SECRET);
            if (decoded.role === 'admin') {
                if (!isAdminCookieToken(req, token)) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
                const admin = validateAdminTokenPayload(decoded);
                if (!admin) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
                isAdmin = true;
                userId = admin.id;
                username = admin.username || '';
            } else {
                const user = validateUserTokenPayload(decoded);
                if (!user) return res.status(401).json({ error: '登录状态已失效，请重新登录' });
                if (!userEmailBound(user)) return rejectUnboundEmail(req, res);
                userId = user.id;
                username = user.username || '';
                isModerator = isModeratorUser(user);
            }
        } catch {
            return res.status(401).json({ error: '认证失败' });
        }

        const { id } = req.params;
        const card = db.prepare(
            `SELECT name, uploader_user_id, review_status, views_count, downloads_count,
                    ${cardCommentHeatCountExpr('character_cards')} AS comment_heat_count
             FROM character_cards WHERE id = ?`
        ).get(id);
        if (!card) {
            return res.status(404).json({ error: '卡片不存在' });
        }

        // Only admin, front-end moderator, or card owner can delete.
        const ownerUserId = card.uploader_user_id == null ? null : Number(card.uploader_user_id);
        if (!isAdmin && !isModerator && (!userId || ownerUserId !== Number(userId))) {
            return res.status(403).json({ error: '无权删除此卡片' });
        }

        const deleteAndReclaim = db.transaction(() => {
            db.prepare('DELETE FROM character_cards WHERE id = ?').run(id);
            // Reclaim upload credits (3) from uploader, minimum 0
            if (card.uploader_user_id && card.review_status === 'approved') {
                db.prepare('UPDATE users SET download_credits = MAX(0, download_credits - 3) WHERE id = ?').run(card.uploader_user_id);
            }
            return retainDeletedContentHeat(card);
        });
        const retainedHeat = deleteAndReclaim();
        clearCardImageCaches(id);
        clearCardListCache('card-delete');

        logOperation({
            userType: isAdmin ? 'admin' : 'user',
            userId,
            username,
            action: isAdmin ? 'admin_delete_card' : (isModerator ? 'moderator_delete_card' : 'delete'),
            targetType: 'card',
            targetId: id,
            ip: getRequestIp(req),
            details: { name: card?.name, retained_heat: retainedHeat }
        });
        res.json([{ id }]);
    } catch (err) {
        console.error('Delete card error:', err);
        res.status(500).json({ error: '删除卡片失败' });
    }
});

// ============== 已公开作品的待审新版 ==============
// 作者改已公开的作品（换文件、改名字、改简介、改标签）时，改动先存成一份待审新版（card_revisions），
// 广场上照常显示旧版；审核员看到、下载、审的都是新版（审核台脚本也按这些接口认卡）。
// 通过后写回作品（换了文件的排进最近更新），退回则旧版不动、作者看到原因。更新过审不再送下载次数。
function cardRevision(cardId) {
    return db.prepare('SELECT * FROM card_revisions WHERE card_id = ?').get(cardId) || null;
}

// A review or edit must apply to the version on screen. Draft identities change
// on every submission or decision, including two saves in the same millisecond.
function cardVersion(card, revision) {
    if (revision) return 'revision:' + revision.revision_version;
    return JSON.stringify([card.id, card.review_status, card.updated_at, card.reviewed_at, card.visibility_version]);
}

function listCardRevisions(cards) {
    if (!cards.length) return new Map();
    // A primary-key lookup would traverse the multi-MB payload to read the trailing fields.
    return new Map(db.prepare(`SELECT card_id, revision_version, name, description, creator_notes,
        file_changed, status, rejection_reason, submitted_at, reviewed_at
        FROM card_revisions INDEXED BY idx_card_revisions_summary WHERE card_id IN (SELECT value FROM json_each(?))`)
        .all(JSON.stringify(cards.map(row => row.id))).map(row => [row.card_id, row]));
}

function attachReviewState(card, revision, viewerId) {
    const isOwner = viewerId != null && viewerId === card.uploader_user_id;
    if (card.moderation_state || (revision?.status !== 'pending' && !isOwner)) revision = null;
    card.card_version = cardVersion(card, revision);
    if (!revision) return;
    card.pending_revision = revisionSummary(revision);
    card.name = revision.name;
    card.description = revision.description;
    if (revision.creator_notes != null) card.creator_notes = revision.creator_notes;
}

function canSeeRevision(req, uploaderId) {
    return Boolean(req.admin || isModeratorUser(req.user) || (req.user && uploaderId != null && req.user.id === uploaderId));
}

// 审核员只看还在等的新版；作者自己连被退回的那份也看得到（好照着原因改）。
function visibleRevision(req, card) {
    if (!card || !canSeeRevision(req, card.uploader_user_id)) return null;
    const revision = cardRevision(card.id);
    if (!revision) return null;
    // A held card's changes are handled by the hold workflow, independently of
    // any previously rejected draft. Never prefill that draft into a held edit.
    if ((card.moderation_state ?? cardVisibility(card.id)?.moderation_state)) return null;
    const own = Boolean(req.user && req.user.id === card.uploader_user_id);
    return revision.status === 'pending' || own ? revision : null;
}

function revisionSummary(revision) {
    if (!revision) return null;
    return {
        status: revision.status,
        name: revision.name,
        submitted_at: revision.submitted_at,
        reviewed_at: revision.reviewed_at || null,
        file_changed: Boolean(revision.file_changed),
        rejection_reason: revision.rejection_reason || null
    };
}

function overlayRevision(card, revision) {
    card.name = revision.name;
    card.description = revision.description;
    if (revision.creator_notes != null) card.creator_notes = revision.creator_notes;
    if (revision.audience) card.audience = revision.audience;
    if (revision.detail_preview) card.detail_preview = revision.detail_preview;
    if (revision.data) Object.assign(card, buildCardUiTemplateSummary(revision.data));
    card.revision_preview = true;
    return card;
}

function stageCardRevision(req, res, staged) {
    const { published, pendingVersion } = staged;
    // Compare with the file players have, carrying the same listing fields.
    let publishedFileHash = published.data_hash;
    if (staged.dataHash != null && publishedFileHash !== staged.dataHash) {
        const prior = syncCardEditableFieldsIntoData(published.data, staged.editableDataFields);
        publishedFileHash = hashCardData(parseStoredCardData(prior) || prior);
    }
    const fileChanged = staged.dataHash != null && staged.dataHash !== publishedFileHash
        && (staged.hasDataUpdate || Boolean(pendingVersion?.file_changed));
    const nextAudience = staged.nextAudience || published.audience;
    const unchanged = !fileChanged
        && (staged.nextName || '') === (published.name || '')
        && (staged.nextDescription || '') === (published.description || '')
        && (staged.nextCreatorNotes || '') === (published.creator_notes || '')
        && (staged.nextAvatarUrl || '') === (published.avatar_url || '')
        && nextAudience === published.audience;
    if (!unchanged && staged.dataHash && staged.dataHash !== published.data_hash
        && db.prepare('SELECT 1 FROM character_cards WHERE data_hash = ? AND id != ?').get(staged.dataHash, published.id)) {
        return res.status(409).json({ error: '已存在完全相同的角色卡，禁止重复上传' });
    }
    const write = db.transaction(() => {
        const now = Date.now();
        const pause = cardSubmissionPause(staged.authorId, now);
        if (pause) return { pause };
        const current = db.prepare(`SELECT 1 FROM character_cards WHERE id = ? AND review_status IN ('approved', 'unreviewed')
            AND updated_at IS ? AND data_hash IS ? AND reviewed_at IS ? AND audience IS ? AND uploader_user_id IS ?`)
            .get(published.id, published.updated_at, published.data_hash, published.reviewed_at, published.audience, published.uploader_user_id);
        const version = db.prepare('SELECT revision_version FROM card_revisions WHERE card_id = ?').pluck().get(published.id);
        if (!current || cardVisibility(published.id).visibility_version || version !== pendingVersion?.revision_version) {
            return { conflict: true };
        }
        if (unchanged) {
            db.prepare('DELETE FROM card_revisions WHERE card_id = ?').run(published.id);
            return { cleared: true };
        }
        db.prepare(`INSERT INTO card_revisions (card_id, revision_version, author_id, name, description, avatar_url, data, data_hash, detail_preview,
                creator_notes, audience, file_changed, status, rejection_reason, submitted_at, reviewed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)
            ON CONFLICT(card_id) DO UPDATE SET revision_version = excluded.revision_version,
                author_id = excluded.author_id, name = excluded.name,
                description = excluded.description, avatar_url = excluded.avatar_url, data = excluded.data,
                data_hash = excluded.data_hash, detail_preview = excluded.detail_preview,
                creator_notes = excluded.creator_notes, audience = excluded.audience,
                file_changed = excluded.file_changed, status = 'pending', rejection_reason = NULL,
                submitted_at = excluded.submitted_at, reviewed_at = NULL`)
            .run(published.id, crypto.randomUUID(), staged.authorId, staged.nextName || '', staged.nextDescription || '', staged.nextAvatarUrl || null,
                staged.data || null, staged.dataHash || null, staged.preview || null, staged.nextCreatorNotes || '',
                nextAudience, Number(fileChanged), staged.editTime);
        return {};
    });
    const result = write.immediate();
    if (result.pause) return res.status(429).json(result.pause);
    if (result.conflict) return res.status(409).json({ error: '角色卡或审核状态已更新，请刷新后重试' });
    const stagedVersion = db.prepare('SELECT revision_version FROM card_revisions WHERE card_id = ?').pluck().get(published.id);
    if (stagedVersion && staged.scan) saveCardScan(published.id, 'revision:' + stagedVersion, staged.scan);
    clearCardListCache('card-revision');
    logOperation({
        userType: staged.userType, userId: staged.userId, username: staged.username,
        action: result.cleared ? 'revision_withdrawn' : 'revision_submitted',
        targetType: 'card', targetId: published.id, ip: getRequestIp(req),
        details: { name: published.name, file_changed: fileChanged }
    });
    const updated = db.prepare('SELECT * FROM character_cards WHERE id = ?').get(published.id);
    Object.assign(updated, cardVisibility(published.id));
    const revision = cardRevision(published.id);
    updated.card_version = cardVersion(updated, revision);
    updated.pending_revision = revisionSummary(revision);
    if (revision) overlayRevision(updated, revision);
    attachCardDetailPreview(updated, { req });
    attachUiTemplateSummary(updated, { preferStoredSummary: true });
    res.json([sanitizeCharacterCardForClient(updated, { viewer: { admin: req.admin, user: req.user } })]);
}

app.put('/api/cards/:id', requireUserOrAdmin, readCardSubmission, guardAsync(async (req, res) => {
    try {
        const published = db.prepare('SELECT * FROM character_cards WHERE id = ?').get(req.params.id);
        if (!published) return res.status(404).json({ error: '卡片不存在' });
        const { visibility_version: holdVersion } = cardVisibility(published.id);
        const actor = req.admin || req.user;
        const userId = actor.id;
        const username = actor.username;
        const userType = req.admin ? 'admin' : 'user';
        if (!req.admin && published.uploader_user_id !== userId) return res.status(403).json({ error: '无权编辑此卡片' });
        const authorId = req.user?.id ?? null;
        const pause = cardSubmissionPause(authorId);
        if (pause) return res.status(429).json(pause);

        const { name, description, avatar_url, data, creator_notes, created_at, reupload_replace, audience } = req.body;
        const fields = [];
        const values = [];
        const hasDataUpdate = data !== undefined && data !== null;
        // 换区只在公开之前：被收益区退回的，可以改投无收益区，反过来也行。
        const wasFree = inFreeZone(published.id);
        const free = req.body.zone === undefined ? wasFree : req.body.zone === 'free';
        const zoneChanged = free !== wasFree;
        if (zoneChanged && (holdVersion || isPublicCardStatus(published.review_status))) {
            return res.status(400).json({ error: '已经公开的作品不能直接换区' });
        }
        const hasReviewContentUpdate = hasDataUpdate || name !== undefined || description !== undefined || zoneChanged;
        const releaseRequested = reupload_replace === true && hasDataUpdate;
        // 已公开的作品：作者的改动存成待审新版，旧版照常公开。已经有一份待审（或被退回）的新版时，接着在它上面改。
        // 管理员直接改；未过审、下架复核中的作品照旧流程。
        const pendingVersion = isPublicCardStatus(published.review_status) && !holdVersion
            ? cardRevision(published.id) : null;
        // Legacy editors may create a first draft, but cannot silently overwrite
        // a newer submission they never loaded. Held edits use the held original.
        const expected = req.body.card_version;
        const version = cardVersion({ ...published, visibility_version: holdVersion }, pendingVersion);
        if ((pendingVersion && (req.admin || expected === undefined)) || (expected !== undefined && expected !== version)) {
            return res.status(409).json({ error: '作品或送审稿已更新，请重新打开作品再编辑' });
        }
        const staged = !req.admin && isPublicCardStatus(published.review_status) && !holdVersion
            && (hasReviewContentUpdate || creator_notes !== undefined || avatar_url !== undefined || audience !== undefined);
        const card = pendingVersion ? {
            ...published,
            name: pendingVersion.name,
            description: pendingVersion.description,
            avatar_url: pendingVersion.avatar_url,
            data: pendingVersion.data,
            data_hash: pendingVersion.data_hash,
            creator_notes: pendingVersion.creator_notes ?? published.creator_notes,
            audience: pendingVersion.audience || published.audience
        } : published;
        const nextName = name !== undefined ? name : card.name;
        const nextDescription = description !== undefined ? description : card.description;
        const nextCreatorNotes = creator_notes !== undefined ? creator_notes : card.creator_notes;
        let nextAvatarUrl = avatar_url !== undefined ? sanitizeAvatarUrl(avatar_url, req.params.id) : card.avatar_url;
        let detailPreviewDataSource = card.data || null;
        if (name !== undefined)          { fields.push('name = ?');          values.push(name); }
        if (description !== undefined)   { fields.push('description = ?');   values.push(description); }
        if (avatar_url !== undefined) {
            if (nextAvatarUrl) {
                fields.push('avatar_url = ?');
                values.push(nextAvatarUrl);
            }
        }
        if (hasDataUpdate) {
            let serializedData;
            let parsedData;
            try {
                serializedData = typeof data === 'string' ? data : JSON.stringify(data);
                parsedData = JSON.parse(serializedData);
            } catch (parseError) {
                return res.status(400).json({ error: '卡片数据格式无效' });
            }
            if (!req.admin && !hasRpHubWatermark(parsedData)) {
                return res.status(400).json({ error: NON_RPH_CARD_UPLOAD_MESSAGE });
            }
            const sanitizedData = sanitizeCardDataForStorage(parsedData).value;
            serializedData = sanitizedData ? JSON.stringify(sanitizedData) : serializedData;
            fields.push('data = ?');
            values.push(serializedData);
            detailPreviewDataSource = serializedData;
            pushCardUiTemplateSummaryUpdate(fields, values, serializedData);
        }
        if (creator_notes !== undefined) { fields.push('creator_notes = ?'); values.push(creator_notes); }
        if (audience !== undefined) {
            if (!parseCardAudience(audience)) return res.status(400).json({ error: '分区无效' });
            fields.push('audience = ?'); values.push(audience);
        }
        if (created_at !== undefined && req.admin) {
            if (isNaN(Date.parse(created_at))) return res.status(400).json({ error: '无效的时间格式' });
            fields.push('created_at = ?'); values.push(created_at);
        }
        if (fields.length === 0 && !zoneChanged) return res.status(400).json({ error: '无更新内容' });
        const editableDataFields = {
            name: nextName,
            description: nextDescription || '',
            creator_notes: nextCreatorNotes || '',
            avatar_url: nextAvatarUrl || ''
        };
        detailPreviewDataSource = syncCardEditableFieldsIntoData(detailPreviewDataSource, editableDataFields);
        let nextDataHash = null;
        if (detailPreviewDataSource) {
            if (!hasDataUpdate) {
                fields.push('data = ?');
                values.push(detailPreviewDataSource);
                pushCardUiTemplateSummaryUpdate(fields, values, detailPreviewDataSource);
            } else {
                const dataFieldIndex = fields.findIndex(field => field === 'data = ?');
                let valueIndex = 0;
                for (let i = 0; i < dataFieldIndex; i++) {
                    valueIndex += fields[i].split('?').length - 1;
                }
                if (dataFieldIndex >= 0) values[valueIndex] = detailPreviewDataSource;
            }
            fields.push('data_hash = ?');
            nextDataHash = hashCardData(parseStoredCardData(detailPreviewDataSource) || detailPreviewDataSource);
            values.push(nextDataHash);
        }
        let previousFileHash = card.data_hash;
        if (hasDataUpdate && previousFileHash !== nextDataHash) {
            // Compare both files with the same listing fields, including cards stored before hashes existed.
            const priorData = syncCardEditableFieldsIntoData(card.data, editableDataFields);
            previousFileHash = hashCardData(parseStoredCardData(priorData) || priorData);
        }
        const contentChanged = (nextName || '') !== (card.name || '')
            || (nextDescription || '') !== (card.description || '')
            || (nextCreatorNotes || '') !== (card.creator_notes || '')
            || (nextAvatarUrl || '') !== (card.avatar_url || '')
            || (audience !== undefined && audience !== card.audience)
            || (hasDataUpdate && nextDataHash !== previousFileHash);
        if (holdVersion && !contentChanged) return res.status(400).json({ error: '卡片内容没有变化，请修改后再提交复核' });
        // 每次改动都重新查一遍，过审以后再改进来的内容也不能漏。
        const scan = await scanCardText(detailPreviewDataSource, { name: nextName, description: nextDescription, creator_notes: nextCreatorNotes }, free);
        // 无收益区没查出东西的直接生效。下架复核中的一定要人看。
        const pass = free && !req.admin && !holdVersion && (hasReviewContentUpdate || staged) && freeZonePasses(scan, authorId, nextAvatarUrl, published);
        const nextDetailPreview = await buildIsolatedCardDetailPreviewJson(detailPreviewDataSource, {
            id: card.id, operation: 'edit', onSkipped: logSkippedOpening,
            actorType: userType, actorId: userId,
            name: nextName,
            description: nextDescription || ''
        });
        fields.push('detail_preview = ?');
        values.push(nextDetailPreview);
        const editTime = new Date().toISOString();
        fields.push('updated_at = ?');
        values.push(editTime);
        if (!req.admin && hasReviewContentUpdate && !holdVersion && !staged) {
            fields.push('review_status = ?', 'reviewed_at = ?', 'reviewed_by_admin_id = NULL', 'rejection_reason = NULL');
            values.push(pass ? 'unreviewed' : 'pending', pass ? editTime : null);
        }
        // 在一份没生效的新版上接着改，直接生效时要连那一版改过的一起带上。
        if (pass && pendingVersion) for (const [key, value] of Object.entries({ name: nextName, description: nextDescription, creator_notes: nextCreatorNotes, avatar_url: nextAvatarUrl, audience: card.audience }))
            if (!fields.includes(key + ' = ?')) { fields.push(key + ' = ?'); values.push(value); }
        // Revisions before the first approval belong to the debut. Later replacements
        // are ranked by submission time as soon as the reviewed list can show them.
        const fileChanged = releaseRequested && nextDataHash != null && nextDataHash !== previousFileHash;
        const shouldRefreshLatestRank = !holdVersion && fileChanged && (card.review_status === 'approved' || (staged && pass)
            || !!db.prepare('SELECT 1 FROM recommendation_publications WHERE card_id = ?').get(card.id));
        if (shouldRefreshLatestRank) {
            fields.push('latest_rank_at = ?');
            values.push(editTime);
        }
        if (staged && !pass) {
            return stageCardRevision(req, res, {
                published, pendingVersion, editTime, authorId, userType, userId, username,
                nextName, nextDescription, nextAvatarUrl, nextCreatorNotes,
                nextAudience: audience !== undefined ? audience : card.audience,
                data: detailPreviewDataSource, dataHash: nextDataHash, preview: nextDetailPreview,
                hasDataUpdate, editableDataFields, scan
            });
        }
        // A concurrent edit or review during preview generation must win.
        values.push(published.id, published.updated_at, published.data_hash, published.review_status, published.reviewed_at, published.audience, published.uploader_user_id);
        let emails = [];
        const updateCard = db.transaction(() => {
            // A reviewer may have restored this card while its new preview was rendering.
            const current = cardVisibility(card.id);
            if (!current) return false;
            if (current.visibility_version !== holdVersion) return { conflict: true };
            if (req.admin && !holdVersion && db.prepare('SELECT 1 FROM card_revisions WHERE card_id = ?').get(card.id)) {
                return { conflict: true };
            }
            const now = Date.now();
            const restriction = cardSubmissionPause(authorId, now) || (!holdVersion && hasReviewContentUpdate && publicationLimitError(authorId, card.id, now));
            if (restriction) return restriction;
            const change = db.prepare(`UPDATE character_cards SET ${fields.join(', ')}
                WHERE id = ? AND updated_at IS ? AND data_hash IS ? AND review_status IS ?
                    AND reviewed_at IS ? AND audience IS ? AND uploader_user_id IS ?`).run(...values);
            if (!change.changes) {
                return db.prepare('SELECT 1 FROM character_cards WHERE id = ?').get(card.id) ? { conflict: true } : false;
            }
            if (holdVersion) {
                db.prepare(`UPDATE card_visibility SET moderation_state = 'revised', revised_at = ?, visibility_version = ?
                    WHERE card_id = ?`).run(editTime, crypto.randomUUID(), card.id);
            } else if (hasReviewContentUpdate) recordPublicationSlot(authorId, card.id, now, pass);
            if (staged) {
                db.prepare('DELETE FROM card_revisions WHERE card_id = ?').run(card.id);
                if (fileChanged && !current.author_hidden) emails = recordCardUpdate({ ...published, name: nextName, username, revision: nextDataHash || editTime }, editTime, false);
            }
            if (zoneChanged) setFreeZone(card.id, free, editTime);
            saveCardScan(card.id, 'card:' + editTime, scan);
            if (releaseRequested && !holdVersion && !free) {
                recommendations.replace(db, card.id,
                    recommendationContentHash(card.data), recommendationContentHash(detailPreviewDataSource));
                if (req.admin && card.review_status === 'approved') {
                    recommendations.approve(db, card.id, editTime);
                }
            }
            if (creator_notes !== undefined) syncCardTags(req.params.id, nextCreatorNotes || '');
            if (hasReviewContentUpdate || creator_notes !== undefined) {
                let preserveExclusion = (nextName || '') === (card.name || '')
                    && (nextDescription || '') === (card.description || '')
                    && (nextCreatorNotes || '') === (card.creator_notes || '')
                    && !!db.prepare('SELECT 1 FROM card_discovery WHERE card_id = ? AND meat_excluded = 1').get(card.id);
                if (preserveExclusion && hasDataUpdate) {
                    preserveExclusion = nextDataHash === previousFileHash;
                }
                syncCardDiscovery(req.params.id, detailPreviewDataSource, nextName, nextDescription, nextCreatorNotes, preserveExclusion);
            }
        });
        const denied = updateCard.immediate();
        if (denied?.conflict) return res.status(409).json({ error: '角色卡或审核状态已更新，请刷新后重试' });
        if (denied === false) return res.status(404).json({ error: '卡片不存在' });
        if (denied) return res.status(429).json(denied);
        clearCardImageCaches(req.params.id);
        warmCardDownloadCache(req.params.id);
        clearCardListCache('card-edit');
        for (const email of emails) followerEmailQueue.push(email);
        if (emails.length) drainFollowerEmails();

        logOperation({
            userType,
            userId,
            username,
            action: 'edit',
            targetType: 'card',
            targetId: req.params.id,
            ip: getRequestIp(req),
            details: { name: card.name, refreshed_latest_rank: shouldRefreshLatestRank, zone: pass ? '无收益区（检查通过，直接上架）' : undefined }
        });

        const updated = db.prepare('SELECT * FROM character_cards WHERE id = ?').get(req.params.id);
        Object.assign(updated, cardVisibility(card.id));
        updated.card_version = cardVersion(updated);
        attachCardDetailPreview(updated, { req });
        attachUiTemplateSummary(updated, { preferStoredSummary: true });
        res.json([sanitizeCharacterCardForClient(updated, { viewer: { admin: req.admin, user: req.user } })]);
    } catch (err) {
        if (err.message && err.message.includes('UNIQUE constraint failed') && err.message.includes('data_hash')) {
            return res.status(409).json({ error: '已存在完全相同的角色卡，禁止重复上传' });
        }
        if (err instanceof PreviewBusyError) return res.status(503).set('Retry-After', '2').json({ error: err.message });
        console.error('Update card error:', err);
        res.status(500).json({ error: '更新卡片失败' });
    }
}));

// ============== Card Featured Toggle (Admin Only) ==============
app.put('/api/cards/:id/feature', authenticateAdmin, (req, res) => {
    try {
        const { id } = req.params;
        const card = db.prepare(
            `SELECT cc.id, cc.name, cc.is_featured, cc.review_status,
                    u.username, u.email, u.email_verified
             FROM character_cards cc
             LEFT JOIN users u ON cc.uploader_user_id = u.id
             WHERE cc.id = ?`
        ).get(id);
        if (!card) return res.status(404).json({ error: '卡片不存在' });
        if (card.review_status === 'unreviewed') {
            return res.status(400).json({ error: '无收益区的卡不能设为精选' });
        }

        const newFeatured = card.is_featured ? 0 : 1;
        db.prepare('UPDATE character_cards SET is_featured = ? WHERE id = ?').run(newFeatured, id);
        clearCardListCache('card-feature');

        logOperation({
            userType: 'admin', userId: req.admin.id, username: req.admin.username,
            action: newFeatured ? 'feature' : 'unfeature',
            targetType: 'card', targetId: id, ip: getRequestIp(req),
            details: { name: card.name }
        });
        if (newFeatured && userEmailBound(card)) {
            sendFeaturedNotificationEmail({
                to: card.email,
                username: card.username,
                itemType: '角色卡',
                title: card.name
            });
        }

        res.json({ id, is_featured: newFeatured });
    } catch (err) {
        console.error('Feature card error:', err);
        res.status(500).json({ error: '操作失败' });
    }
});

app.put('/api/admin/cards/:id/audience', authenticateAdmin, (req, res) => {
    try {
        const audience = parseCardAudience(req.body.audience);
        if (!audience) return res.status(400).json({ error: '分区无效' });
        const card = db.prepare('SELECT name FROM character_cards WHERE id = ?').get(req.params.id);
        if (!card) return res.status(404).json({ error: '卡片不存在' });
        // An administrator's move applies to the work, including the copy
        // awaiting review. A later approval must not undo this decision.
        db.transaction(() => {
            db.prepare('UPDATE character_cards SET audience = ? WHERE id = ?').run(audience, req.params.id);
            db.prepare('UPDATE card_revisions SET audience = ? WHERE card_id = ?').run(audience, req.params.id);
        }).immediate();
        clearCardListCache('card-audience');
        logOperation({
            userType: 'admin', userId: req.admin.id, username: req.admin.username,
            action: 'admin_set_card_audience',
            targetType: 'card', targetId: req.params.id, ip: getRequestIp(req),
            details: { name: card.name, audience }
        });
        res.json({ id: req.params.id, audience });
    } catch (err) {
        console.error('Set card audience error:', err);
        res.status(500).json({ error: '操作失败' });
    }
});

// 管理员调热度不改评论正文和实际条数，普通审核员没有这个权限。
function applyHeatEdit(kind, item, body) {
    const table = kind === 'card' ? 'character_cards' : 'ui_templates';
    const updates = [], values = [];
    const commentCount = body.comment_heat_count ?? body.comment_count;
    const valid = n => (typeof n === 'number' || (typeof n === 'string' && /^\d+$/.test(n))) &&
        Number.isSafeInteger(Number(n)) && Number(n) >= 0;
    for (const [field, label] of [['views_count', '浏览量'], ['downloads_count', '下载量']]) {
        if (body[field] === undefined) continue;
        if (!valid(body[field])) return label + '必须是非负整数';
        updates.push(field + ' = ?');
        values.push(Number(body[field]));
    }
    if (commentCount !== undefined && !valid(commentCount)) return '计热评论数必须是非负整数';
    if (!updates.length && commentCount === undefined) return '无更新内容';
    db.transaction(() => {
        if (updates.length) db.prepare(`UPDATE ${table} SET ${updates.join(', ')} WHERE id = ?`).run(...values, item.id);
        if (commentCount === undefined) return;
        if (Number(commentCount) === item.comment_count) {
            db.prepare(`DELETE FROM ${kind}_comment_heat WHERE id = ?`).run(item.id);
        } else {
            db.prepare(`INSERT OR REPLACE INTO ${kind}_comment_heat (id, amount) VALUES (?, ?)`).run(item.id, Number(commentCount));
        }
    }).immediate();
}

app.put('/api/cards/:id/heat', authenticateAdmin, (req, res) => {
    try {
        const { id } = req.params;
        const card = db.prepare(
            `SELECT id, name, views_count, downloads_count,
                    ${cardCommentCountExpr('character_cards')} AS comment_count,
                    ${cardCommentHeatCountExpr('character_cards')} AS comment_heat_count
             FROM character_cards WHERE id = ?`
        ).get(id);
        if (!card) return res.status(404).json({ error: '卡片不存在' });

        const { views_count, downloads_count } = req.body;
        const commentHeatCount = req.body.comment_heat_count ?? req.body.comment_count;
        const invalid = applyHeatEdit('card', card, req.body);
        if (invalid) return res.status(400).json({ error: invalid });
        clearCardListCache('card-heat');
        logOperation({
            userType: 'admin', userId: req.admin.id, username: req.admin.username,
            action: 'admin_adjust_heat', targetType: 'card', targetId: id, ip: getRequestIp(req),
            details: { name: card.name, views_count, downloads_count, comment_heat_count: commentHeatCount }
        });

        const updated = db.prepare(
            `SELECT views_count, downloads_count,
                    ${cardCommentCountExpr('character_cards')} AS comment_count,
                    ${cardCommentHeatCountExpr('character_cards')} AS comment_heat_count
             FROM character_cards WHERE id = ?`
        ).get(id);
        maybeSendCardHeatMilestoneEmail(id, req);
        res.json({
            success: true,
            views_count: updated.views_count,
            downloads_count: updated.downloads_count,
            comment_count: updated.comment_count,
            comment_heat_count: updated.comment_heat_count,
            heat_score: computeCardHeatFromRow(updated)
        });
    } catch (err) {
        console.error('Admin adjust heat error:', err);
        res.status(500).json({ error: '调整热度失败' });
    }
});

app.put('/api/ui-templates/:id/heat', authenticateAdmin, (req, res) => {
    try {
        const { id } = req.params;
        const template = db.prepare(
            `SELECT id, title, views_count, downloads_count,
                    ${templateCommentCountExpr('ui_templates')} AS comment_count,
                    ${templateCommentHeatCountExpr('ui_templates')} AS comment_heat_count
             FROM ui_templates WHERE id = ?`
        ).get(id);
        if (!template) return res.status(404).json({ error: '模板不存在' });

        const { views_count, downloads_count } = req.body;
        const commentHeatCount = req.body.comment_heat_count ?? req.body.comment_count;
        const invalid = applyHeatEdit('template', template, req.body);
        if (invalid) return res.status(400).json({ error: invalid });
        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_adjust_ui_template_heat',
            targetType: 'ui_template',
            targetId: id,
            ip: getRequestIp(req),
            details: { title: template.title, views_count, downloads_count, comment_heat_count: commentHeatCount }
        });

        const updated = db.prepare(
            `SELECT views_count, downloads_count,
                    ${templateCommentCountExpr('ui_templates')} AS comment_count,
                    ${templateCommentHeatCountExpr('ui_templates')} AS comment_heat_count
             FROM ui_templates WHERE id = ?`
        ).get(id);
        res.json({
            success: true,
            views_count: updated.views_count,
            downloads_count: updated.downloads_count,
            comment_count: updated.comment_count,
            comment_heat_count: updated.comment_heat_count,
            heat_score: computeTemplateHeatFromRow(updated)
        });
    } catch (err) {
        console.error('Admin adjust UI template heat error:', err);
        res.status(500).json({ error: '调整模板热度失败' });
    }
});

// A native browser download cannot attach the plaza's Authorization header. Only the
// file route accepts this card-scoped ticket; it is signed with a separate key.
// 跟着当前签名密钥走：「让所有人重新登录」换掉密钥后，旧票据一并失效。
const cardDownloadTicketKey = () => crypto.createHmac('sha256', JWT_SECRET).update('card-download-ticket-v1').digest();

function createCardDownloadTicket(req, cardId) {
    const { id, username, role, token_version } = req.admin || req.user;
    const sessionExpiry = jwt.decode(getRequestAuthToken(req)).exp;
    const exp = Math.min(sessionExpiry, Math.floor(Date.now() / 1000) + 300);
    return jwt.sign({ id, username, role, token_version, exp }, cardDownloadTicketKey(), { audience: cardId });
}

function authenticateCardFile(req, res, next) {
    const ticket = req.query.ticket;
    if (ticket === undefined) return optionalUserAuth(req, res, next);
    res.locals.cardMediaCacheControl = 'private, no-store';
    res.set('Cache-Control', res.locals.cardMediaCacheControl);
    try {
        const claims = jwt.verify(ticket, cardDownloadTicketKey(), { algorithms: ['HS256'], audience: req.params.id });
        if (claims.role === 'admin') {
            req.admin = validateAdminTokenPayload(claims);
            if (!req.admin) return res.sendStatus(404);
        } else {
            req.user = validateUserTokenPayload(claims);
            if (!userEmailBound(req.user)) return res.sendStatus(404);
        }
    } catch {
        return res.sendStatus(404);
    }
    next();
}

app.post('/api/cards/:id/download', requireUserOrAdmin, requireVisibleCard, (req, res, next) => {
    try {
        const { id } = req.params;
        const card = db.prepare(
            `SELECT cc.id, cc.name, cc.uploader_user_id, cc.review_status, cc.downloads_count, cc.updated_at,
                    u.username, u.email, u.email_verified
             FROM character_cards cc
             LEFT JOIN users u ON cc.uploader_user_id = u.id
             WHERE cc.id = ?`
        ).get(id);
        if (!card) return res.status(404).json({ error: '卡片不存在' });
        const isOwner = req.user && card.uploader_user_id === req.user.id;
        const isModerator = isModeratorUser(req.user);
        const isFreeDownload = card.review_status === 'unreviewed';
        let newCredits = null;
        let downloadCounted = false;
        let previouslyDownloaded = false;
        const recordDownload = db.transaction(() => {
            if (req.user && !isOwner && !isModerator) {
                previouslyDownloaded = Boolean(db.prepare(
                    'SELECT 1 FROM card_downloads WHERE card_id = ? AND user_id = ? LIMIT 1'
                ).get(id, req.user.id));
            }
            if (!req.admin && !isModerator) {
                if (!isOwner && !isFreeDownload && !previouslyDownloaded) {
                    const result = db.prepare('UPDATE users SET download_credits = download_credits - 1 WHERE id = ? AND download_credits > 0').run(req.user.id);
                    if (result.changes === 0) {
                        const error = new Error('下载次数不足');
                        error.statusCode = 403;
                        throw error;
                    }
                }
                newCredits = db.prepare('SELECT download_credits FROM users WHERE id = ?').get(req.user.id)?.download_credits ?? null;
            }

            // One regular account can add download heat to the same card only once.
            if (!isOwner && !req.admin && !isModerator && !previouslyDownloaded) {
                const inserted = db.prepare(
                    `INSERT OR IGNORE INTO card_downloads (card_id, user_id)
                     VALUES (?, ?)`
                ).run(id, req.user.id);
                if (inserted.changes > 0) {
                    db.prepare('UPDATE character_cards SET downloads_count = downloads_count + 1 WHERE id = ?').run(id);
                    downloadCounted = true;
                }
            }
        });

        recordDownload();
        const latestDownloads = db.prepare('SELECT downloads_count FROM character_cards WHERE id = ?').get(id)?.downloads_count ?? card.downloads_count ?? 0;
        if (downloadCounted) {
            maybeSendCardHeatMilestoneEmail(id, req);
        }
        logOperation({ userType: req.user ? 'user' : 'admin', userId: req.user?.id || req.admin?.id, username: req.user?.username || req.admin?.username, action: 'download', targetType: 'card', targetId: id, ip: getRequestIp(req) });

        const receipt = {
            success: true,
            new_credits: newCredits,
            download_counted: downloadCounted,
            downloads_count: latestDownloads,
            free_download: isFreeDownload,
            previously_downloaded: previouslyDownloaded
        };
        if (req.body?.delivery === 'import' && req.body.inline === true) {
            // 记账后直接返回 PNG。即使生成文件失败，客户端也能从回执同步次数。
            res.set('X-RPH-Receipt', JSON.stringify(receipt));
            res.locals.cardMediaCacheControl = 'private, no-store';
            return next();
        }
        let downloadUrl = `/api/cards/${encodeURIComponent(id)}/download/file?v=${CARD_DOWNLOAD_CACHE_VERSION}&revision=${encodeURIComponent(card.updated_at || '')}`;
        if (req.body?.delivery === 'browser') {
            downloadUrl += '&ticket=' + createCardDownloadTicket(req, id);
        }
        res.json({ ...receipt, download_url: downloadUrl });
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({ error: err.message });
        }
        console.error('Download count error:', err);
        res.status(500).json({ error: '更新下载次数失败' });
    }
}, requireVisibleCardAsset, guardAsync(sendCardDownloadFile));

app.get('/api/cards/:id/download/file', authenticateCardFile, requireVisibleCardAsset, guardAsync(sendCardDownloadFile));

async function sendCardDownloadFile(req, res) {
    try {
        // 审核插件只读 PNG 中的卡片数据。仍经过下载鉴权、可见性和待审版本选择。
        const reviewData = req.method === 'GET' && req.query.format === 'review-json';
        if (reviewData && !req.admin && !isModeratorUser(req.user)) {
            return res.status(403).set('Cache-Control', 'private, no-store').json({ error: '仅审核员可用' });
        }
        const card = db.prepare(reviewData
            ? 'SELECT id, data, review_status, uploader_user_id FROM character_cards WHERE id = ?'
            : 'SELECT id, name, avatar_url, data, review_status, uploader_user_id FROM character_cards WHERE id = ?'
        ).get(req.params.id);
        if (!card) {
            return res.status(404).json({ error: '卡片不存在' });
        }
        // 审核员下载到的是待审新版，审核台脚本分析的就是新版；作者下载自己的作品也拿到最新那份。
        const revision = visibleRevision(req, card);
        if (revision) {
            res.set('Cache-Control', 'private, no-store');
            card.name = revision.name || card.name;
            card.avatar_url = revision.avatar_url;
            card.data = revision.data;
        }
        try {
            card.data = card.data ? JSON.parse(card.data) : null;
        } catch {
            card.data = null;
        }

        if (revision && (!card.data || typeof card.data !== 'object' || Array.isArray(card.data))) {
            reportRequestFailure(req, 'revision-data-invalid');
            return res.status(422).json({ error: '新版角色卡数据不完整，请重新上传文件' });
        }
        if (reviewData) {
            res.set('Cache-Control', 'private, no-store');
            const payload = sanitizeCardDataForStorage(card.data).value;
            if (!payload) return res.status(422).json({ error: '缺少角色卡数据' });
            return res.json(payload);
        }
        // 送审稿不写入公开版的文件、内存和并发请求缓存。
        const fileBuffer = revision ? await buildCardDownloadFile(card, req) : await getCardDownloadFile(card);
        const fileName = sanitizeDownloadFilename(card.name);
        res.set('Content-Type', 'image/png');
        res.set('Cache-Control', 'private, no-store');
        sendCardMedia(req, res, fileBuffer, fileName);
    } catch (err) {
        reportRequestFailure(req, 'download-file', err);
        res.status(500).json({ error: '生成下载文件失败' });
    }
}

// ============== Card Like Routes ==============
app.post('/api/cards/:id/like', authenticateUser, (req, res) => {
    try {
        const cardId = req.params.id;
        const userId = req.user.id;

        const card = db.prepare("SELECT id FROM visible_card_catalog WHERE id = ? AND review_status IN ('approved', 'unreviewed')").get(cardId);
        if (!card) return res.status(404).json({ error: '角色卡不存在' });

        const existing = db.prepare('SELECT id FROM card_likes WHERE card_id = ? AND user_id = ?').get(cardId, userId);

        if (existing) {
            // Unlike
            const unlikeTransaction = db.transaction(() => {
                db.prepare('DELETE FROM card_likes WHERE card_id = ? AND user_id = ?').run(cardId, userId);
                db.prepare('UPDATE character_cards SET likes_count = CASE WHEN likes_count > 0 THEN likes_count - 1 ELSE 0 END WHERE id = ?').run(cardId);
            });
            unlikeTransaction();

            const updated = db.prepare('SELECT likes_count FROM character_cards WHERE id = ?').get(cardId);
            return res.json({ liked: false, likes_count: updated.likes_count });
        } else {
            // Like
            const likeTransaction = db.transaction(() => {
                db.prepare('INSERT INTO card_likes (card_id, user_id) VALUES (?, ?)').run(cardId, userId);
                db.prepare('UPDATE character_cards SET likes_count = likes_count + 1 WHERE id = ?').run(cardId);
            });
            likeTransaction();

            const updated = db.prepare('SELECT likes_count FROM character_cards WHERE id = ?').get(cardId);
            return res.json({ liked: true, likes_count: updated.likes_count });
        }
    } catch (err) {
        console.error('Card like error:', err);
        res.status(500).json({ error: '操作失败' });
    }
});

function countTodayCreditComments(userId, todayStr) {
    const cardCount = db.prepare(
        `SELECT COUNT(*) as count
         FROM character_comments c
         JOIN character_cards cc ON cc.id = c.card_id
         WHERE c.user_id = ? AND cc.review_status != 'unreviewed'
           AND c.created_at >= ? AND c.created_at < date(?, '+1 day')`
    ).get(userId, todayStr, todayStr).count;
    const templateCount = db.prepare(
        "SELECT COUNT(*) as count FROM ui_template_comments WHERE user_id = ? AND created_at >= ? AND created_at < date(?, '+1 day')"
    ).get(userId, todayStr, todayStr).count;
    return (cardCount || 0) + (templateCount || 0);
}

function getCommentRateRetryAfter(userId) {
    const now = Date.now();
    const recentTimes = [
        ...db.prepare('SELECT created_at FROM character_comments WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
            .all(userId, COMMENT_RATE_MAX_PER_WINDOW),
        ...db.prepare('SELECT created_at FROM ui_template_comments WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
            .all(userId, COMMENT_RATE_MAX_PER_WINDOW),
        ...db.prepare('SELECT created_at FROM card_list_comments WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
            .all(userId, COMMENT_RATE_MAX_PER_WINDOW)
    ]
        .map((row) => {
            const value = String(row.created_at || '');
            return new Date(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`).getTime();
        })
        .filter(time => Number.isFinite(time) && now - time < COMMENT_RATE_WINDOW_MS)
        .sort((a, b) => a - b);
    if (recentTimes.length < COMMENT_RATE_MAX_PER_WINDOW) return 0;
    return Math.max(1, Math.ceil((recentTimes[0] + COMMENT_RATE_WINDOW_MS - now) / 1000));
}

// ============== Comment Routes ==============
// Only surface comments whose original thread still exists and is visible.
function visibleFeatureCandidates(cardId, words, candidateId = null) {
    const candidates = "SELECT id FROM character_comments WHERE card_id = ? AND featured_at IS NOT NULL";
    const rows = db.prepare(`WITH RECURSIVE candidates(id) AS (
        ${candidates} UNION SELECT id FROM character_comments WHERE id = ? AND card_id = ?
    ), ancestors(candidate, id, parent) AS (
        SELECT c.id, c.id, c.reply_to_id FROM candidates JOIN character_comments c USING (id)
        WHERE comment_is_hidden(c.content, ?) = 0
        UNION
        SELECT a.candidate, p.id, p.reply_to_id FROM ancestors a JOIN character_comments p ON p.id = a.parent
        WHERE p.card_id = ?
    ) SELECT candidate AS id FROM ancestors JOIN character_comments c ON c.id = ancestors.id
      WHERE ancestors.parent IS NULL AND comment_is_hidden(c.content, ?) = 0`)
        .all(cardId, candidateId, cardId, words, cardId, words);
    return rows.map(row => row.id);
}

app.put('/api/cards/:cardId/comments/:id/feature', authenticateUser, (req, res) => {
    const { cardId, id } = req.params;
    const featured = req.body?.featured;
    if (typeof featured !== 'boolean') return res.status(400).json({ error: '精选状态无效' });
    const change = db.transaction(() => {
        const card = db.prepare('SELECT uploader_user_id FROM character_cards WHERE id = ?').get(cardId);
        if (!card || card.uploader_user_id !== req.user.id) return [403, { error: '只有这张卡的作者可以精选评论' }];
        const comment = db.prepare('SELECT featured_at FROM character_comments WHERE card_id = ? AND id = ?').get(cardId, id);
        if (!comment) return [404, { error: '评论不存在' }];
        if (featured && !comment.featured_at) {
            const visible = visibleFeatureCandidates(cardId, JSON.stringify(getCommentEmailBlockWords()), id);
            if (!visible.includes(id)) return [404, { error: '这条评论目前不可见' }];
            if (visible.length > 3) return [409, { error: '每张卡最多精选 3 条评论，请先取消一条' }];
            // Release slots left behind by removed threads or moderation.
            db.prepare(`UPDATE character_comments SET featured_at = NULL WHERE card_id = ? AND featured_at IS NOT NULL
                AND id NOT IN (SELECT value FROM json_each(?))`).run(cardId, JSON.stringify(visible));
        }
        db.prepare('UPDATE character_comments SET featured_at = ? WHERE card_id = ? AND id = ?')
            .run(featured ? (comment.featured_at || Date.now()) : null, cardId, id);
        return [200, { featured }];
    });
    const [status, result] = change.immediate();
    res.status(status).json(result);
});

async function getVisibleComments(req, options) {
    const {
        commentTable, likesTable, targetColumn, targetId,
        ownerTable, ownerColumn = 'uploader_user_id', ownerAlias, userId
    } = options;
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const blockWords = commentWordsForViewer(userId);
    const blockWordsJson = JSON.stringify(blockWords);
    const isCard = commentTable === 'character_comments';
    const pins = isCard ? visibleFeatureCandidates(targetId, blockWordsJson) : [];
    const pinList = JSON.stringify(pins);
    const roots = pins.length ? '(c.reply_to_id IS NULL OR c.id IN (SELECT value FROM json_each(?)))' : 'c.reply_to_id IS NULL';
    const rootParams = pins.length ? [targetId, pinList, blockWordsJson] : [targetId, blockWordsJson];
    const pageRoots = await sqliteReadPool.all(
        `SELECT c.id
         FROM ${commentTable} c
         WHERE c.${targetColumn} = ? AND ${roots}
           AND comment_is_hidden(c.content, ?) = 0
         ORDER BY ${pins.length ? 'c.featured_at DESC, ' : ''}c.created_at DESC, c.id DESC
         LIMIT ? OFFSET ?`,
        [...rootParams, limit, offset]
    );
    const rootIds = pageRoots.map(row => row.id);
    let pageTree = [];
    if (rootIds.length > 0) {
        const rootPlaceholders = rootIds.map(() => '?').join(', ');
        pageTree = await sqliteReadPool.all(
            `WITH RECURSIVE comment_tree(id) AS (
                SELECT id FROM ${commentTable} WHERE id IN (${rootPlaceholders})
                UNION ALL
                SELECT child.id
                FROM ${commentTable} child
                JOIN comment_tree parent ON child.reply_to_id = parent.id
                WHERE child.${targetColumn} = ?
                  ${pins.length ? 'AND child.id NOT IN (SELECT value FROM json_each(?))' : ''}
             )
             SELECT c.*, u.username AS author_name, owner.${ownerColumn} AS ${ownerAlias}
             FROM comment_tree tree
             JOIN ${commentTable} c ON c.id = tree.id
             LEFT JOIN users u ON c.user_id = u.id
             LEFT JOIN ${ownerTable} owner ON owner.id = c.${targetColumn}
             ORDER BY ${pins.length ? 'c.featured_at DESC, ' : ''}c.created_at DESC, c.id DESC`,
            [...rootIds, targetId, ...(pins.length ? [pinList] : [])]
        );
    }

    const hiddenIds = new Set(pageTree.filter(comment => isCommentHiddenFromDisplay(comment.content, blockWords)).map(comment => comment.id));
    const byId = new Map(pageTree.map(comment => [comment.id, comment]));
    const pageComments = pageTree
        .filter(comment => !hiddenIds.has(comment.id))
        .map(comment => {
            if (!comment.reply_to_id || !hiddenIds.has(comment.reply_to_id)) return comment;
            let parent = byId.get(comment.reply_to_id);
            while (parent && hiddenIds.has(parent.id)) parent = byId.get(parent.reply_to_id);
            return { ...comment, reply_to_id: parent?.id || null };
        });

    const rootTotalQuery = sqliteReadPool.get(
        `SELECT COUNT(*) AS count FROM ${commentTable} c
         WHERE c.${targetColumn} = ? AND ${roots}
           AND comment_is_hidden(c.content, ?) = 0`,
        rootParams
    );
    const totalQuery = sqliteReadPool.get(
        `SELECT COUNT(*) AS count FROM ${commentTable} WHERE ${targetColumn} = ?`,
        [targetId]
    );
    let likedQuery = Promise.resolve([]);
    if (userId && pageComments.length > 0) {
        const commentPlaceholders = pageComments.map(() => '?').join(', ');
        likedQuery = sqliteReadPool.all(
            `SELECT comment_id FROM ${likesTable}
             WHERE user_id = ? AND comment_id IN (${commentPlaceholders})`,
            [userId, ...pageComments.map(comment => comment.id)]
        );
    }
    const [rootTotalRow, totalRow, liked] = await Promise.all([
        rootTotalQuery, totalQuery, likedQuery
    ]);
    const rootTotal = rootTotalRow.count;
    const total = totalRow.count;
    const likedCommentIds = new Set(liked.map(row => row.comment_id));

    const result = pageComments.map(comment => ({
        ...comment,
        user_liked: likedCommentIds.has(comment.id)
    }));
    return {
        comments: result,
        total,
        root_total: rootTotal,
        has_more: offset + pageRoots.length < rootTotal,
        next_offset: offset + pageRoots.length
    };
}

app.get('/api/cards/:cardId/comments', optionalUserAuth, requireVisibleCard, guardAsync(async (req, res) => {
    try {
        const cardId = req.params.cardId;
        const userId = req.user ? req.user.id : null;
        markPerf(req, 'comments-start', { cardId, userId: userId || null });
        const result = await getVisibleComments(req, {
            commentTable: 'character_comments',
            likesTable: 'comment_likes',
            targetColumn: 'card_id',
            targetId: cardId,
            ownerTable: 'character_cards',
            ownerAlias: 'card_uploader_id',
            userId
        });
        if (!canReadCard(req, cardAccess(cardId))) return res.status(404).json({ error: '卡片不存在' });
        markPerf(req, 'comments-visible', { rows: Array.isArray(result) ? result.length : result.comments.length, total: result.total });
        res.set('Cache-Control', 'private, no-store').json(result);
    } catch (err) {
        console.error('Fetch comments error:', err);
        res.status(500).json({ error: '获取评论失败' });
    }
}));

app.post('/api/cards/:cardId/comments', authenticateUser, (req, res) => {
    try {
        const { content, reply_to_id } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ error: '评论内容不能为空' });
        }
        if (content.trim().length < 5) {
            return res.status(400).json({ error: '评论内容不能少于5个字' });
        }
        if (content.length > 5000) {
            return res.status(400).json({ error: '评论内容过长（最多5000字）' });
        }

        // Anti-spam: block 5+ consecutive identical characters
        const repeatedCharRegex = /(.)\1{4,}/;
        if (repeatedCharRegex.test(content.trim())) {
            return res.status(400).json({ error: '评论内容包含过多连续重复字符，请修改后再提交' });
        }

        const userId = req.user.id;
        const user = db.prepare('SELECT username, download_credits FROM users WHERE id = ?').get(userId);
        if (!user) return res.status(401).json({ error: '用户不存在' });
        const commentRetryAfter = getCommentRateRetryAfter(userId);
        if (commentRetryAfter > 0) {
            res.set('Retry-After', String(commentRetryAfter));
            return res.status(429).json({
                error: `评论太频繁，请 ${commentRetryAfter} 秒后再试`,
                retry_after_seconds: commentRetryAfter
            });
        }
        const card = db.prepare(
            `SELECT cc.id, cc.name, cc.uploader_user_id, cc.review_status,
                    u.username, u.email, u.email_verified, u.comment_email_notifications, u.comment_email_keywords, u.comment_email_keywords_custom
             FROM visible_card_catalog cc
             LEFT JOIN users u ON cc.uploader_user_id = u.id
             WHERE cc.id = ? AND cc.review_status IN ('approved', 'unreviewed')`
        ).get(req.params.cardId);
        if (!card) return res.status(404).json({ error: '卡片不存在或尚未通过审核' });
        if (hasDuplicateCommentContent({
            table: 'character_comments',
            itemColumn: 'card_id',
            itemId: req.params.cardId,
            userId,
            content
        })) {
            return res.status(409).json({ error: '你已经在这张卡下发布过相同内容的评论' });
        }

        const id = generateId();
        const now = new Date().toISOString();

        // Resolve reply info
        let replyToName = null;
        let replyCommentAuthor = null;
        if (reply_to_id) {
            const replyComment = db.prepare(
                `SELECT c.id, c.user_id, u.username, u.email, u.email_verified, u.comment_email_notifications, u.comment_email_keywords, u.comment_email_keywords_custom
                 FROM character_comments c
                 LEFT JOIN users u ON c.user_id = u.id
                 WHERE c.id = ? AND c.card_id = ?`
            ).get(reply_to_id, req.params.cardId);
            if (replyComment) {
                replyToName = replyComment.username || '匿名用户';
                replyCommentAuthor = replyComment;
            }
        }

        // The first three eligible comments each day earn download credits.
        const todayStr = now.slice(0, 10); // YYYY-MM-DD
        const todayCommentCount = countTodayCreditComments(userId, todayStr);
        const canEarnCredits = card.review_status === 'approved' && todayCommentCount < DAILY_CREDIT_COMMENT_LIMIT;

        // Insert comment and optionally add credits
        const insertComment = db.transaction(() => {
            const storedReplyToId = replyCommentAuthor ? reply_to_id : null;
            db.prepare(
                'INSERT INTO character_comments (id, card_id, user_id, nickname, content, reply_to_id, reply_to_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(id, req.params.cardId, userId, user.username, content.trim(), storedReplyToId, replyToName, now);
            if (canEarnCredits) {
                db.prepare('UPDATE users SET download_credits = download_credits + ? WHERE id = ?').run(COMMENT_REWARD_CREDITS, userId);
            }
        });
        insertComment();
        clearCardListCache('add-comment');
        if (replyCommentAuthor?.user_id) {
            addNotification({ userId: replyCommentAuthor.user_id, type: 'reply', actorUserId: userId, cardId: req.params.cardId });
        }

        const comment = db.prepare('SELECT * FROM character_comments WHERE id = ?').get(id);
        comment.author_name = user.username;
        comment.user_liked = false;
        comment.card_uploader_id = db.prepare('SELECT uploader_user_id FROM character_cards WHERE id = ?').get(req.params.cardId)?.uploader_user_id || null;

        const updatedUser = db.prepare('SELECT download_credits FROM users WHERE id = ?').get(userId);
        maybeSendCardHeatMilestoneEmail(req.params.cardId, req);
        let ownerNotifiedUserId = null;
        if (card.uploader_user_id && card.uploader_user_id !== userId && userEmailBound(card) && userCommentEmailNotificationsEnabled(card)) {
            sendCommentNotificationEmail({
                to: card.email,
                recipientKeywords: personalCommentEmailKeywords(card),
                ownerName: card.username,
                commenterName: user.username,
                itemType: '角色卡',
                title: card.name,
                content: content.trim()
            });
            ownerNotifiedUserId = card.uploader_user_id;
        }
        if (
            replyCommentAuthor?.user_id
            && replyCommentAuthor.user_id !== userId
            && replyCommentAuthor.user_id !== ownerNotifiedUserId
            && userEmailBound(replyCommentAuthor)
            && userCommentEmailNotificationsEnabled(replyCommentAuthor)
        ) {
            sendCommentReplyNotificationEmail({
                to: replyCommentAuthor.email,
                recipientKeywords: personalCommentEmailKeywords(replyCommentAuthor),
                ownerName: replyCommentAuthor.username,
                commenterName: user.username,
                itemType: '角色卡',
                title: card.name,
                content: content.trim()
            });
        }
        res.json({
            comment,
            comment_hidden: isCommentHiddenFromDisplay(comment.content, commentWordsForViewer(userId)),
            new_credits: updatedUser.download_credits,
            credits_earned: canEarnCredits,
            card_metrics: getCardMetrics(req.params.cardId, { viewer: { user: req.user } })
        });
    } catch (err) {
        console.error('Create comment error:', err);
        res.status(500).json({ error: '发布评论失败' });
    }
});

app.get('/api/ui-templates/:templateId/comments', optionalUserAuth, guardAsync(async (req, res) => {
    try {
        const templateId = req.params.templateId;
        const userId = req.user ? req.user.id : null;
        markPerf(req, 'ui-comments-start', { templateId, userId: userId || null });
        const template = await sqliteReadPool.get('SELECT id, uploader_user_id, review_status FROM ui_templates WHERE id = ?', [templateId]);
        markPerf(req, 'ui-comments-template-read', { found: Boolean(template), reviewStatus: template?.review_status || null });
        if (!template) return res.status(404).json({ error: '模板不存在' });
        const canView = template.review_status === 'approved'
            || (req.admin && req.admin.id)
            || isModeratorUser(req.user)
            || (req.user && template.uploader_user_id === req.user.id);
        if (!canView) return res.status(404).json({ error: '模板不存在' });

        const result = await getVisibleComments(req, {
            commentTable: 'ui_template_comments',
            likesTable: 'ui_template_comment_likes',
            targetColumn: 'template_id',
            targetId: templateId,
            ownerTable: 'ui_templates',
            ownerAlias: 'template_uploader_id',
            userId
        });
        markPerf(req, 'ui-comments-visible', { rows: Array.isArray(result) ? result.length : result.comments.length, total: result.total });
        res.set('Cache-Control', 'private, no-store').json(result);
    } catch (err) {
        console.error('Fetch UI template comments error:', err);
        res.status(500).json({ error: '获取评论失败' });
    }
}));

app.post('/api/ui-templates/:templateId/comments', authenticateUser, (req, res) => {
    try {
        const { content, reply_to_id } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ error: '评论内容不能为空' });
        }
        if (content.trim().length < 5) {
            return res.status(400).json({ error: '评论内容不能少于5个字' });
        }
        if (content.length > 5000) {
            return res.status(400).json({ error: '评论内容过长（最多5000字）' });
        }
        if (/(.)\1{4,}/.test(content.trim())) {
            return res.status(400).json({ error: '评论内容包含过多连续重复字符，请修改后再提交' });
        }

        const userId = req.user.id;
        const user = db.prepare('SELECT username, download_credits FROM users WHERE id = ?').get(userId);
        if (!user) return res.status(401).json({ error: '用户不存在' });
        const commentRetryAfter = getCommentRateRetryAfter(userId);
        if (commentRetryAfter > 0) {
            res.set('Retry-After', String(commentRetryAfter));
            return res.status(429).json({
                error: `评论太频繁，请 ${commentRetryAfter} 秒后再试`,
                retry_after_seconds: commentRetryAfter
            });
        }
        const template = db.prepare(
            `SELECT ut.id, ut.title, ut.uploader_user_id,
                    u.username, u.email, u.email_verified, u.comment_email_notifications, u.comment_email_keywords, u.comment_email_keywords_custom
             FROM ui_templates ut
             LEFT JOIN users u ON ut.uploader_user_id = u.id
             WHERE ut.id = ? AND ut.review_status = 'approved'`
        ).get(req.params.templateId);
        if (!template) return res.status(404).json({ error: '模板不存在或尚未通过审核' });
        if (hasDuplicateCommentContent({
            table: 'ui_template_comments',
            itemColumn: 'template_id',
            itemId: req.params.templateId,
            userId,
            content
        })) {
            return res.status(409).json({ error: '你已经在这个模板下发布过相同内容的评论' });
        }

        const id = generateId();
        const now = new Date().toISOString();

        let replyToName = null;
        let replyCommentAuthor = null;
        if (reply_to_id) {
            const replyComment = db.prepare(
                `SELECT c.id, c.user_id, u.username, u.email, u.email_verified, u.comment_email_notifications, u.comment_email_keywords, u.comment_email_keywords_custom
                 FROM ui_template_comments c
                 LEFT JOIN users u ON c.user_id = u.id
                 WHERE c.id = ? AND c.template_id = ?`
            ).get(reply_to_id, req.params.templateId);
            if (replyComment) {
                replyToName = replyComment.username || '匿名用户';
                replyCommentAuthor = replyComment;
            }
        }

        const todayStr = now.slice(0, 10);
        const canEarnCredits = countTodayCreditComments(userId, todayStr) < DAILY_CREDIT_COMMENT_LIMIT;

        const insertComment = db.transaction(() => {
            const storedReplyToId = replyCommentAuthor ? reply_to_id : null;
            db.prepare(
                'INSERT INTO ui_template_comments (id, template_id, user_id, nickname, content, reply_to_id, reply_to_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(id, req.params.templateId, userId, user.username, content.trim(), storedReplyToId, replyToName, now);
            if (canEarnCredits) {
                db.prepare('UPDATE users SET download_credits = download_credits + ? WHERE id = ?').run(COMMENT_REWARD_CREDITS, userId);
            }
        });
        insertComment();
        if (replyCommentAuthor?.user_id) {
            addNotification({ userId: replyCommentAuthor.user_id, type: 'reply', actorUserId: userId, templateId: req.params.templateId });
        }

        const comment = db.prepare('SELECT * FROM ui_template_comments WHERE id = ?').get(id);
        comment.author_name = user.username;
        comment.user_liked = false;
        comment.template_uploader_id = template.uploader_user_id || null;

        const updatedUser = db.prepare('SELECT download_credits FROM users WHERE id = ?').get(userId);
        let ownerNotifiedUserId = null;
        if (template.uploader_user_id && template.uploader_user_id !== userId && userEmailBound(template) && userCommentEmailNotificationsEnabled(template)) {
            sendCommentNotificationEmail({
                to: template.email,
                recipientKeywords: personalCommentEmailKeywords(template),
                ownerName: template.username,
                commenterName: user.username,
                itemType: 'UI模板',
                title: template.title,
                content: content.trim()
            });
            ownerNotifiedUserId = template.uploader_user_id;
        }
        if (
            replyCommentAuthor?.user_id
            && replyCommentAuthor.user_id !== userId
            && replyCommentAuthor.user_id !== ownerNotifiedUserId
            && userEmailBound(replyCommentAuthor)
            && userCommentEmailNotificationsEnabled(replyCommentAuthor)
        ) {
            sendCommentReplyNotificationEmail({
                to: replyCommentAuthor.email,
                recipientKeywords: personalCommentEmailKeywords(replyCommentAuthor),
                ownerName: replyCommentAuthor.username,
                commenterName: user.username,
                itemType: 'UI模板',
                title: template.title,
                content: content.trim()
            });
        }
        res.json({
            comment,
            comment_hidden: isCommentHiddenFromDisplay(comment.content, commentWordsForViewer(userId)),
            new_credits: updatedUser.download_credits,
            credits_earned: canEarnCredits,
            template_metrics: getUiTemplateMetrics(req.params.templateId, { viewer: { user: req.user } })
        });
    } catch (err) {
        console.error('Create UI template comment error:', err);
        res.status(500).json({ error: '发布评论失败' });
    }
});

app.post('/api/ui-template-comments/:id/like', authenticateUser, (req, res) => {
    try {
        const commentId = req.params.id;
        const userId = req.user.id;
        const comment = db.prepare('SELECT id, template_id FROM ui_template_comments WHERE id = ?').get(commentId);
        if (!comment) return res.status(404).json({ error: '评论不存在' });

        const existing = db.prepare('SELECT id FROM ui_template_comment_likes WHERE comment_id = ? AND user_id = ?').get(commentId, userId);
        if (existing) {
            const unlikeTransaction = db.transaction(() => {
                db.prepare('DELETE FROM ui_template_comment_likes WHERE comment_id = ? AND user_id = ?').run(commentId, userId);
                db.prepare('UPDATE ui_template_comments SET likes_count = CASE WHEN likes_count > 0 THEN likes_count - 1 ELSE 0 END WHERE id = ?').run(commentId);
            });
            unlikeTransaction();
            const updated = db.prepare('SELECT likes_count FROM ui_template_comments WHERE id = ?').get(commentId);
            return res.json({ liked: false, likes_count: updated.likes_count });
        }

        const likeTransaction = db.transaction(() => {
            db.prepare('INSERT INTO ui_template_comment_likes (comment_id, user_id) VALUES (?, ?)').run(commentId, userId);
            db.prepare('UPDATE ui_template_comments SET likes_count = likes_count + 1 WHERE id = ?').run(commentId);
        });
        likeTransaction();
        const updated = db.prepare('SELECT likes_count FROM ui_template_comments WHERE id = ?').get(commentId);
        return res.json({ liked: true, likes_count: updated.likes_count });
    } catch (err) {
        console.error('UI template comment like error:', err);
        res.status(500).json({ error: '操作失败' });
    }
});

app.delete('/api/ui-template-comments/:id', requireUserOrAdmin, (req, res) => {
    try {
        const comment = db.prepare('SELECT id, template_id, user_id, content FROM ui_template_comments WHERE id = ?').get(req.params.id);
        if (!comment) {
            return res.status(404).json({ error: '评论不存在' });
        }
        if (!req.admin && (!req.user || comment.user_id !== req.user.id)) {
            return res.status(403).json({ error: '只能删除自己发布的评论' });
        }
        const result = db.prepare('DELETE FROM ui_template_comments WHERE id = ?').run(req.params.id);
        if (result.changes === 0) {
            return res.status(404).json({ error: '评论不存在' });
        }
        logOperation({
            userType: req.admin ? 'admin' : 'user',
            userId: req.admin?.id || req.user?.id,
            username: req.admin?.username || req.user?.username,
            action: req.admin ? 'admin_delete_ui_template_comment' : 'delete_own_ui_template_comment',
            targetType: 'ui_template_comment',
            targetId: req.params.id,
            ip: getRequestIp(req),
            details: { content: comment.content?.substring(0, 50) }
        });
        res.json({
            success: true,
            template_metrics: getUiTemplateMetrics(comment.template_id, { viewer: { admin: req.admin, user: req.user } })
        });
    } catch (err) {
        console.error('Delete UI template comment error:', err);
        res.status(500).json({ error: '删除评论失败' });
    }
});

// ============== Comment Like Routes ==============
app.post('/api/comments/:id/like', authenticateUser, (req, res) => {
    try {
        const commentId = req.params.id;
        const userId = req.user.id;

        // Check if comment exists
        const comment = db.prepare(`SELECT c.id, c.card_id FROM character_comments c
            JOIN visible_card_catalog cc ON cc.id = c.card_id
            WHERE c.id = ? AND cc.review_status IN ('approved', 'unreviewed')`).get(commentId);
        if (!comment) return res.status(404).json({ error: '评论不存在' });

        // Check if already liked
        const existing = db.prepare('SELECT id FROM comment_likes WHERE comment_id = ? AND user_id = ?').get(commentId, userId);

        if (existing) {
            // Unlike: remove like and deduct credit
            const unlikeTransaction = db.transaction(() => {
                db.prepare('DELETE FROM comment_likes WHERE comment_id = ? AND user_id = ?').run(commentId, userId);
                db.prepare('UPDATE character_comments SET likes_count = CASE WHEN likes_count > 0 THEN likes_count - 1 ELSE 0 END WHERE id = ?').run(commentId);
                // Don't deduct credits on unlike (credit was already earned)
            });
            unlikeTransaction();

            const updated = db.prepare('SELECT likes_count FROM character_comments WHERE id = ?').get(commentId);
            return res.json({ liked: false, likes_count: updated.likes_count });
        } else {
            // Like: add like
            const likeTransaction = db.transaction(() => {
                db.prepare('INSERT INTO comment_likes (comment_id, user_id) VALUES (?, ?)').run(commentId, userId);
                db.prepare('UPDATE character_comments SET likes_count = likes_count + 1 WHERE id = ?').run(commentId);
            });
            likeTransaction();

            const updated = db.prepare('SELECT likes_count FROM character_comments WHERE id = ?').get(commentId);
            return res.json({ liked: true, likes_count: updated.likes_count });
        }
    } catch (err) {
        console.error('Like error:', err);
        res.status(500).json({ error: '操作失败' });
    }
});

// ---------- 书单 ----------
// 登录就能写，一人一周一个（周一零点起算，和投稿名额同一套）。规则在 public/card-list-rules.js，页面用的是同一份。
// 直接公开，不排队审核：里面只有文字和已经过审的卡。审核员和管理员可以写明原因下架。
const CARD_LIST_PAGE = 12;
const CARD_LIST_COLUMNS = `l.id, l.user_id, l.status, l.category, l.title, l.created_at, l.updated_at, l.intro, l.removed_reason, u.username, u.avatar_updated_at`;
const cardListView = (row, viewer) => ({
    id: row.id, category: row.category, title: row.title, intro: row.intro, status: row.status,
    created_at: row.created_at, updated_at: row.updated_at,
    user: { id: row.user_id, username: row.username, avatar_updated_at: row.avatar_updated_at },
    ...(viewer?.id === row.user_id ? { mine: true, removed_reason: row.removed_reason } : {})
});
const isListModerator = req => Boolean(req.admin) || isModeratorUser(req.user);
// 这一周写没写过。写过就给出下次能写的时间。
function cardListQuota(userId, now = Date.now()) {
    const week = submissionWeekStart(now);
    const written = db.prepare('SELECT id, title, status FROM card_lists WHERE user_id = ? AND week_start = ?').get(userId, week);
    return { can_write: !written, written: written && written.status === 'public' ? { id: written.id, title: written.title } : null,
        next_at: new Date((week + 7 * 86400) * 1000).toISOString() };
}
function listableCards(ids) {
    if (!ids.length) return new Map();
    return new Map(db.prepare(`SELECT id, uploader_user_id FROM visible_card_catalog
        WHERE review_status = 'approved' AND id IN (${ids.map(() => '?').join(',')})`).all(...ids).map(row => [row.id, row.uploader_user_id]));
}
// 交上来的内容先收拾一遍再查，返回能直接存的草稿。
function readCardListDraft(req, res) {
    const draft = CardListRules.tidy(req.body);
    const problems = CardListRules.problems(draft, listableCards(draft.items.map(item => item.card_id)));
    if (!problems.length) return draft;
    res.status(400).json({ error: problems[0].text, problems });
}
function saveCardListItems(listId, items) {
    db.prepare('DELETE FROM card_list_items WHERE list_id = ?').run(listId);
    const add = db.prepare('INSERT INTO card_list_items (list_id, position, card_id, reason) VALUES (?, ?, ?, ?)');
    items.forEach((item, position) => add.run(listId, position, item.card_id, item.reason));
}
function logCardList(req, action, list, details = {}) {
    const by = req.admin || req.user;
    logOperation({ userType: req.admin ? 'admin' : 'user', userId: by.id, username: by.username, action,
        targetType: 'card_list', targetId: list.id, ip: getRequestIp(req), details: { title: list.title, ...details } });
}

app.get('/api/card-lists', optionalUserAuth, guardAsync(async (req, res) => {
    const mine = req.query.mine === '1';
    if (mine && !req.user) return res.status(401).json({ error: '请先登录' });
    const where = [mine ? "l.user_id = ? AND l.status <> 'deleted'" : "l.status = 'public'"];
    const params = mine ? [req.user.id] : [];
    if (CardListRules.categories.includes(req.query.category)) { where.push('l.category = ?'); params.push(req.query.category); }
    const [before, beforeId] = String(req.query.before || '').split('_');
    if (before && beforeId) { where.push('(l.created_at, l.id) < (?, ?)'); params.push(before, beforeId); }
    const rows = await sqliteReadPool.all(`SELECT ${CARD_LIST_COLUMNS} FROM card_lists l JOIN users u ON u.id = l.user_id
        WHERE ${where.join(' AND ')} ORDER BY l.created_at DESC, l.id DESC LIMIT ${CARD_LIST_PAGE + 1}`, params);
    const page = rows.slice(0, CARD_LIST_PAGE), last = page.at(-1);
    const items = page.length ? await sqliteReadPool.all(`SELECT list_id, position, card_id FROM card_list_items
        WHERE list_id IN (${page.map(() => '?').join(',')}) ORDER BY list_id, position`, page.map(row => row.id)) : [];
    const talks = new Map(page.length ? (await sqliteReadPool.all(`SELECT list_id, COUNT(*) AS n FROM card_list_comments
        WHERE list_id IN (${page.map(() => '?').join(',')}) GROUP BY list_id`, page.map(row => row.id))).map(row => [row.list_id, row.n]) : []);
    // 封面只从前八张里挑五张还公开的，不为一页书单把每张卡都查一遍。
    const front = [...new Set(items.filter(item => item.position < 8).map(item => item.card_id))];
    const open = new Set(front.length ? (await sqliteReadPool.all(`SELECT cc.id FROM visible_card_catalog cc
        WHERE cc.review_status = 'approved' ${isGuestViewer(req) ? 'AND ' + NON_R18_CARD : ''} AND cc.id IN (${front.map(() => '?').join(',')})`, front)).map(row => row.id) : []);
    res.set('Cache-Control', 'private, no-store').json({
        items: page.map(row => {
            const cards = items.filter(item => item.list_id === row.id);
            return { ...cardListView(row, req.user), count: cards.length, comments: talks.get(row.id) || 0,
                covers: cards.map(item => item.card_id).filter(id => open.has(id)).slice(0, 5) };
        }),
        next: rows.length > CARD_LIST_PAGE ? last.created_at + '_' + last.id : null,
        me: req.user ? cardListQuota(req.user.id) : null
    });
}));

app.get('/api/card-lists/:id', optionalUserAuth, guardAsync(async (req, res) => {
    const row = await sqliteReadPool.get(`SELECT ${CARD_LIST_COLUMNS} FROM card_lists l JOIN users u ON u.id = l.user_id WHERE l.id = ?`, [req.params.id]);
    const own = Boolean(req.user && row?.user_id === req.user.id);
    if (!row || row.status === 'deleted' || (row.status === 'removed' && !own)) return res.status(404).json({ error: '这个书单不在了' });
    const cards = await sqliteReadPool.all(`SELECT i.card_id, i.reason, cc.id IS NOT NULL AS open,
            EXISTS (SELECT 1 FROM character_card_tags t WHERE t.card_id = i.card_id AND t.tag_key = 'r18') AS r18
        FROM card_list_items i LEFT JOIN visible_card_catalog cc ON cc.id = i.card_id AND cc.review_status = 'approved'
        WHERE i.list_id = ? ORDER BY i.position`, [row.id]);
    const guest = isGuestViewer(req);
    const shown = cards.filter(card => own || (card.open && !(guest && card.r18)));
    res.set('Cache-Control', 'private, no-store').json({
        ...cardListView(row, req.user), count: cards.length,
        items: shown.map(card => ({ card_id: card.card_id, reason: card.reason, ...(card.open ? {} : { closed: true }) })),
        // 看不到的原因分开说：下架了，还是登录后才能看。
        closed: own ? 0 : cards.filter(card => !card.open).length,
        locked: guest ? cards.filter(card => card.open && card.r18).length : 0
    });
}));

app.post('/api/card-lists', authenticateUser, (req, res) => {
    const now = Date.now(), quota = cardListQuota(req.user.id, now);
    const full = () => res.status(409).json({ error: '一周只能写一个书单，下周一再来', ...cardListQuota(req.user.id, now) });
    if (!quota.can_write) return full();
    const draft = readCardListDraft(req, res);
    if (!draft) return;
    const list = { id: crypto.randomUUID(), title: draft.title }, at = new Date(now).toISOString();
    try {
        db.transaction(() => {
            db.prepare(`INSERT INTO card_lists (id, user_id, week_start, category, title, intro, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(list.id, req.user.id, submissionWeekStart(now), draft.category, draft.title, draft.intro, at, at);
            saveCardListItems(list.id, draft.items);
        })();
    } catch (err) {
        if (String(err.code).startsWith('SQLITE_CONSTRAINT')) return full();
        throw err;
    }
    logCardList(req, 'create_card_list', list, { category: draft.category, cards: draft.items.length });
    res.status(201).json({ id: list.id });
});

app.put('/api/card-lists/:id', authenticateUser, (req, res) => {
    const list = db.prepare("SELECT id, title FROM card_lists WHERE id = ? AND user_id = ? AND status = 'public'").get(req.params.id, req.user.id);
    if (!list) return res.status(404).json({ error: '只能改自己公开着的书单' });
    const draft = readCardListDraft(req, res);
    if (!draft) return;
    db.transaction(() => {
        db.prepare('UPDATE card_lists SET category = ?, title = ?, intro = ?, updated_at = ? WHERE id = ?')
            .run(draft.category, draft.title, draft.intro, new Date().toISOString(), list.id);
        saveCardListItems(list.id, draft.items);
    })();
    logCardList(req, 'update_card_list', { ...list, title: draft.title }, { category: draft.category, cards: draft.items.length });
    res.json({ id: list.id });
});

// 自己的直接删。审核员和管理员下架别人的要写原因，本人能看到。
app.delete('/api/card-lists/:id', requireUserOrAdmin, (req, res) => {
    const list = db.prepare("SELECT id, title, user_id FROM card_lists WHERE id = ? AND status = 'public'").get(req.params.id);
    if (!list) return res.status(404).json({ error: '这个书单不在了' });
    const at = new Date().toISOString();
    if (req.user && list.user_id === req.user.id) {
        db.prepare("UPDATE card_lists SET status = 'deleted', updated_at = ? WHERE id = ?").run(at, list.id);
        logCardList(req, 'delete_own_card_list', list);
        return res.json({ success: true });
    }
    if (!isListModerator(req)) return res.status(403).json({ error: '只能删除自己的书单' });
    const reason = CardListRules.clean(req.body?.reason);
    if (CardListRules.count(reason) < 4 || CardListRules.count(reason) > 200) return res.status(400).json({ error: '写明下架原因，4 到 200 个字' });
    db.prepare("UPDATE card_lists SET status = 'removed', removed_reason = ?, updated_at = ? WHERE id = ?").run(reason, at, list.id);
    logCardList(req, req.admin ? 'admin_remove_card_list' : 'moderator_remove_card_list', list, { reason });
    res.json({ success: true });
});

// 书单的评论：字数、频率、重复、屏蔽词都和作品评论一样，不奖励下载次数。
// 只有公开着的书单能看能评，下架或删掉以后评论跟着看不到。
const openCardList = id => db.prepare("SELECT id, title, user_id FROM card_lists WHERE id = ? AND status = 'public'").get(id);

app.get('/api/card-lists/:id/comments', optionalUserAuth, guardAsync(async (req, res) => {
    const list = openCardList(req.params.id);
    if (!list) return res.status(404).json({ error: '这个书单不在了' });
    const page = await getVisibleComments(req, {
        commentTable: 'card_list_comments', likesTable: 'card_list_comment_likes', targetColumn: 'list_id', targetId: list.id,
        ownerTable: 'card_lists', ownerColumn: 'user_id', ownerAlias: 'list_user_id', userId: req.user?.id || null
    });
    res.set('Cache-Control', 'private, no-store').json(page);
}));

app.post('/api/card-lists/:id/comments', authenticateUser, (req, res) => {
    const { user } = req, list = openCardList(req.params.id);
    if (!list) return res.status(404).json({ error: '这个书单不在了' });
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (content.length < 5) return res.status(400).json({ error: '评论至少需要 5 个字' });
    if (content.length > 5000) return res.status(400).json({ error: '评论内容过长（最多5000字）' });
    if (/(.)\1{4,}/.test(content)) return res.status(400).json({ error: '评论内容包含过多连续重复字符，请修改后再提交' });
    const wait = getCommentRateRetryAfter(user.id);
    if (wait > 0) return res.set('Retry-After', String(wait)).status(429).json({ error: `评论太频繁，请 ${wait} 秒后再试`, retry_after_seconds: wait });
    if (hasDuplicateCommentContent({ table: 'card_list_comments', itemColumn: 'list_id', itemId: list.id, userId: user.id, content }))
        return res.status(409).json({ error: '你已经在这个书单下发布过相同内容的评论' });
    const parent = req.body.reply_to_id ? db.prepare(`SELECT c.id, c.user_id, COALESCE(u.username, c.nickname) AS name
        FROM card_list_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.list_id = ?`).get(String(req.body.reply_to_id), list.id) : null;
    if (req.body.reply_to_id && !parent) return res.status(404).json({ error: '你回复的评论已经删掉了' });

    const id = generateId();
    db.prepare(`INSERT INTO card_list_comments (id, list_id, user_id, nickname, content, reply_to_id, reply_to_name, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, list.id, user.id, user.username, content, parent?.id || null, parent?.name || null, new Date().toISOString());
    // 会被屏蔽词藏起来的评论不发消息，免得点进来什么也看不到。
    if (!isCommentHiddenFromDisplay(content)) {
        if (parent?.user_id) addNotification({ userId: parent.user_id, type: 'reply', actorUserId: user.id, listId: list.id });
        // 同一个书单只给作者留最新一条，评论多了也不会把别的消息挤掉。
        if (![user.id, parent?.user_id].includes(list.user_id)) {
            db.prepare("DELETE FROM user_notifications WHERE user_id = ? AND type = 'list_comment' AND list_id = ?").run(list.user_id, list.id);
            addNotification({ userId: list.user_id, type: 'list_comment', actorUserId: user.id, listId: list.id });
        }
    }
    res.status(201).json({
        comment: { ...db.prepare('SELECT * FROM card_list_comments WHERE id = ?').get(id), author_name: user.username, list_user_id: list.user_id, user_liked: false },
        comment_hidden: isCommentHiddenFromDisplay(content, commentWordsForViewer(user.id))
    });
});

app.post('/api/card-list-comments/:id/like', authenticateUser, (req, res) => {
    const comment = db.prepare(`SELECT c.id FROM card_list_comments c JOIN card_lists l ON l.id = c.list_id
        WHERE c.id = ? AND l.status = 'public'`).get(req.params.id);
    if (!comment) return res.status(404).json({ error: '评论不存在' });
    res.json(db.transaction(() => {
        const undone = db.prepare('DELETE FROM card_list_comment_likes WHERE comment_id = ? AND user_id = ?').run(comment.id, req.user.id).changes > 0;
        if (!undone) db.prepare('INSERT INTO card_list_comment_likes (comment_id, user_id) VALUES (?, ?)').run(comment.id, req.user.id);
        const likes = db.prepare('SELECT COUNT(*) AS n FROM card_list_comment_likes WHERE comment_id = ?').get(comment.id).n;
        db.prepare('UPDATE card_list_comments SET likes_count = ? WHERE id = ?').run(likes, comment.id);
        return { liked: !undone, likes_count: likes };
    })());
});

// 自己的能删，审核员和管理员能删别人的。底下别人的回复留着，往上挂一层。
app.delete('/api/card-list-comments/:id', requireUserOrAdmin, (req, res) => {
    const comment = db.prepare(`SELECT c.id, c.user_id, c.content, c.reply_to_id, l.title FROM card_list_comments c
        JOIN card_lists l ON l.id = c.list_id WHERE c.id = ?`).get(req.params.id);
    if (!comment) return res.status(404).json({ error: '评论不存在' });
    const own = Boolean(req.user && comment.user_id === req.user.id);
    if (!own && !isListModerator(req)) return res.status(403).json({ error: '只能删除自己发布的评论' });
    db.transaction(() => {
        db.prepare('UPDATE card_list_comments SET reply_to_id = ? WHERE reply_to_id = ?').run(comment.reply_to_id, comment.id);
        db.prepare('DELETE FROM card_list_comments WHERE id = ?').run(comment.id);
    })();
    const by = req.admin || req.user;
    logOperation({ userType: req.admin ? 'admin' : 'user', userId: by.id, username: by.username,
        action: own ? 'delete_own_list_comment' : req.admin ? 'admin_delete_list_comment' : 'moderator_delete_list_comment',
        targetType: 'card_list_comment', targetId: comment.id, ip: getRequestIp(req), details: { title: comment.title, content: comment.content.slice(0, 50) } });
    res.json({ success: true });
});

app.delete('/api/comments/:id', requireUserOrAdmin, (req, res) => {
    try {
        const comment = db.prepare('SELECT id, card_id, user_id, content FROM character_comments WHERE id = ?').get(req.params.id);
        if (!comment) {
            return res.status(404).json({ error: '评论不存在' });
        }
        if (!req.admin && (!req.user || comment.user_id !== req.user.id)) {
            return res.status(403).json({ error: '只能删除自己发布的评论' });
        }
        const result = db.prepare('DELETE FROM character_comments WHERE id = ?').run(req.params.id);
        if (result.changes === 0) {
            return res.status(404).json({ error: '评论不存在' });
        }
        clearCardListCache('delete-comment');
        logOperation({
            userType: req.admin ? 'admin' : 'user',
            userId: req.admin?.id || req.user?.id,
            username: req.admin?.username || req.user?.username,
            action: req.admin ? 'admin_delete_comment' : 'delete_own_comment',
            targetType: 'comment',
            targetId: req.params.id,
            ip: getRequestIp(req),
            details: { content: comment.content?.substring(0, 50) }
        });
        res.json({
            success: true,
            card_metrics: getCardMetrics(comment.card_id, { viewer: { admin: req.admin, user: req.user } })
        });
    } catch (err) {
        console.error('Delete comment error:', err);
        res.status(500).json({ error: '删除评论失败' });
    }
});

// ============== Admin Routes ==============
app.get('/api/admin/stats', authenticateAdmin, (req, res) => {
    try {
        markPerf(req, 'admin-stats-start');
        const totalCards = db.prepare('SELECT COUNT(*) as count FROM character_cards').get().count;
        const totalComments = db.prepare('SELECT COUNT(*) as count FROM character_comments').get().count;
        // 下载数从摘要表里取。原表一行带着整张卡，逐行读一遍会让全站停住。
        const totalDownloads = db.prepare('SELECT COALESCE(SUM(downloads_count), 0) as count FROM character_card_catalog').get().count;
        const totalUsers = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
        const totalLikes = db.prepare('SELECT COALESCE(SUM(likes_count), 0) as count FROM character_comments').get().count;
        const totalVisits = db.prepare('SELECT COUNT(*) as count FROM page_views').get().count;
        const pendingCards = db.prepare(`SELECT
            (SELECT COUNT(*) FROM character_cards WHERE review_status = 'pending') +
            (SELECT COUNT(*) FROM card_revisions WHERE status = 'pending') AS count`).get().count;
        markPerf(req, 'admin-stats-base-counts', { totalCards, totalComments, totalUsers, totalVisits, pendingCards });
        const bannedIpCount = db.prepare(
            "SELECT COUNT(*) as count FROM ip_bans WHERE is_active = 1 AND (expires_at IS NULL OR expires_at > datetime('now'))"
        ).get().count;
        const recentCards = db.prepare(
            "SELECT COUNT(*) as count FROM character_cards WHERE created_at > datetime('now', '-7 days')"
        ).get().count;
        const recentComments = db.prepare(
            "SELECT COUNT(*) as count FROM character_comments WHERE created_at > datetime('now', '-7 days')"
        ).get().count;
        const todayNewUsers = db.prepare("SELECT COUNT(*) as count FROM users WHERE created_at >= date('now')").get().count;
        const todayNewCards = db.prepare("SELECT COUNT(*) as count FROM character_cards WHERE created_at >= date('now')").get().count;
        const todayNewComments = db.prepare("SELECT COUNT(*) as count FROM character_comments WHERE created_at >= date('now')").get().count;
        const loginAttempts = db.prepare(
            "SELECT COUNT(*) as count FROM login_attempts WHERE success = 0 AND attempt_time > datetime('now', '-24 hours')"
        ).get().count;
        const topCards = db.prepare(
            'SELECT id, name, downloads_count FROM character_card_catalog ORDER BY downloads_count DESC LIMIT 10'
        ).all();
        markPerf(req, 'admin-stats-recent-counts', { bannedIpCount, recentCards, recentComments, todayNewUsers, topCards: topCards.length });

        // 7-day daily activity from operation_logs
        const dailyActivity = db.prepare(`
            SELECT date(created_at) as day,
                SUM(CASE WHEN action='upload' THEN 1 ELSE 0 END) as uploads,
                SUM(CASE WHEN action='download' THEN 1 ELSE 0 END) as downloads,
                SUM(CASE WHEN action='register' THEN 1 ELSE 0 END) as registers,
                SUM(CASE WHEN action='login' THEN 1 ELSE 0 END) as logins
            FROM operation_logs
            WHERE created_at >= date('now', '-6 days')
            GROUP BY date(created_at)
            ORDER BY day ASC
        `).all();
        markPerf(req, 'admin-stats-daily-activity', { rows: dailyActivity.length });

        // 7-day daily comments
        const dailyComments = db.prepare(`
            SELECT date(created_at) as day, COUNT(*) as comments
            FROM character_comments
            WHERE created_at >= date('now', '-6 days')
            GROUP BY date(created_at)
        `).all();
        markPerf(req, 'admin-stats-daily-comments', { rows: dailyComments.length });

        // 7-day daily visits
        const dailyVisits = db.prepare(`
            SELECT date(created_at) as day, COUNT(*) as visits
            FROM page_views
            WHERE created_at >= date('now', '-6 days')
            GROUP BY date(created_at)
        `).all();
        markPerf(req, 'admin-stats-daily-visits', { rows: dailyVisits.length });

        res.json({
            totalCards, totalComments, totalDownloads, totalUsers, totalLikes, totalVisits,
            recentCards, recentComments, todayNewUsers, todayNewCards, todayNewComments,
            loginAttempts, pendingCards, bannedIpCount, topCards, dailyActivity, dailyComments, dailyVisits
        });
        markPerf(req, 'admin-stats-response-json');
    } catch (err) {
        console.error('Stats error:', err);
        res.status(500).json({ error: '获取统计失败' });
    }
});

app.get('/api/admin/cards', authenticateAdmin, (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const offset = (page - 1) * limit;
        const search = req.query.search || '';
        const status = req.query.status || '';
        markPerf(req, 'admin-cards-start', { page, limit, hasSearch: Boolean(search), status });

        const from = `FROM character_cards cc
            LEFT JOIN users u ON cc.uploader_user_id = u.id
            LEFT JOIN card_revisions r INDEXED BY idx_card_revisions_summary ON r.card_id = cc.id AND r.status = 'pending'`;
        let query = `SELECT cc.id, cc.name, cc.description, cc.creator_notes, cc.downloads_count,
                            cc.uploader_user_id, u.username AS uploader_username,
                            cc.review_status, cc.reviewed_at, cc.rejection_reason, cc.uploader_ip_address,
                            cc.created_at, cc.latest_rank_at, cc.updated_at, cc.audience
                     ${from}`;
        let countQuery = 'SELECT COUNT(*) as count ' + from;
        const params = [];
        const countParams = [];
        const whereParts = [];
        if (status === 'pending') {
            whereParts.push("(cc.review_status = 'pending' OR r.card_id IS NOT NULL)");
        } else if (['approved', 'rejected', 'unreviewed'].includes(status)) {
            whereParts.push('cc.review_status = ? AND r.card_id IS NULL');
            params.push(status);
            countParams.push(status);
        }

        if (search) {
            const searchParam = `%${search}%`;
            whereParts.push(`(cc.name LIKE ? OR cc.description LIKE ? OR cc.creator_notes LIKE ? OR u.username LIKE ?
                OR r.name LIKE ? OR r.description LIKE ? OR r.creator_notes LIKE ?)`);
            params.push(...Array(7).fill(searchParam));
            countParams.push(...Array(7).fill(searchParam));
        }

        if (whereParts.length) {
            const where = ` WHERE ${whereParts.join(' AND ')}`;
            query += where;
            countQuery += where;
        }
        markPerf(req, 'admin-cards-query-built', { whereParts: whereParts.length });

        const total = db.prepare(countQuery).get(...countParams).count;
        markPerf(req, 'admin-cards-count', { total });
        query += ' ORDER BY cc.created_at DESC LIMIT ? OFFSET ?';
        params.push(limit, offset);

        const cards = db.prepare(query).all(...params);
        const revisions = listCardRevisions(cards);
        for (const card of cards) attachReviewState(card, revisions.get(card.id));
        markPerf(req, 'admin-cards-list', { rows: cards.length });
        res.json({ cards, total, page, limit, totalPages: Math.ceil(total / limit) });
        markPerf(req, 'admin-cards-response-json', { rows: cards.length });
    } catch (err) {
        console.error('Admin cards error:', err);
        res.status(500).json({ error: '获取卡片列表失败' });
    }
});

// 审核已公开作品的新版：通过就写回作品（换了文件的排进最近更新、通知收藏和关注的人），退回就留着原因给作者，
// 旧版自始至终照常公开。作品一直是「已过审」，所以不再送下载次数，也不占新卡名额。
function reviewCardRevision(req, res, { card, revision, status, reason, approvalNote, pauseHours, visibility }) {
    const actor = getModerationActor(req);
    const decide = db.transaction(() => {
        const reviewedAt = Date.now();
        const now = new Date(reviewedAt).toISOString();
        const current = db.prepare("SELECT revision_version FROM card_revisions WHERE card_id = ? AND status = 'pending'").get(card.id);
        if (!current || current.revision_version !== revision.revision_version || cardVisibility(card.id)?.moderation_state) return false;
        const log = action => logOperation({
            userType: actor.userType, userId: actor.userId, username: actor.username, action,
            targetType: 'card', targetId: card.id, ip: getRequestIp(req),
            details: {
                name: revision.name || card.name, file_changed: Boolean(revision.file_changed),
                pause_hours: pauseHours || undefined, reason: status === 'rejected' ? reason : undefined,
                reviewer_type: actor.reviewerType, reviewer_id: actor.userId, reviewer_username: actor.username
            }
        });
        if (status === 'rejected') {
            db.prepare("UPDATE card_revisions SET status = 'rejected', rejection_reason = ?, reviewed_at = ?, revision_version = ? WHERE card_id = ?")
                .run(reason, now, crypto.randomUUID(), card.id);
            rememberReturn(card.id, card.uploader_user_id);
            applySubmissionPause(card.uploader_user_id, 'upload', pauseHours, reviewedAt);
            log('reject_card_revision');
            return { emails: [] };
        }
        if (revision.data_hash && db.prepare('SELECT 1 FROM character_cards WHERE data_hash = ? AND id != ?').get(revision.data_hash, card.id)) {
            return { duplicate: true };
        }
        const before = db.prepare('SELECT data, follow_notified_at FROM character_cards WHERE id = ?').get(card.id);
        const fields = ['name = ?', 'description = ?', 'avatar_url = ?', 'creator_notes = ?', 'audience = ?', 'updated_at = ?'];
        const values = [revision.name, revision.description, revision.avatar_url, revision.creator_notes || '', revision.audience, now];
        if (revision.detail_preview) {
            fields.push('detail_preview = ?');
            values.push(revision.detail_preview);
        }
        if (revision.data) {
            fields.push('data = ?', 'data_hash = ?');
            values.push(revision.data, revision.data_hash);
            pushCardUiTemplateSummaryUpdate(fields, values, revision.data);
        }
        // 和原来一样按送审时间排进最近更新（审得慢不吃亏）。
        if (revision.file_changed) {
            fields.push('latest_rank_at = ?');
            values.push(revision.submitted_at || now);
        }
        values.push(card.id);
        const change = db.prepare(`UPDATE character_cards SET ${fields.join(', ')} WHERE id = ? AND review_status IN ('approved', 'unreviewed')`).run(...values);
        if (!change.changes) return false;
        db.prepare('DELETE FROM card_revisions WHERE card_id = ?').run(card.id);
        // 无收益区的更新不进推荐。
        const free = card.review_status === 'unreviewed';
        if (revision.file_changed && revision.data && !free) {
            recommendations.replace(db, card.id, recommendationContentHash(before.data), recommendationContentHash(revision.data));
            recommendations.approve(db, card.id, now);
        }
        syncCardTags(card.id, revision.creator_notes || '');
        syncCardDiscovery(card.id, revision.data, revision.name, revision.description, revision.creator_notes || '', false);
        if (approvalNote) {
            const note = db.prepare(
                'INSERT INTO card_approval_notes (card_id, user_id, card_name, approval_note, created_at) VALUES (?, ?, ?, ?, ?)'
            ).run(card.id, card.uploader_user_id, revision.name || card.name, approvalNote, now);
            insertNotification({ userId: card.uploader_user_id, type: 'card_approval_note', cardId: card.id, approvalNoteId: note.lastInsertRowid });
        }
        let emails = [];
        // 只有换了文件才算作品更新：通知收藏和关注的人；只改名字简介不打扰他们。
        if (revision.file_changed && !visibility.author_hidden) {
            emails = recordCardUpdate({
                id: card.id, name: revision.name || card.name, uploader_user_id: card.uploader_user_id, username: card.username,
                follow_notified_at: before.follow_notified_at, revision: revision.data_hash || now
            }, now, !free);
        }
        log('approve_card_revision');
        return { emails };
    });
    const result = decide.immediate();
    if (!result) return res.status(409).json({ error: '这份新版已经处理过了，请刷新后再看' });
    if (result.duplicate) return res.status(409).json({ error: '新版的文件和站内另一张卡完全相同，不能通过' });
    for (const email of result.emails) followerEmailQueue.push(email);
    if (result.emails.length) drainFollowerEmails();
    clearCardImageCaches(card.id);
    if (status === 'approved') warmCardDownloadCache(card.id);
    clearCardListCache('card-revision');
    if (userEmailBound(card)) {
        sendReviewResultEmail({
            to: card.email, username: card.username, itemType: '角色卡更新',
            title: revision.name || card.name, status, approvalNote,
            reason: status === 'rejected' ? reason : ''
        });
    }
    const updated = db.prepare(
        'SELECT id, name, description, creator_notes, downloads_count, uploader_user_id, review_status, reviewed_at, rejection_reason, uploader_ip_address, created_at, latest_rank_at, updated_at FROM character_cards WHERE id = ?'
    ).get(card.id);
    attachUiTemplateSummary(updated);
    updated.pending_revision = revisionSummary(cardRevision(card.id));
    res.json({ success: true, revision: status, card: sanitizeCharacterCardForClient(updated, { viewer: { admin: req.admin, user: req.user } }) });
}

app.put('/api/admin/cards/:id/review', requireModeration, (req, res) => {
    try {
        const { id } = req.params;
        const status = String(req.body.status || '').trim();
        const pauseHours = reviewPauseHours(req.body, status);
        if (pauseHours === null) return res.status(400).json({ error: '暂停时长无效' });
        const reason = String(req.body.reason || '').trim();
        if (!['approved', 'rejected'].includes(status)) {
            return res.status(400).json({ error: '审核状态无效' });
        }
        if (reviewTextTooLong(reason)) return res.status(400).json({ error: `退回原因最多 ${REVIEW_TEXT_MAX} 字` });
        if (status === 'rejected' && [...reason].length < 10) {
            return res.status(400).json({ error: '退回原因至少写 10 个字，作者会看到它' });
        }

        const rawNote = req.body.approval_note;
        if (rawNote !== undefined && typeof rawNote !== 'string') {
            return res.status(400).json({ error: '审核建议必须是文字' });
        }
        const approvalNote = (rawNote || '').trim();
        if (approvalNote && status !== 'approved') return res.status(400).json({ error: '通过时才能附上审核建议' });
        if (reviewTextTooLong(approvalNote)) {
            return res.status(400).json({ error: `审核建议最多 ${REVIEW_TEXT_MAX} 字` });
        }

        const card = db.prepare(
            `SELECT cc.id, cc.name, cc.uploader_user_id, cc.review_status, cc.reviewed_at, cc.updated_at, cc.follow_notified_at,
                    COALESCE(cc.data_hash, cc.updated_at, cc.reviewed_at) AS revision,
                    u.username, u.email, u.email_verified
             FROM character_cards cc
             LEFT JOIN users u ON cc.uploader_user_id = u.id
             WHERE cc.id = ?`
        ).get(id);
        if (!card) return res.status(404).json({ error: '卡片不存在' });
        if (req.user && card.uploader_user_id === req.user.id) {
            return res.status(403).json({ error: '自己的卡片请交给其他审核员处理' });
        }
        const visibility = cardVisibility(id);
        if (visibility.moderation_state) {
            return res.status(409).json({ error: '此卡已暂时下架，请在下架列表中复核' });
        }
        // 投无收益区的卡，通过后公开但不计收益、不进榜单和推荐、不送下载次数。
        const free = inFreeZone(id), passed = free ? 'unreviewed' : 'approved';

        if (pauseHours && !card.uploader_user_id) return res.status(400).json({ error: '该卡没有关联作者，无法暂停投稿' });
        if (approvalNote && !card.username) return res.status(400).json({ error: '该卡没有关联作者，无法发送审核建议' });
        // 已公开作品的新版另走一条：作品本身一直公开，审的是那份新版。
        const revision = isPublicCardStatus(card.review_status)
            ? db.prepare("SELECT * FROM card_revisions WHERE card_id = ? AND status = 'pending'").get(id) : null;
        // Previously, a late decision could review a newer submission or fall
        // through to rejecting the live original (and deducting author credits).
        const expected = req.body.card_version;
        if ((revision && expected === undefined) || (expected !== undefined && expected !== cardVersion(card, revision))
            || (!revision && isPublicCardStatus(card.review_status) && status === 'rejected')) {
            return res.status(409).json({ error: '送审内容已经变更或处理完毕，请刷新后再审核' });
        }
        if (revision) return reviewCardRevision(req, res, { card, revision, status, reason, approvalNote, pauseHours, visibility });
        if (pauseHours && card.review_status === 'rejected') return res.status(409).json({ error: '这张卡已被退回' });
        // A retried approval must not change the original approval time or send rewards again.
        if (status === 'approved' && isPublicCardStatus(card.review_status)) {
            if (approvalNote) {
                const original = db.prepare('SELECT approval_note FROM card_approval_notes WHERE card_id = ? AND created_at = ? AND user_id = ?')
                    .get(id, card.reviewed_at, card.uploader_user_id);
                if (original?.approval_note !== approvalNote) {
                    return res.status(409).json({ error: '这张卡已经通过，这条留言未发送' });
                }
            }
            return res.json({ success: true, card: { id, review_status: card.review_status } });
        }
        const reviewAndReward = db.transaction(() => {
            const reviewedAt = Date.now();
            const now = new Date(reviewedAt).toISOString();
            // An ordinary pending card already has its place. A direct approval of a
            // rejected card whose place was returned must acquire one before publication.
            if (status === 'approved') {
                const restriction = publicationLimitError(card.uploader_user_id, id, reviewedAt);
                if (restriction) return { error: restriction };
            }
            const change = db.prepare(
                `UPDATE character_cards
                 SET review_status = ?, reviewed_by_admin_id = ?, reviewed_at = ?, rejection_reason = ?
                 WHERE id = ? AND review_status = ? AND reviewed_at IS ? AND updated_at IS ?`
            ).run(status === 'approved' ? passed : status, req.admin?.id || null, now, status === 'rejected' ? reason : null, id, card.review_status, card.reviewed_at, card.updated_at);
            if (!change.changes) return false;
            applySubmissionPause(card.uploader_user_id, 'upload', pauseHours, reviewedAt);
            let emails = [];
            if (status === 'approved') {
                recordPublicationSlot(card.uploader_user_id, id, reviewedAt, true);
                if (!free) recommendations.approve(db, id, now);
                if (approvalNote) {
                    const note = db.prepare(
                        'INSERT INTO card_approval_notes (card_id, user_id, card_name, approval_note, created_at) VALUES (?, ?, ?, ?, ?)'
                    ).run(id, card.uploader_user_id, card.name, approvalNote, now);
                    insertNotification({ userId: card.uploader_user_id, type: 'card_approval_note', cardId: id, approvalNoteId: note.lastInsertRowid });
                }
                if (!visibility.author_hidden) emails = recordCardUpdate(card, now, !free);
            } else {
                db.prepare('DELETE FROM card_publication_slots WHERE card_id = ? AND approved = 0').run(id);
                rememberReturn(id, card.uploader_user_id);
            }
            if (status === 'approved' && card.review_status !== 'approved' && card.uploader_user_id && !free) {
                db.prepare('UPDATE users SET download_credits = download_credits + 3 WHERE id = ?').run(card.uploader_user_id);
            }
            if (status !== 'approved' && card.review_status === 'approved' && card.uploader_user_id) {
                db.prepare('UPDATE users SET download_credits = MAX(0, download_credits - 3) WHERE id = ?').run(card.uploader_user_id);
            }
            const actor = getModerationActor(req);
            logOperation({
                userType: actor.userType,
                userId: actor.userId,
                username: actor.username,
                action: req.admin
                    ? (status === 'approved' ? 'admin_approve_card' : 'admin_reject_card')
                    : (status === 'approved' ? 'moderator_approve_card' : 'moderator_reject_card'),
                targetType: 'card',
                targetId: id,
                ip: getRequestIp(req),
                details: {
                    name: card.name,
                    pause_hours: pauseHours || undefined,
                    reason: status === 'rejected' ? reason : undefined,
                    reviewer_type: actor.reviewerType,
                    reviewer_id: actor.userId,
                    reviewer_username: actor.username
                }
            });
            return { emails };
        });
        const result = reviewAndReward.immediate();
        if (!result) return res.status(409).json({ error: '审核状态已变更，请刷新后再操作' });
        if (result.error) return res.status(429).json(result.error);
        for (const email of result.emails) followerEmailQueue.push(email);
        if (result.emails.length) drainFollowerEmails();

        clearCardImageCaches(id);
        clearCardListCache('card-review');
        const updated = db.prepare(
            'SELECT id, name, description, creator_notes, downloads_count, uploader_user_id, review_status, reviewed_at, rejection_reason, uploader_ip_address, created_at, latest_rank_at, updated_at FROM character_cards WHERE id = ?'
        ).get(id);
        attachUiTemplateSummary(updated);

        if (userEmailBound(card)) {
            sendReviewResultEmail({
                to: card.email,
                username: card.username,
                itemType: free ? '无收益区角色卡' : '角色卡',
                title: card.name,
                status,
                approvalNote,
                reason: status === 'rejected' ? reason : ''
            });
        }
        res.json({ success: true, card: sanitizeCharacterCardForClient(updated, { viewer: { admin: req.admin, user: req.user } }) });
    } catch (err) {
        console.error('Admin review card error:', err);
        res.status(500).json({ error: '审核失败' });
    }
});

app.delete('/api/admin/cards/:id', authenticateAdmin, (req, res) => {
    try {
        const card = db.prepare(
            `SELECT name, uploader_user_id, review_status, views_count, downloads_count,
                    ${cardCommentHeatCountExpr('character_cards')} AS comment_heat_count
             FROM character_cards WHERE id = ?`
        ).get(req.params.id);
        if (!card) return res.status(404).json({ error: '卡片不存在' });
        const deleteAndReclaim = db.transaction(() => {
            db.prepare('DELETE FROM character_cards WHERE id = ?').run(req.params.id);
            if (card.uploader_user_id && card.review_status === 'approved') {
                db.prepare('UPDATE users SET download_credits = MAX(0, download_credits - 3) WHERE id = ?').run(card.uploader_user_id);
            }
            return retainDeletedContentHeat(card);
        });
        const retainedHeat = deleteAndReclaim();
        clearCardImageCaches(req.params.id);
        clearCardListCache('admin-card-delete');
        logOperation({ userType: 'admin', userId: req.admin.id, username: req.admin.username, action: 'admin_delete_card', targetType: 'card', targetId: req.params.id, ip: getRequestIp(req), details: { name: card?.name, retained_heat: retainedHeat } });
        res.json({ success: true });
    } catch (err) {
        console.error('Admin delete card error:', err);
        res.status(500).json({ error: '删除失败' });
    }
});

app.get('/api/admin/comments', authenticateAdmin, (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const offset = (page - 1) * limit;

        const total = db.prepare('SELECT COUNT(*) as count FROM character_comments').get().count;
        const comments = db.prepare(
            `SELECT c.*, cc.name as card_name
             FROM character_comments c
             LEFT JOIN character_cards cc ON c.card_id = cc.id
             ORDER BY c.created_at DESC LIMIT ? OFFSET ?`
        ).all(limit, offset);

        res.json({ comments, total, page, limit, totalPages: Math.ceil(total / limit) });
    } catch (err) {
        console.error('Admin comments error:', err);
        res.status(500).json({ error: '获取评论列表失败' });
    }
});

app.delete('/api/admin/comments/:id', authenticateAdmin, (req, res) => {
    try {
        const comment = db.prepare('SELECT card_id, user_id, content FROM character_comments WHERE id = ?').get(req.params.id);
        const result = db.prepare('DELETE FROM character_comments WHERE id = ?').run(req.params.id);
        if (result.changes === 0) return res.status(404).json({ error: '评论不存在' });
        clearCardListCache('delete-comment');
        logOperation({ userType: 'admin', userId: req.admin.id, username: req.admin.username, action: 'admin_delete_comment', targetType: 'comment', targetId: req.params.id, ip: getRequestIp(req), details: { content: comment?.content?.substring(0, 50) } });
        res.json({ success: true });
    } catch (err) {
        console.error('Admin delete comment error:', err);
        res.status(500).json({ error: '删除失败' });
    }
});

// 发现账号被盗用时使用：所有用户、审核员和管理员的登录立即失效。
// 登录版本号整体加一；没有用环境变量固定密钥时，同时换掉签名密钥，连伪造的令牌也一起作废。
app.post('/api/admin/sessions/revoke-all', authenticateAdmin, (req, res) => {
    try {
        const requirePasswordChange = req.body?.require_password_change === true;
        const counts = db.transaction(() => ({
            users: db.prepare(requirePasswordChange
                ? 'UPDATE users SET token_version = COALESCE(token_version, 0) + 1, must_change_password = 1'
                : 'UPDATE users SET token_version = COALESCE(token_version, 0) + 1').run().changes,
            admins: db.prepare('UPDATE admin_users SET token_version = COALESCE(token_version, 0) + 1').run().changes,
            password_change_required: requirePasswordChange
        }))();
        const secretRotated = rotateJwtSecret();
        logOperation({
            userType: 'admin', userId: req.admin.id, username: req.admin.username,
            action: 'revoke_all_sessions', targetType: 'system', targetId: 'sessions',
            ip: getRequestIp(req), details: { ...counts, secret_rotated: secretRotated }
        });
        clearAdminAuthCookie(res);
        res.set('Cache-Control', 'no-store').json({ success: true, ...counts, secret_rotated: secretRotated });
    } catch (err) {
        console.error('Revoke sessions error:', err);
        res.status(500).json({ error: '操作失败，请重试' });
    }
});

app.get('/api/admin/settings', authenticateAdmin, (req, res) => {
    try {
        // 后台设置页只用到能在后台改的这几项和展示窗。发信、STA1N API、人机验证的密钥只在各自面板里打码显示，
        // 这里一律不发：哪怕后台页面被塞进脚本，也读不到密钥原文。
        const readable = new Set([...ALLOWED_SETTINGS_KEYS, 'plaza_showcase']);
        const settings = db.prepare('SELECT key, value FROM settings').all();
        const result = {};
        settings.forEach((setting) => {
            if (readable.has(setting.key)) result[setting.key] = setting.value;
        });
        res.set('Cache-Control', 'private, no-store').json(result);
    } catch (err) {
        res.status(500).json({ error: '获取设置失败' });
    }
});

app.get('/api/admin/turnstile-settings', authenticateAdmin, (req, res) => {
    try {
        const dbSecretKey = getSettingValue('turnstile_secret_key');
        const config = getTurnstileConfig();
        res.json({
            configured: Boolean(config.siteKey && config.secretKey),
            site_key: config.siteKey || '',
            secret_key_configured: Boolean(config.secretKey),
            secret_key_masked: maskSecret(config.secretKey),
            secret_key_source: dbSecretKey ? 'admin' : (TURNSTILE_SECRET_KEY ? 'environment' : 'none')
        });
    } catch (err) {
        console.error('Turnstile settings load error:', err);
        res.status(500).json({ error: '获取 Turnstile 设置失败' });
    }
});

app.put('/api/admin/turnstile-settings', authenticateAdmin, (req, res) => {
    try {
        const siteKey = String(req.body.site_key || '').trim();
        const secretKey = typeof req.body.secret_key === 'string' ? req.body.secret_key.trim() : '';
        const clearSecretKey = req.body.clear_secret_key === true || req.body.clear_secret_key === 'true';
        if (siteKey.length > 100 || (siteKey && siteKey.length < 8)) {
            return res.status(400).json({ error: 'Turnstile 站点密钥格式不正确' });
        }
        if (secretKey.length > 100 || (secretKey && secretKey.length < 8)) {
            return res.status(400).json({ error: 'Turnstile 私密密钥格式不正确' });
        }
        const effectiveSecretKey = clearSecretKey
            ? TURNSTILE_SECRET_KEY
            : (secretKey || getSettingValue('turnstile_secret_key') || TURNSTILE_SECRET_KEY);
        if (siteKey && !effectiveSecretKey) {
            return res.status(400).json({ error: '填写站点密钥时也需要填写私密密钥' });
        }

        if (clearSecretKey) db.prepare('DELETE FROM settings WHERE key = ?').run('turnstile_secret_key');
        else if (secretKey) setSettingValue('turnstile_secret_key', secretKey);
        setSettingValue('turnstile_site_key', siteKey);

        const config = getTurnstileConfig();

        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_update_turnstile_settings',
            targetType: 'settings',
            targetId: 'turnstile',
            ip: getRequestIp(req),
            details: {
                configured: Boolean(config.siteKey && config.secretKey),
                secret_key_updated: Boolean(secretKey),
                secret_key_cleared: clearSecretKey
            }
        });

        const dbSecretKey = getSettingValue('turnstile_secret_key');
        res.json({
            success: true,
            configured: Boolean(config.siteKey && config.secretKey),
            site_key: config.siteKey || '',
            secret_key_configured: Boolean(config.secretKey),
            secret_key_masked: maskSecret(config.secretKey),
            secret_key_source: dbSecretKey ? 'admin' : (TURNSTILE_SECRET_KEY ? 'environment' : 'none')
        });
    } catch (err) {
        console.error('Turnstile settings save error:', err);
        res.status(500).json({ error: '保存 Turnstile 设置失败' });
    }
});

app.get('/api/admin/tips', authenticateAdmin, (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = 50;
        const status = ['success', 'failed', 'pending'].includes(req.query.status) ? req.query.status : '';
        const where = status ? 'WHERE t.status = ?' : '';
        const params = status ? [status] : [];
        const total = db.prepare(`SELECT COUNT(*) AS count FROM author_tips t ${where}`).get(...params).count;
        const tips = db.prepare(
            `SELECT t.id, t.cookies, t.message, t.quota, t.newapi_user_id, t.quota_before, t.quota_after, t.status, t.error, t.created_at, t.completed_at,
                    t.tipper_user_id AS tipper_id, tipper.username AS tipper_name, t.author_user_id AS author_id, author.username AS author_name
             FROM author_tips t
             LEFT JOIN users tipper ON tipper.id = t.tipper_user_id
             LEFT JOIN users author ON author.id = t.author_user_id
             ${where}
             ORDER BY t.id DESC LIMIT ? OFFSET ?`
        ).all(...params, limit, (page - 1) * limit);
        const summary = db.prepare(
            `SELECT COUNT(CASE WHEN status = 'success' THEN 1 END) AS success_count,
                    COALESCE(SUM(CASE WHEN status = 'success' THEN cookies END), 0) AS cookies_success,
                    COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed_count
             FROM author_tips`
        ).get();
        res.json({ tips, total, totalPages: Math.ceil(total / limit), summary });
    } catch (err) {
        console.error('Admin tips error:', err);
        res.status(500).json({ error: '获取打赏记录失败' });
    }
});

app.get('/api/admin/email-settings', authenticateAdmin, (req, res) => {
    try {
        const dbApiKey = getSettingValue('resend_api_key');
        const config = getEmailConfig();
        res.json({
            configured: Boolean(config.apiKey && config.from),
            api_key_configured: Boolean(config.apiKey),
            api_key_masked: maskSecret(config.apiKey),
            api_key_source: dbApiKey ? 'admin' : (RESEND_API_KEY ? 'environment' : 'none'),
            from: config.from || '',
            public_base_url: getSettingValue('public_base_url') || process.env.PUBLIC_BASE_URL || process.env.SITE_URL || '',
            admin_emails: getAdminNotificationEmails().join('\n'),
            admin_emails_source: getSettingValue('admin_notification_emails') ? 'admin' : (ADMIN_NOTIFICATION_EMAILS ? 'environment' : 'none'),
            comment_block_words: getCommentEmailBlockWords().join('\n')
        });
    } catch (err) {
        console.error('Email settings load error:', err);
        res.status(500).json({ error: '获取邮件设置失败' });
    }
});

app.put('/api/admin/email-settings', authenticateAdmin, (req, res) => {
    try {
        const apiKey = typeof req.body.api_key === 'string' ? req.body.api_key.trim() : '';
        const clearApiKey = req.body.clear_api_key === true || req.body.clear_api_key === 'true';
        const from = normalizeEmail(req.body.from);
        const publicBaseUrl = String(req.body.public_base_url || '').trim().replace(/\/+$/, '');
        const adminEmailsRaw = String(req.body.admin_emails || '').trim();
        const commentBlockWordsRaw = String(req.body.comment_block_words ?? '').trim();
        const invalidAdminEmails = findInvalidEmails(adminEmailsRaw);
        const nonQqAdminEmails = findNonQqEmails(adminEmailsRaw);

        if (!from) return res.status(400).json({ error: '请输入有效的发件邮箱' });
        if (publicBaseUrl && !/^https?:\/\//i.test(publicBaseUrl)) {
            return res.status(400).json({ error: '站点公网地址必须以 http:// 或 https:// 开头' });
        }
        if (apiKey && apiKey.length < 12) return res.status(400).json({ error: 'API Key 看起来太短了' });
        if (invalidAdminEmails.length > 0) {
            return res.status(400).json({ error: `管理员通知邮箱格式不正确：${invalidAdminEmails.slice(0, 3).join('、')}` });
        }
        if (nonQqAdminEmails.length > 0) {
            return res.status(400).json({ error: `管理员通知邮箱仅支持 QQ 邮箱：${nonQqAdminEmails.slice(0, 3).join('、')}` });
        }
        if (commentBlockWordsRaw.length > 5000) {
            return res.status(400).json({ error: '评论邮件屏蔽词太多了，请删减后再保存' });
        }

        if (clearApiKey) {
            db.prepare('DELETE FROM settings WHERE key = ?').run('resend_api_key');
        } else if (apiKey) {
            setSettingValue('resend_api_key', apiKey);
        }
        const adminEmails = parseEmailList(adminEmailsRaw);
        setSettingValue('resend_from', from);
        db.prepare("DELETE FROM settings WHERE key IN ('zeabur_email_api_key', 'zeabur_email_from', 'zeabur_email_endpoint')").run();
        setSettingValue('public_base_url', publicBaseUrl);
        setSettingValue('admin_notification_emails', adminEmails.join('\n'));
        setSettingValue('comment_email_block_words', parseCommentEmailBlockWords(commentBlockWordsRaw).join('\n'));

        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_update_email_settings',
            targetType: 'settings',
            targetId: 'email',
            ip: getRequestIp(req),
            details: {
                from,
                api_key_updated: Boolean(apiKey),
                api_key_cleared: clearApiKey,
                admin_email_count: adminEmails.length,
                comment_block_word_count: parseCommentEmailBlockWords(commentBlockWordsRaw).length
            }
        });

        const dbApiKey = getSettingValue('resend_api_key');
        const config = getEmailConfig();
        res.json({
            success: true,
            configured: Boolean(config.apiKey && config.from),
            api_key_configured: Boolean(config.apiKey),
            api_key_masked: maskSecret(config.apiKey),
            api_key_source: dbApiKey ? 'admin' : (RESEND_API_KEY ? 'environment' : 'none'),
            from: config.from || '',
            public_base_url: publicBaseUrl,
            admin_emails: getAdminNotificationEmails().join('\n'),
            admin_emails_source: getSettingValue('admin_notification_emails') ? 'admin' : (ADMIN_NOTIFICATION_EMAILS ? 'environment' : 'none'),
            comment_block_words: getCommentEmailBlockWords().join('\n')
        });
    } catch (err) {
        console.error('Email settings save error:', err);
        res.status(500).json({ error: '保存邮件设置失败' });
    }
});

app.get('/api/admin/newapi-settings', authenticateAdmin, (req, res) => {
    try {
        const dbToken = getSettingValue('newapi_admin_token');
        const config = getNewApiConfig();
        res.json({
            configured: isNewApiConfigured(),
            base_url: config.baseUrl || '',
            admin_user_id: config.adminUserId || '',
            admin_token_configured: Boolean(config.adminToken),
            admin_token_masked: maskSecret(config.adminToken),
            admin_token_source: dbToken ? 'admin' : (NEWAPI_ADMIN_TOKEN ? 'environment' : 'none'),
            heat_per_cookie: NEWAPI_HEAT_PER_COOKIE,
            quota_per_cookie: NEWAPI_QUOTA_PER_COOKIE
        });
    } catch (err) {
        console.error('New API settings load error:', err);
        res.status(500).json({ error: '获取 STA1N API 设置失败' });
    }
});

app.put('/api/admin/newapi-settings', authenticateAdmin, (req, res) => {
    try {
        const baseUrl = normalizeBaseUrl(req.body.base_url);
        const adminUserId = String(req.body.admin_user_id || '').trim();
        const adminToken = typeof req.body.admin_token === 'string' ? req.body.admin_token.trim() : '';
        const clearAdminToken = req.body.clear_admin_token === true || req.body.clear_admin_token === 'true';

        if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
            return res.status(400).json({ error: 'STA1N API 地址必须以 http:// 或 https:// 开头' });
        }
        if (adminUserId && !/^\d{1,18}$/.test(adminUserId)) {
            return res.status(400).json({ error: '管理用户 ID 必须是数字' });
        }
        if (adminToken && adminToken.length < 8) {
            return res.status(400).json({ error: '管理员 Token 看起来太短了' });
        }

        setSettingValue('newapi_base_url', baseUrl);
        setSettingValue('newapi_admin_user_id', adminUserId);
        if (clearAdminToken) {
            db.prepare('DELETE FROM settings WHERE key = ?').run('newapi_admin_token');
        } else if (adminToken) {
            setSettingValue('newapi_admin_token', adminToken);
        }

        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_update_newapi_settings',
            targetType: 'settings',
            targetId: 'newapi',
            ip: getRequestIp(req),
            details: { base_url: baseUrl, admin_user_id: adminUserId, token_updated: Boolean(adminToken), token_cleared: clearAdminToken }
        });

        const dbToken = getSettingValue('newapi_admin_token');
        const config = getNewApiConfig();
        res.json({
            success: true,
            configured: isNewApiConfigured(),
            base_url: config.baseUrl || '',
            admin_user_id: config.adminUserId || '',
            admin_token_configured: Boolean(config.adminToken),
            admin_token_masked: maskSecret(config.adminToken),
            admin_token_source: dbToken ? 'admin' : (NEWAPI_ADMIN_TOKEN ? 'environment' : 'none'),
            heat_per_cookie: NEWAPI_HEAT_PER_COOKIE,
            quota_per_cookie: NEWAPI_QUOTA_PER_COOKIE
        });
    } catch (err) {
        console.error('New API settings save error:', err);
        res.status(500).json({ error: '保存 STA1N API 设置失败' });
    }
});

app.get('/api/admin/newapi-redemptions', authenticateAdmin, (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
        const offset = (page - 1) * limit;
        const status = String(req.query.status || '').trim();
        const search = String(req.query.search || '').trim().slice(0, 120);
        markPerf(req, 'admin-redemptions-start', { page, limit, status, hasSearch: Boolean(search) });

        const whereParts = [];
        const params = [];
        if (status && ['pending', 'success', 'failed'].includes(status)) {
            whereParts.push('nr.status = ?');
            params.push(status);
        }
        if (search) {
            const keyword = `%${search.toLowerCase()}%`;
            whereParts.push(`(
                LOWER(COALESCE(nr.id, '')) LIKE ?
                OR LOWER(COALESCE(CAST(nr.user_id AS TEXT), '')) LIKE ?
                OR LOWER(COALESCE(nr.newapi_user_id, '')) LIKE ?
                OR LOWER(COALESCE(u.username, '')) LIKE ?
                OR LOWER(COALESCE(u.email, '')) LIKE ?
            )`);
            params.push(keyword, keyword, keyword, keyword, keyword);
        }
        const where = whereParts.length ? ` WHERE ${whereParts.join(' AND ')}` : '';
        const baseFrom = `FROM newapi_redemptions nr LEFT JOIN users u ON nr.user_id = u.id${where}`;
        markPerf(req, 'admin-redemptions-query-built', { whereParts: whereParts.length, params: params.length });

        const total = db.prepare(`SELECT COUNT(*) as count ${baseFrom}`).get(...params).count;
        markPerf(req, 'admin-redemptions-count', { total });
        const summary = db.prepare(
            `SELECT
                COALESCE(SUM(nr.cookies), 0) as cookies_total,
                COALESCE(SUM(CASE WHEN nr.status = 'success' THEN nr.cookies ELSE 0 END), 0) as cookies_success,
                SUM(CASE WHEN nr.status = 'success' THEN 1 ELSE 0 END) as success_count,
                SUM(CASE WHEN nr.status = 'pending' THEN 1 ELSE 0 END) as pending_count,
                SUM(CASE WHEN nr.status = 'failed' THEN 1 ELSE 0 END) as failed_count
             ${baseFrom}`
        ).get(...params);
        markPerf(req, 'admin-redemptions-summary', {
            success: Number(summary.success_count || 0),
            pending: Number(summary.pending_count || 0),
            failed: Number(summary.failed_count || 0)
        });

        const redemptionRows = db.prepare(
            `SELECT
                nr.id, nr.user_id, nr.newapi_user_id, nr.cookies, nr.heat_used,
                nr.status, nr.error, nr.created_at, nr.completed_at,
                u.username, u.email, u.newapi_redeemed_cookies
             ${baseFrom}
             ORDER BY nr.created_at DESC
             LIMIT ? OFFSET ?`
        ).all(...params, limit, offset);
        markPerf(req, 'admin-redemptions-list', { rows: redemptionRows.length });
        const rewardStatsByUser = getUsersNewApiRewardStatsMap(redemptionRows.map((row) => row.user_id));
        markPerf(req, 'admin-redemptions-reward-stats', { users: rewardStatsByUser.size });
        const redemptions = redemptionRows.map((row) => {
            const reward = rewardStatsByUser.get(Number(row.user_id)) || null;
            return {
                ...row,
                cookies: floorToTwoDecimals(row.cookies),
                heat_used: floorToTwoDecimals(row.heat_used),
                total_cookies: reward?.total_cookies ?? null,
                redeemed_cookies: reward?.redeemed_cookies ?? floorToTwoDecimals(row.newapi_redeemed_cookies || 0),
                available_cookies: reward?.available_cookies ?? null
            };
        });
        markPerf(req, 'admin-redemptions-map', { rows: redemptions.length });

        res.json({
            redemptions,
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit),
            summary: {
                cookies_total: floorToTwoDecimals(summary.cookies_total || 0),
                cookies_success: floorToTwoDecimals(summary.cookies_success || 0),
                success_count: Number(summary.success_count || 0),
                pending_count: Number(summary.pending_count || 0),
                failed_count: Number(summary.failed_count || 0)
            }
        });
        markPerf(req, 'admin-redemptions-response-json', { rows: redemptions.length });
    } catch (err) {
        console.error('Admin New API redemptions error:', err);
        res.status(500).json({ error: '获取提现记录失败' });
    }
});

// Only cards suitable for a public, pre-audience landing page can appear here.
const SHOWCASE_ELIGIBLE = `cc.review_status = 'approved' AND ${NON_R18_CARD}`;

app.get('/api/discovery/covers', guardAsync(async function listCovers(req, res, next) {
    const visibilityAtStart = visibilityRevision;
    try {
        const discovery = readDiscoveryFilter(req.query);
        if (!discovery) return res.status(400).json({ error: '屏蔽设置格式无效' });
        const key = 'audience-covers:' + discovery.cacheSuffix;
        const cached = getFreshCardListCache(key);
        if (cached) return sendCardListCache(req, res, cached);
        const revision = cardListCacheRevision;
        const order = 'weekly DESC, heat DESC, created_at DESC, id';
        const rows = await sqliteReadPool.all(`WITH scores AS MATERIALIZED (
            SELECT cc.id, cc.audience, cc.created_at, COALESCE(cc.updated_at,cc.created_at) AS version,
                ${cardPeriodHeatExpr('cc', '-7 days')} AS weekly, ${cardHeatOrderExpr('cc')} AS heat
            FROM visible_card_catalog cc ${DISCOVERY_JOIN}
            WHERE ${[SHOWCASE_ELIGIBLE, ...discovery.conditions].join(' AND ')}
        ), ranks AS (
            SELECT id, audience, version, ROW_NUMBER() OVER (ORDER BY ${order}) AS overall,
                ROW_NUMBER() OVER (PARTITION BY audience ORDER BY ${order}) AS within_audience FROM scores
        ) SELECT * FROM ranks WHERE overall <= 3 OR within_audience <= 3 ORDER BY overall`, discovery.params);
        if (visibilityAtStart !== visibilityRevision) return retryVisibilityRead(req, res, listCovers, next);
        const groups = Object.fromEntries(['all', ...CARD_AUDIENCES].map(group => [group, []]));
        for (const row of rows) {
            const cover = { id: row.id, version: row.version };
            if (row.overall <= 3) groups.all.push(cover);
            if (row.within_audience <= 3 && CARD_AUDIENCES.includes(row.audience)) groups[row.audience].push(cover);
        }
        return sendCardListCache(req, res, setCardListCache(revision === cardListCacheRevision ? key : null, groups, rows.length));
    } catch (err) { next(err); }
}));

app.put('/api/admin/showcase', authenticateAdmin, (req, res) => {
    const { pins, title, url, start, end } = req.body;
    if (!Array.isArray(pins) || pins.length > 3 || pins.some(id => typeof id !== 'string' || id.length > 100) ||
        new Set(pins).size !== pins.length) return res.status(400).json({ error: '最多可选三张不同的推荐卡' });
    const eligible = db.prepare(`SELECT 1 FROM visible_card_catalog cc WHERE cc.id = ? AND ${SHOWCASE_ELIGIBLE}`);
    if (pins.some(id => !eligible.get(id))) return res.status(400).json({ error: '请选择已过审且可在分区入口公开展示的卡片' });
    if (![title, url, start, end].every(value => typeof value === 'string') || title.length > 80 || url.length > 1024) {
        return res.status(400).json({ error: '请检查活动标题和链接' });
    }
    if (title || url || start || end) {
        let link;
        try { link = new URL(url); } catch {}
        if (!title.trim() || !link || !['https:', 'http:'].includes(link.protocol)) {
            return res.status(400).json({ error: '活动需要标题和完整的网页链接' });
        }
        const validDate = date => {
            const parsed = new Date(date + 'T00:00:00Z');
            return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date;
        };
        if ((start && !validDate(start)) || (end && !validDate(end)) || (start && end && start > end)) {
            return res.status(400).json({ error: '请检查活动起止日期' });
        }
    }
    const config = { pins, title: title.trim(), url, start, end };
    db.prepare('INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?, ?, ?)').run('plaza_showcase', JSON.stringify(config), new Date().toISOString());
    clearCardListCache('showcase-settings');
    res.json({ success: true });
});

app.get('/api/showcase', optionalUserAuth, guardAsync(async function showcase(req, res, next) {
    const visibilityAtStart = visibilityRevision;
    try {
        const config = JSON.parse(getSettingValue('plaza_showcase') || '{}');
        const pins = config.pins || [];
        const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
        const active = config.title && (!config.start || today >= config.start) && (!config.end || today <= config.end);
        const activity = active ? { title: config.title, url: config.url, ends_at: config.end } : null;
        if (req.query.activity_only === '1') return res.json({ activity });
        const discovery = readDiscoveryFilter(req.query);
        if (!discovery) return res.status(400).json({ error: '屏蔽设置格式无效' });
        const viewer = isGuestViewer(req) ? 'guest' : 'member';
        const excludeR18 = viewer === 'guest' || req.query.exclude_r18 === '1';
        const eligibility = excludeR18 ? SHOWCASE_ELIGIBLE : "cc.review_status = 'approved'";
        const filteredWhere = [eligibility, ...discovery.conditions].join(' AND ');
        const key = `showcase:${viewer}:${excludeR18}:${today}:${cardListCacheRevision}:${discovery.cacheSuffix}`;
        res.vary('Authorization').vary('Cookie');
        const cached = getFreshCardListCache(key);
        if (cached) return sendCardListCache(req, res, cached);
        // Manual picks reserve places in the selection. Every selected card then
        // plays in weekly heat order, including the manual picks.
        const manual = pins.length ? `cc.id IN (${pins.map(() => '?').join(', ')})` : '0';
        const heatOrder = 'weekly_heat DESC, total_heat DESC, downloads_count DESC, created_at DESC, id DESC';
        const rows = await sqliteReadPool.all(`
            WITH candidates AS (
                SELECT cc.id, cc.name, cc.updated_at, cc.created_at, cc.downloads_count, cc.uploader_user_id,
                       ${manual} AS manual, ${cardPeriodHeatExpr('cc', getRankingPeriodModifier('weekly'))} AS weekly_heat,
                       ${cardHeatOrderExpr('cc')} AS total_heat
                FROM visible_card_catalog cc ${DISCOVERY_JOIN} WHERE ${filteredWhere}
            ), selection AS (
                SELECT * FROM candidates WHERE weekly_heat > 0 OR manual
                ORDER BY manual DESC, ${heatOrder} LIMIT 24
            )
            SELECT cc.id, cc.name, cc.updated_at, ${excludeR18 ? '0' : R18_CARD} AS is_r18,
                (SELECT username FROM users WHERE users.id = cc.uploader_user_id) AS uploader_username
            FROM selection cc ORDER BY ${heatOrder}`, [...pins, ...discovery.params]);
        if (visibilityAtStart !== visibilityRevision) return retryVisibilityRead(req, res, showcase, next);
        const cards = rows.map(row => ({ ...row, is_r18: Boolean(row.is_r18), source: pins.includes(row.id) ? 'manual' : 'weekly' }));
        return sendCardListCache(req, res, setCardListCache(key, { cards, activity }, cards.length));
    } catch (err) { next(err); }
}));

// 投稿须知独立存储。允许审核员维护正文，但公告及其他站点设置仍只由管理员修改。
const UPLOAD_RULES_KEY = 'author_upload_rules';
function readUploadRules() {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(UPLOAD_RULES_KEY);
    // content 为 null 时，投稿组件使用随版本发布的原始须知。
    return row ? JSON.parse(row.value) : { revision: 0, content: null };
}

app.get('/api/author-upload-rules', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(readUploadRules());
});

app.put('/api/moderation/author-upload-rules', requireModeration, (req, res) => {
    const { revision, content } = req.body || {};
    if (!Number.isSafeInteger(revision) || revision < 0) {
        return res.status(400).json({ error: '请先读取最新的投稿须知' });
    }
    const next = { revision: revision + 1, content: null };
    if (content !== null) {
        const fields = {};
        for (const [key, label, max] of [['intro', '投稿提醒', 1000], ['title', '审核标准标题', 80], ['rules', '审核条目', 12000]]) {
            const value = content?.[key];
            if (typeof value !== 'string' || !value.trim() || value.length > max) {
                return res.status(400).json({ error: label + '不能为空，最多 ' + max + ' 个字' });
            }
            fields[key] = value.trim();
        }
        next.content = fields;
    }
    const saved = db.transaction(() => {
        if (readUploadRules().revision !== revision) return false;
        setSettingValue(UPLOAD_RULES_KEY, JSON.stringify(next));
        return true;
    }).immediate();
    if (!saved) {
        return res.status(409).json({ error: '须知已被更新。请先复制你的改动，再取消编辑，查看最新内容。' });
    }
    logOperation({
        ...getModerationActor(req), action: 'update_author_upload_rules',
        targetType: 'settings', targetId: UPLOAD_RULES_KEY, ip: getRequestIp(req),
        details: { revision: next.revision, restored: !next.content }
    });
    res.json(next);
});

const PUBLIC_SETTINGS_KEYS = new Set([
    'site_name',
    'site_description',
    'allow_anonymous_upload',
    'allow_anonymous_comment',
    'popular_tags',
    'tag_library',
    'hidden_popular_tags',
    'hidden_tag_library',
    'announcement_title',
    'announcement_content',
    'announcement_enabled',
    'announcement_version',
    'turnstile_site_key',
    // 工作台据此决定要不要显示「用当前密码换新密码」。
    'old_password_renewal'
]);

app.get('/api/settings', (req, res) => {
    try {
        markPerf(req, 'settings-start');
        const settings = db.prepare('SELECT key, value FROM settings').all();
        markPerf(req, 'settings-db-read', { rows: settings.length });
        const result = {};
        settings.forEach((setting) => {
            if (PUBLIC_SETTINGS_KEYS.has(setting.key)) {
                result[setting.key] = setting.value;
            }
        });
        const turnstile = getTurnstileConfig();
        result.turnstile_site_key = turnstile.siteKey && turnstile.secretKey ? turnstile.siteKey : '';
        result.tips_enabled = isNewApiConfigured();
        result.release_notice = getReleaseNotice(result);
        markPerf(req, 'settings-filter', { publicKeys: Object.keys(result).length });
        res.json(result);
        markPerf(req, 'settings-response-json');
    } catch (err) {
        console.error('Public settings error:', err);
        res.status(500).json({ error: '获取站点设置失败' });
    }
});

const ALLOWED_SETTINGS_KEYS = new Set([
    'site_name', 'site_description', 'allow_anonymous_upload',
    'allow_anonymous_comment', 'max_upload_size_mb',
    'popular_tags', 'tag_library',
    'hidden_popular_tags', 'hidden_tag_library',
    'announcement_title', 'announcement_content', 'announcement_enabled', 'announcement_version',
    'referer_image_hosts', 'old_password_renewal'
]);

const TAG_SETTING_KEYS = new Set([
    'popular_tags',
    'tag_library',
    'hidden_popular_tags',
    'hidden_tag_library'
]);

const MAX_TAG_SETTING_LENGTH = 5000;
const MAX_TAG_COUNT = 300;
const MAX_TAG_LENGTH = 40;
const MAX_ANNOUNCEMENT_TITLE_LENGTH = 80;
const MAX_ANNOUNCEMENT_CONTENT_LENGTH = 5000;

function parseTagSettingValue(value) {
    return String(value || '')
        .split(/[\n,，]/)
        .map(item => item.trim())
        .filter(Boolean)
        .filter((item, index, array) => array.indexOf(item) === index);
}

function validateTagSettingValue(key, value) {
    const raw = String(value || '');
    if (raw.length > MAX_TAG_SETTING_LENGTH) {
        return `${key} 内容过长`;
    }
    const tags = parseTagSettingValue(raw);
    if (tags.length > MAX_TAG_COUNT) {
        return `${key} 标签数量过多`;
    }
    if (tags.some(tag => tag.length > MAX_TAG_LENGTH)) {
        return `${key} 中存在过长标签`;
    }
    return '';
}

app.put('/api/admin/settings', authenticateAdmin, (req, res) => {
    try {
        const updates = req.body;
        for (const [key, value] of Object.entries(updates)) {
            if (!ALLOWED_SETTINGS_KEYS.has(key)) continue;
            if (!TAG_SETTING_KEYS.has(key)) continue;
            const error = validateTagSettingValue(key, value);
            if (error) {
                return res.status(400).json({ error });
            }
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'announcement_title')
            && String(updates.announcement_title || '').length > MAX_ANNOUNCEMENT_TITLE_LENGTH) {
            return res.status(400).json({ error: `公告标题最多 ${MAX_ANNOUNCEMENT_TITLE_LENGTH} 个字` });
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'announcement_content')
            && String(updates.announcement_content || '').length > MAX_ANNOUNCEMENT_CONTENT_LENGTH) {
            return res.status(400).json({ error: `公告内容最多 ${MAX_ANNOUNCEMENT_CONTENT_LENGTH} 个字` });
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'announcement_enabled')) {
            updates.announcement_enabled = updates.announcement_enabled === true || String(updates.announcement_enabled) === 'true' ? 'true' : 'false';
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'old_password_renewal')) {
            updates.old_password_renewal = updates.old_password_renewal === true || String(updates.old_password_renewal) === 'true' ? 'true' : 'false';
        }
        if (Object.prototype.hasOwnProperty.call(updates, 'referer_image_hosts')) {
            const hosts = parseImageRelayHosts(updates.referer_image_hosts);
            const invalid = hosts.filter(host => !isImageRelayHost(host));
            if (invalid.length) return res.status(400).json({ error: `图床域名格式不对：${invalid.slice(0, 3).join('、')}（只填域名，例如 img.example.com）` });
            if (hosts.length > IMAGE_RELAY_MAX_HOSTS) return res.status(400).json({ error: `图床最多填 ${IMAGE_RELAY_MAX_HOSTS} 个` });
            updates.referer_image_hosts = hosts.join('\n');
        }
        const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
        const now = new Date().toISOString();
        for (const [key, value] of Object.entries(updates)) {
            if (!ALLOWED_SETTINGS_KEYS.has(key)) continue;
            stmt.run(key, String(value), now);
        }
        if (Object.keys(updates).some(key => TAG_SETTING_KEYS.has(key))) clearCardListCache('tag-settings');
        const hasAnnouncementUpdate = Object.prototype.hasOwnProperty.call(updates, 'announcement_title')
            || Object.prototype.hasOwnProperty.call(updates, 'announcement_content')
            || Object.prototype.hasOwnProperty.call(updates, 'announcement_enabled')
            || Object.prototype.hasOwnProperty.call(updates, 'announcement_version');
        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: hasAnnouncementUpdate ? 'admin_update_announcement' : 'admin_update_tag_settings',
            targetType: 'settings',
            targetId: hasAnnouncementUpdate ? 'announcement' : 'tag-management',
            ip: getRequestIp(req),
            details: {
                popular_tags_count: parseTagSettingValue(updates.popular_tags).length,
                tag_library_count: parseTagSettingValue(updates.tag_library).length,
                hidden_popular_tags_count: parseTagSettingValue(updates.hidden_popular_tags).length,
                hidden_tag_library_count: parseTagSettingValue(updates.hidden_tag_library).length,
                announcement_enabled: updates.announcement_enabled,
                announcement_version: updates.announcement_version || ''
            }
        });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '更新设置失败' });
    }
});

app.get('/api/admin/diagnostics', authenticateAdmin, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
        at: new Date().toISOString(),
        runtime: diagnostics.snapshot(),
        pendingSqliteReads: sqliteReadPool.tasks.size,
        pendingThumbnails: thumbnailBuildPromises.size,
        previews: previewDiagnostics()
    });
});

// 操作日志分类：每个动作只归一类，各类条数加起来就是总数。名单里没有的新动作按名字里的词归类，归不了的算「其他」。
const LOG_CATEGORIES = [
    ['card', '角色卡'], ['template', 'UI 模板'], ['review', '审核与下架'], ['comment', '评论'],
    ['money', '提现与打赏'], ['account', '账号'], ['system', '系统与安全'], ['other', '其他']
];
const LOG_ACTION_CATEGORY = {
    card: ['upload', 'upload_pending', 'upload_unreviewed', 'upload_ai_review_pending', 'download', 'edit', 'delete',
        'card_hide', 'card_unhide', 'revision_submitted', 'revision_withdrawn', 'card_preview_skipped'],
    template: ['upload_ui_template', 'upload_ui_template_pending', 'edit_ui_template', 'delete_ui_template', 'download_ui_template'],
    review: ['admin_approve_card', 'admin_reject_card', 'moderator_approve_card', 'moderator_reject_card',
        'approve_card_revision', 'reject_card_revision', 'card_hold', 'card_restore', 'admin_delete_card', 'moderator_delete_card',
        'admin_approve_ui_template', 'admin_reject_ui_template', 'moderator_approve_ui_template', 'moderator_reject_ui_template',
        'admin_delete_ui_template', 'moderator_delete_ui_template', 'ai_review_allow', 'ai_review_reject', 'pause_archive_requests', 'lift_submission_pause',
        'feature', 'unfeature', 'feature_ui_template', 'unfeature_ui_template', 'admin_set_card_audience',
        'admin_adjust_heat', 'admin_adjust_ui_template_heat'],
    comment: ['create_card_list', 'update_card_list', 'delete_own_card_list', 'moderator_remove_card_list', 'admin_remove_card_list',
        'delete_own_list_comment', 'moderator_delete_list_comment', 'admin_delete_list_comment', 'admin_delete_comment', 'delete_own_comment', 'admin_delete_ui_template_comment', 'delete_own_ui_template_comment'],
    money: ['newapi_redeem', 'tip_author', 'bind_newapi_user', 'unbind_newapi_user', 'admin_update_user_credits', 'add_quota'],
    account: ['register', 'login', 'change_username', 'update_author_bio', 'update_author_covers', 'update_user_preferences', 'bind_email', 'reset_password_by_email', 'renew_password_by_old_password'],
    system: ['admin_login', 'revoke_all_sessions', 'admin_ban_ip', 'admin_unban_ip', 'admin_ban_user', 'admin_unban_user',
        'admin_grant_moderator', 'admin_revoke_moderator', 'update_author_upload_rules', 'admin_export_database', 'admin_import_database']
};
const logActionCategories = new Map(Object.entries(LOG_ACTION_CATEGORY)
    .flatMap(([category, actions]) => actions.map(action => [action, category])));
function logCategoryOf(action) {
    const known = logActionCategories.get(action);
    if (known) return known;
    if (/comment/.test(action)) return 'comment';
    if (/ui_template/.test(action)) return 'template';
    if (/^(admin|moderator)_(approve|reject|delete)|hold|restore/.test(action)) return 'review';
    if (/newapi|redeem|tip|credit|quota/.test(action)) return 'money';
    if (/^admin_update_|_settings$|ban|moderator|session/.test(action)) return 'system';
    if (/card|upload|download|edit/.test(action)) return 'card';
    return 'other';
}
// 各动作的条数只数 action 索引，一分钟内复用。
let logActionSummaryCache = null;
function logActionSummary() {
    if (logActionSummaryCache && Date.now() - logActionSummaryCache.at < 60000) return logActionSummaryCache.actions;
    const actions = db.prepare('SELECT action, COUNT(*) AS count FROM operation_logs GROUP BY action ORDER BY count DESC, action').all()
        .map(row => ({ ...row, category: logCategoryOf(row.action) }));
    logActionSummaryCache = { at: Date.now(), actions };
    return actions;
}
app.get('/api/admin/logs/summary', authenticateAdmin, (req, res) => {
    try {
        const actions = logActionSummary();
        const counts = Object.fromEntries(LOG_CATEGORIES.map(([key]) => [key, 0]));
        for (const row of actions) counts[row.category] += row.count;
        res.set('Cache-Control', 'private, no-store').json({
            categories: LOG_CATEGORIES.map(([key, label]) => ({ key, label, count: counts[key] })),
            actions
        });
    } catch (err) {
        res.status(500).json({ error: '获取日志分类失败' });
    }
});

app.get('/api/admin/logs', authenticateAdmin, (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 50;
        const offset = (page - 1) * limit;
        const action = String(req.query.action || '').trim();
        const search = String(req.query.search || '').trim().slice(0, 120);
        const category = String(req.query.category || '').trim();
        if (category && !LOG_CATEGORIES.some(([key]) => key === category)) {
            return res.status(400).json({ error: '日志分类无效' });
        }

        const whereParts = [];
        const params = [];
        if (action) {
            whereParts.push('action = ?');
            params.push(action);
        }
        if (category) {
            // 名单里的动作一定算进来；名单外的新动作按最近一次统计归类。
            const actions = [...new Set([...(LOG_ACTION_CATEGORY[category] || []),
                ...logActionSummary().filter(row => row.category === category).map(row => row.action)])];
            if (!actions.length) return res.json({ logs: [], total: 0, page, limit, totalPages: 0 });
            whereParts.push(`action IN (${actions.map(() => '?').join(', ')})`);
            params.push(...actions);
        }
        // 只看某个人：管理员和用户的编号会重，所以连身份一起比。
        const actorId = parseInt(req.query.user_id, 10);
        if (Number.isInteger(actorId) && actorId > 0) {
            whereParts.push('user_id = ?');
            params.push(actorId);
            const actorType = String(req.query.user_type || '').trim();
            if (actorType) {
                whereParts.push('user_type = ?');
                params.push(actorType);
            }
        }
        const ip = String(req.query.ip || '').trim().slice(0, 64);
        if (ip) {
            whereParts.push('ip_address = ?');
            params.push(ip);
        }
        if (search) {
            const keyword = `%${search.toLowerCase()}%`;
            whereParts.push(`(
                LOWER(COALESCE(username, '')) LIKE ?
                OR LOWER(COALESCE(action, '')) LIKE ?
                OR LOWER(COALESCE(user_type, '')) LIKE ?
                OR LOWER(COALESCE(target_type, '')) LIKE ?
                OR LOWER(COALESCE(target_id, '')) LIKE ?
                OR LOWER(COALESCE(ip_address, '')) LIKE ?
                OR LOWER(COALESCE(details, '')) LIKE ?
                OR EXISTS (
                    SELECT 1 FROM character_cards cc
                    WHERE operation_logs.target_type = 'card'
                      AND cc.id = operation_logs.target_id
                      AND LOWER(cc.name) LIKE ?
                )
                OR EXISTS (
                    SELECT 1 FROM ui_templates ut
                    WHERE operation_logs.target_type = 'ui_template'
                      AND ut.id = operation_logs.target_id
                      AND LOWER(ut.title) LIKE ?
                )
            )`);
            params.push(keyword, keyword, keyword, keyword, keyword, keyword, keyword, keyword, keyword);
        }
        const where = whereParts.length ? ` WHERE ${whereParts.join(' AND ')}` : '';

        const total = db.prepare(`SELECT COUNT(*) as count FROM operation_logs${where}`).get(...params).count;
        const logs = db.prepare(
            `SELECT * FROM operation_logs${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
        ).all(...params, limit, offset).map((log) => {
            let details = {};
            try { details = log.details ? JSON.parse(log.details) : {}; } catch {}
            let targetLabel = '';
            if (log.target_type === 'card' && log.target_id) {
                targetLabel = db.prepare('SELECT name FROM character_cards WHERE id = ?').get(log.target_id)?.name || details.name || '';
            } else if (log.target_type === 'ui_template' && log.target_id) {
                targetLabel = db.prepare('SELECT title FROM ui_templates WHERE id = ?').get(log.target_id)?.title || details.title || '';
            } else if (log.target_type === 'user') {
                // 目标是被操作的那个用户（例如被打赏的作者），不是操作人。
                targetLabel = (log.target_id && db.prepare('SELECT username FROM users WHERE id = ?').get(log.target_id)?.username)
                    || details.username || details.author
                    || (log.target_id === String(log.user_id) ? log.username : '') || '';
            } else if (log.target_type === 'card_list') {
                targetLabel = details.title || '';
            } else if (log.target_type === 'comment' || log.target_type === 'card_list_comment') {
                targetLabel = details.content || '';
            }
            const reviewerType = details.reviewer_type || '';
            const reviewerName = details.reviewer_username || '';
            const reviewerId = details.reviewer_id || '';
            const actorLabel = reviewerName
                ? `${reviewerType === 'moderator' ? '审核员' : '管理员'}：${reviewerName}${reviewerId ? ` (#${reviewerId})` : ''}`
                : (log.username || '');
            return {
                ...log,
                details_json: details,
                actor_label: actorLabel,
                target_label: targetLabel || ''
            };
        });

        res.json({ logs, total, page, limit, totalPages: Math.ceil(total / limit) });
    } catch (err) {
        res.status(500).json({ error: '获取日志失败' });
    }
});

// ============== Admin IP Ban Management ==============
app.get('/api/admin/ip-bans', authenticateAdmin, (req, res) => {
    try {
        const bans = db.prepare(
            `SELECT * FROM ip_bans
             ORDER BY is_active DESC, created_at DESC`
        ).all();
        res.json({ bans, current_ip: getRequestIp(req) });
    } catch (err) {
        console.error('IP ban list error:', err);
        res.status(500).json({ error: '获取 IP 封禁列表失败' });
    }
});

app.post('/api/admin/ip-bans', authenticateAdmin, (req, res) => {
    try {
        const ipPattern = String(req.body.ip_pattern || '').trim();
        const reason = String(req.body.reason || '').trim().slice(0, 500);
        const expiresAtRaw = String(req.body.expires_at || '').trim();
        if (!ipPattern) return res.status(400).json({ error: '请输入要封禁的 IP 或 IPv4 CIDR' });
        if (ipPattern.includes('/')) {
            const [base, bitsRaw] = ipPattern.split('/');
            const bits = Number(bitsRaw);
            if (net.isIP(normalizeIp(base)) !== 4 || !Number.isInteger(bits) || bits < 0 || bits > 32) {
                return res.status(400).json({ error: 'CIDR 仅支持 IPv4，例如 203.0.113.0/24' });
            }
        } else if (!normalizeIp(ipPattern)) {
            return res.status(400).json({ error: 'IP 格式无效' });
        }
        if (ipMatchesPattern(getRequestIp(req), ipPattern)) {
            return res.status(400).json({ error: '不能封禁当前管理员正在使用的 IP' });
        }

        let expiresAt = null;
        if (expiresAtRaw) {
            const parsed = new Date(expiresAtRaw);
            if (Number.isNaN(parsed.getTime())) return res.status(400).json({ error: '过期时间格式无效' });
            expiresAt = parsed.toISOString();
        }

        db.prepare(
            `INSERT INTO ip_bans (ip_pattern, reason, created_by_admin_id, expires_at, is_active)
             VALUES (?, ?, ?, ?, 1)
             ON CONFLICT(ip_pattern) DO UPDATE SET
                reason = excluded.reason,
                created_by_admin_id = excluded.created_by_admin_id,
                expires_at = excluded.expires_at,
                is_active = 1,
                created_at = CURRENT_TIMESTAMP`
        ).run(ipPattern, reason || null, req.admin.id, expiresAt);

        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_ban_ip',
            targetType: 'ip',
            targetId: ipPattern,
            ip: getRequestIp(req),
            details: { reason, expires_at: expiresAt }
        });

        res.json({ success: true });
    } catch (err) {
        console.error('Create IP ban error:', err);
        res.status(500).json({ error: '封禁 IP 失败' });
    }
});

app.delete('/api/admin/ip-bans/:id', authenticateAdmin, (req, res) => {
    try {
        const ban = db.prepare('SELECT * FROM ip_bans WHERE id = ?').get(req.params.id);
        if (!ban) return res.status(404).json({ error: '封禁记录不存在' });
        db.prepare('UPDATE ip_bans SET is_active = 0 WHERE id = ?').run(req.params.id);
        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_unban_ip',
            targetType: 'ip',
            targetId: ban.ip_pattern,
            ip: getRequestIp(req)
        });
        res.json({ success: true });
    } catch (err) {
        console.error('Remove IP ban error:', err);
        res.status(500).json({ error: '解除封禁失败' });
    }
});

// ============== Admin User Management ==============
app.get('/api/admin/users', authenticateAdmin, (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const offset = (page - 1) * limit;
        const search = req.query.search || '';
        markPerf(req, 'admin-users-start', { page, limit, hasSearch: Boolean(search) });

        const conditions = [];
        const params = [];
        if (search) {
            conditions.push('(username LIKE ? OR email LIKE ? OR newapi_user_id LIKE ?)');
            params.push(`%${search}%`, `%${search}%`, `%${search}%`);
        }
        if (req.query.banned === '1') conditions.push('is_banned = 1');
        const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
        markPerf(req, 'admin-users-query-built', { hasWhere: Boolean(where), params: params.length });
        const total = db.prepare(`SELECT COUNT(*) as count FROM users${where}`).get(...params).count;
        markPerf(req, 'admin-users-count', { total });
        const users = db.prepare(
            `SELECT id, username, email, email_verified, newapi_user_id, newapi_redeemed_cookies, download_credits, is_moderator, is_banned, ban_reason, banned_at, created_at, last_login FROM users${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`
        ).all(...params, limit, offset);
        markPerf(req, 'admin-users-list', { rows: users.length });

        res.json({ users, total, page, limit, totalPages: Math.ceil(total / limit) });
        markPerf(req, 'admin-users-response-json', { rows: users.length });
    } catch (err) {
        console.error('Admin users error:', err);
        res.status(500).json({ error: '获取用户列表失败' });
    }
});

app.put('/api/admin/users/:id/credits', authenticateAdmin, (req, res) => {
    try {
        const userId = Number(req.params.id);
        const credits = Number(req.body.download_credits);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({ error: '无效的用户 ID' });
        }
        if (!Number.isInteger(credits) || credits < 0) {
            return res.status(400).json({ error: '下载次数必须是大于等于 0 的整数' });
        }

        const result = db.prepare('UPDATE users SET download_credits = ? WHERE id = ?').run(credits, userId);
        if (result.changes === 0) {
            return res.status(404).json({ error: '用户不存在' });
        }

        const user = db.prepare('SELECT id, username, email, email_verified, newapi_user_id, newapi_redeemed_cookies, download_credits, is_moderator, is_banned, ban_reason, banned_at, created_at, last_login FROM users WHERE id = ?').get(userId);
        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: 'admin_update_user_credits',
            targetType: 'user',
            targetId: String(userId),
            ip: getRequestIp(req),
            details: { download_credits: credits, username: user?.username }
        });

        res.json({ success: true, user });
    } catch (err) {
        console.error('Admin update credits error:', err);
        res.status(500).json({ error: '更新下载次数失败' });
    }
});

app.put('/api/admin/users/:id/moderator', authenticateAdmin, (req, res) => {
    try {
        const userId = Number(req.params.id);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({ error: '无效的用户 ID' });
        }
        const isModerator = req.body.is_moderator === true || req.body.is_moderator === 1 || req.body.is_moderator === 'true';
        const user = db.prepare('SELECT id, username, is_moderator FROM users WHERE id = ?').get(userId);
        if (!user) return res.status(404).json({ error: '用户不存在' });

        const oldModerator = Number(user.is_moderator || 0) === 1;
        db.prepare(
            `UPDATE users
             SET is_moderator = ?,
                 token_version = token_version + ?
             WHERE id = ?`
        ).run(isModerator ? 1 : 0, oldModerator === isModerator ? 0 : 1, userId);
        const updated = db.prepare(
            'SELECT id, username, email, email_verified, newapi_user_id, newapi_redeemed_cookies, download_credits, is_moderator, is_banned, ban_reason, banned_at, created_at, last_login FROM users WHERE id = ?'
        ).get(userId);

        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: isModerator ? 'admin_grant_moderator' : 'admin_revoke_moderator',
            targetType: 'user',
            targetId: String(userId),
            ip: getRequestIp(req),
            details: { username: user.username }
        });

        res.json({ success: true, user: updated });
    } catch (err) {
        console.error('Admin update moderator error:', err);
        res.status(500).json({ error: '更新前台审核员状态失败' });
    }
});

app.put('/api/admin/users/:id/ban', authenticateAdmin, (req, res) => {
    try {
        const userId = Number(req.params.id);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(400).json({ error: '无效的用户 ID' });
        }
        const banned = req.body.banned === true || req.body.banned === 1 || req.body.banned === 'true';
        const reason = String(req.body.reason || '').trim().slice(0, 500);
        const user = db.prepare('SELECT id, username, is_banned FROM users WHERE id = ?').get(userId);
        if (!user) return res.status(404).json({ error: '用户不存在' });

        if (banned) {
            db.prepare(
                `UPDATE users
                 SET is_banned = 1, ban_reason = ?, banned_at = ?, banned_by_admin_id = ?, ban_mark = COALESCE(ban_mark, ?), token_version = token_version + 1
                 WHERE id = ?`
            ).run(reason || null, new Date().toISOString(), req.admin.id, crypto.randomUUID(), userId);
        } else {
            db.prepare(
                `UPDATE users
                 SET is_banned = 0, ban_reason = NULL, banned_at = NULL, banned_by_admin_id = NULL, token_version = token_version + 1
                 WHERE id = ?`
            ).run(userId);
        }

        const updated = db.prepare(
            'SELECT id, username, email, email_verified, newapi_user_id, newapi_redeemed_cookies, download_credits, is_moderator, is_banned, ban_reason, banned_at, created_at, last_login FROM users WHERE id = ?'
        ).get(userId);
        logOperation({
            userType: 'admin',
            userId: req.admin.id,
            username: req.admin.username,
            action: banned ? 'admin_ban_user' : 'admin_unban_user',
            targetType: 'user',
            targetId: String(userId),
            ip: getRequestIp(req),
            details: { username: user.username, reason: banned ? reason : undefined }
        });
        res.json({ success: true, user: updated });
    } catch (err) {
        console.error('Admin ban user error:', err);
        res.status(500).json({ error: '更新用户封禁状态失败' });
    }
});

// ============== Visit Tracking ==============
app.post('/api/track/visit', (req, res) => {
    try {
        markPerf(req, 'track-visit-start');
        const visitPath = req.body.path || '/';
        const ip = getRequestIp(req);
        const ua = (req.headers['user-agent'] || '').substring(0, 512);
        db.prepare('INSERT INTO page_views (path, ip_address, user_agent, created_at) VALUES (?, ?, ?, ?)').run(visitPath, ip, ua, new Date().toISOString());
        markPerf(req, 'track-visit-db-insert', { path: visitPath });
        res.json({ success: true });
        markPerf(req, 'track-visit-response-json');
    } catch (err) {
        res.status(500).json({ error: '记录失败' });
    }
});

// Card view count tracking (skip for card owner to prevent self-inflating heat)
app.post('/api/cards/:id/view', optionalUserAuth, requireVisibleCard, (req, res) => {
    try {
        const { id } = req.params;
        markPerf(req, 'card-view-start', { id });
        const card = res.locals.cardAccess;
        // Skip view count increment for admins and card owners.
        const isOwner = req.user && card.uploader_user_id === req.user.id;
        if (req.admin || isModeratorUser(req.user) || isOwner) {
            const current = db.prepare('SELECT views_count FROM character_cards WHERE id = ?').get(id);
            return res.json({ success: true, views_count: current.views_count, counted: false });
        }

        const viewLimit = recordAccountViewHeat(req, 'card', id);
        markPerf(req, 'card-view-limit', viewLimit);
        if (!viewLimit.counted) {
            const current = db.prepare('SELECT views_count FROM character_cards WHERE id = ?').get(id);
            markPerf(req, 'card-view-current-count', { viewsCount: current?.views_count ?? null });
            return res.json({
                success: true,
                views_count: current.views_count,
                counted: false,
                account_limit: {
                    max_per_item: VIEW_HEAT_ACCOUNT_MAX_PER_ITEM,
                    window_hours: VIEW_HEAT_ACCOUNT_WINDOW_HOURS
                }
            });
        }

        db.prepare('UPDATE character_cards SET views_count = views_count + 1 WHERE id = ?').run(id);
        const updated = db.prepare('SELECT views_count FROM character_cards WHERE id = ?').get(id);
        markPerf(req, 'card-view-incremented', { viewsCount: updated?.views_count ?? null });
        maybeSendCardHeatMilestoneEmail(id, req);
        res.json({ success: true, views_count: updated.views_count, counted: true });
        markPerf(req, 'card-view-response-json');
    } catch (err) {
        console.error('Card view count error:', err);
        res.status(500).json({ error: '记录浏览量失败' });
    }
});

app.get('/api/stats/visits', guardAsync(async (req, res) => {
    try {
        markPerf(req, 'visits-start');
        const { count: total } = await sqliteReadPool.get('SELECT COUNT(*) as count FROM page_views');
        markPerf(req, 'visits-db-count', { total });
        res.json({ totalVisits: total });
        markPerf(req, 'visits-response-json');
    } catch (err) {
        res.status(500).json({ error: '获取访问量失败' });
    }
}));

function getForumDbPath() {
    return path.join(SERVER_DATA_DIR, 'forum.db');
}

function getBackupTempDir() {
    const dir = path.join(SERVER_DATA_DIR, 'backup-downloads');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function getBackupStats(database = db) {
    const count = (table) => {
        try {
            return Number(database.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get()?.c || 0);
        } catch {
            return 0;
        }
    };
    return {
        users: count('users'),
        cards: count('character_cards'),
        comments: count('character_comments'),
        ui_templates: count('ui_templates'),
        ui_template_comments: count('ui_template_comments'),
        settings: count('settings'),
        redemptions: count('newapi_redemptions')
    };
}

async function createAdminBackupSnapshot() {
    // Checkpoint WAL so recent writes are included in the downloaded DB file.
    db.pragma('wal_checkpoint(TRUNCATE)');

    const dbPath = getForumDbPath();
    if (!fs.existsSync(dbPath)) {
        throw new Error('数据库文件不存在');
    }

    const quickCheck = db.pragma('quick_check', { simple: true });
    if (quickCheck !== 'ok') {
        throw new Error(`数据库自检未通过 (${quickCheck})`);
    }

    const stats = getBackupStats(db);
    const filename = `rph-forum-backup-${new Date().toISOString().slice(0, 10)}.db`;
    const snapshotPath = path.join(
        getBackupTempDir(),
        `rph-forum-export-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.db`
    );

    await db.backup(snapshotPath);
    const size = fs.statSync(snapshotPath).size;
    return { path: snapshotPath, filename, size, stats };
}

function setAdminBackupDownloadHeaders(res, snapshot) {
    res.setHeader('Content-Type', 'application/x-sqlite3');
    res.setHeader('Content-Disposition', createAttachmentDisposition(snapshot.filename));
    res.setHeader('Content-Length', String(snapshot.size));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Accept-Ranges', 'none');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-RPH-Backup-Source', 'snapshot');
    res.setHeader('X-RPH-Backup-Size', String(snapshot.size));
    res.setHeader('X-RPH-Backup-Users', String(snapshot.stats.users));
    res.setHeader('X-RPH-Backup-Cards', String(snapshot.stats.cards));
    res.setHeader('X-RPH-Backup-Comments', String(snapshot.stats.comments));
    res.setHeader('X-RPH-Backup-Ui-Templates', String(snapshot.stats.ui_templates));
    res.setHeader('X-RPH-Backup-Redemptions', String(snapshot.stats.redemptions));
}

function streamAdminBackupSnapshot(req, res, snapshot, cleanup) {
    let fileStream = null;
    let cleaned = false;
    const cleanupOnce = () => {
        if (cleaned) return;
        cleaned = true;
        cleanup?.();
    };

    setAdminBackupDownloadHeaders(res, snapshot);
    console.info(`[Backup] export ${snapshot.filename} size=${snapshot.size} source=snapshot stats=${JSON.stringify(snapshot.stats)}`);

    fileStream = fs.createReadStream(snapshot.path);
    fileStream.on('error', (streamErr) => {
        console.error('Export stream error:', streamErr);
        if (!res.headersSent) {
            res.status(500).json({ error: '导出失败: ' + streamErr.message });
        } else {
            res.destroy(streamErr);
        }
        cleanupOnce();
    });
    fileStream.on('close', cleanupOnce);

    res.on('close', () => {
        if (!res.writableEnded && fileStream) {
            fileStream.destroy();
        }
    });

    fileStream.pipe(res);
}

// ============== Data Export/Import (SQLite DB File) ==============
// 导出、导入整个数据库前再核对一次管理员密码。只凭登录状态不够：同一个网站里被塞进的脚本也带着这个登录状态。
// 输错算进管理员登录的试错次数。导入的请求内容就是数据库文件，所以密码放在请求头里，先编码再发。
function confirmAdminPassword(req, res, password) {
    const ip = getRequestIp(req);
    const bruteCheck = checkBruteForce(ip, 'admin');
    if (bruteCheck.blocked) {
        res.status(429).json({ error: bruteCheck.reason });
        return false;
    }
    if (!password || !validateAdminPassword(String(password))) {
        recordLoginAttempt(ip, 'admin', false);
        res.status(403).json({ error: '管理员密码不对，导出、导入前要再输一次', code: 'ADMIN_PASSWORD_REQUIRED' });
        return false;
    }
    return true;
}
function adminPasswordHeader(req) {
    try {
        return decodeURIComponent(String(req.get('x-admin-password') || ''));
    } catch {
        return '';
    }
}
function logDatabaseTransfer(req, action, details) {
    logOperation({
        userType: 'admin', userId: req.admin.id, username: req.admin.username, action,
        targetType: 'system', targetId: 'database', ip: getRequestIp(req), details
    });
}

app.post('/api/admin/export-token', authenticateAdmin, guardAsync(async (req, res) => {
    if (!confirmAdminPassword(req, res, req.body?.password)) return;
    try {
        const snapshot = await createAdminBackupSnapshot();
        logDatabaseTransfer(req, 'admin_export_database', { filename: snapshot.filename, size: snapshot.size });
        const token = crypto.randomBytes(32).toString('hex');
        const expiresAt = Date.now() + ADMIN_EXPORT_DOWNLOAD_TTL_MS;
        adminExportDownloads.set(token, {
            ...snapshot,
            token,
            adminId: req.admin.id,
            username: req.admin.username,
            expiresAt
        });
        res.cookie('rph_admin_export_token', token, {
            httpOnly: true,
            sameSite: 'lax',
            secure: IS_PRODUCTION,
            maxAge: ADMIN_EXPORT_DOWNLOAD_TTL_MS,
            path: '/api/admin/export/file'
        });
        res.json({
            success: true,
            filename: snapshot.filename,
            size: snapshot.size,
            stats: snapshot.stats,
            expires_in_seconds: Math.floor(ADMIN_EXPORT_DOWNLOAD_TTL_MS / 1000),
            download_url: '/api/admin/export/file'
        });
    } catch (err) {
        console.error('Export prepare error:', err);
        res.status(500).json({ error: '导出失败: ' + err.message });
    }
}));

app.get('/api/admin/export/file', (req, res) => {
    const token = String(req.cookies?.rph_admin_export_token || '');
    const snapshot = adminExportDownloads.get(token);
    if (!snapshot || snapshot.expiresAt <= Date.now() || !snapshot.path || !fs.existsSync(snapshot.path)) {
        cleanupAdminExportDownload(token);
        res.clearCookie('rph_admin_export_token', { path: '/api/admin/export/file' });
        return res.status(410).json({ error: '下载链接已过期，请重新点击导出' });
    }

    res.clearCookie('rph_admin_export_token', { path: '/api/admin/export/file' });
    streamAdminBackupSnapshot(req, res, snapshot, () => cleanupAdminExportDownload(token));
});

// 直接导出给备份脚本用：请求头 X-Admin-Password 带上编码后的管理员密码。
app.get('/api/admin/export', authenticateAdmin, guardAsync(async (req, res) => {
    if (!confirmAdminPassword(req, res, adminPasswordHeader(req))) return;
    let snapshot = null;
    try {
        snapshot = await createAdminBackupSnapshot();
        logDatabaseTransfer(req, 'admin_export_database', { filename: snapshot.filename, size: snapshot.size, direct: true });
        streamAdminBackupSnapshot(req, res, snapshot, () => {
            if (!snapshot?.path) return;
            fs.unlink(snapshot.path, (err) => {
                if (err && err.code !== 'ENOENT') {
                    console.warn('[Backup] temp cleanup failed:', err.message);
                }
            });
        });
    } catch (err) {
        console.error('Export error:', err);
        if (snapshot?.path) {
            fs.unlink(snapshot.path, () => {});
        }
        if (!res.headersSent) {
            res.status(500).json({ error: '导出失败: ' + err.message });
        } else {
            res.destroy(err);
        }
    }
}));

app.post('/api/admin/import', authenticateAdmin, (req, res) => {
    if (!confirmAdminPassword(req, res, adminPasswordHeader(req))) {
        req.resume();
        return;
    }
    try {
        // Accept raw binary upload of a .db file
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            try {
                const buffer = Buffer.concat(chunks);

                // Validate it looks like a SQLite file (magic header: "SQLite format 3\0")
                if (buffer.length < 16 || buffer.toString('ascii', 0, 15) !== 'SQLite format 3') {
                    return res.status(400).json({ error: '无效的数据库文件，请上传 .db 格式的备份文件' });
                }

                const dbPath = getForumDbPath();
                const backupPath = path.join(SERVER_DATA_DIR, `forum-pre-import-${Date.now()}.db.bak`);

                // Checkpoint WAL before backup
                db.pragma('wal_checkpoint(TRUNCATE)');

                // Backup current database
                fs.copyFileSync(dbPath, backupPath);

                // Close current DB connection, write new file, then re-open
                db.close();
                fs.writeFileSync(dbPath, buffer);

                // Re-initialize the database module's connection
                const Database = require('better-sqlite3');
                const newDb = new Database(dbPath);
                newDb.pragma('journal_mode = WAL');
                newDb.pragma('busy_timeout = 30000');
                newDb.pragma('foreign_keys = ON');

                // Replace the exported db reference
                // We patch the module-level db object so all subsequent queries use the new connection
                const dbModule = require('./database');
                Object.defineProperty(dbModule, 'db', { value: newDb, writable: true, configurable: true });

                // Also update our local reference
                // Since we imported db at the top-level, we need to update it
                // The safest approach is to restart the process after import
                const stats = {
                    users: newDb.prepare('SELECT COUNT(*) as c FROM users').get().c,
                    cards: newDb.prepare('SELECT COUNT(*) as c FROM character_cards').get().c,
                    comments: newDb.prepare('SELECT COUNT(*) as c FROM character_comments').get().c,
                };

                // 记进新库：重启后在后台操作日志里还看得到这次导入。
                try {
                    newDb.prepare(`INSERT INTO operation_logs (user_type, user_id, username, action, target_type, target_id, ip_address, details, created_at)
                        VALUES ('admin', ?, ?, 'admin_import_database', 'system', 'database', ?, ?, ?)`)
                        .run(req.admin.id, req.admin.username, getRequestIp(req),
                            JSON.stringify({ size: buffer.length, backup: path.basename(backupPath), ...stats }), new Date().toISOString());
                } catch (logErr) {
                    console.warn('[Import] could not record the import:', logErr.message);
                }
                newDb.close();

                res.json({
                    success: true,
                    message: '数据库导入成功，服务将自动重启以加载新数据',
                    stats,
                    restart: true
                });

                // Auto-restart the process to pick up the new database
                setTimeout(() => process.exit(0), 500);
            } catch (innerErr) {
                console.error('Import processing error:', innerErr);
                res.status(500).json({ error: '导入失败: ' + innerErr.message });
            }
        });
    } catch (err) {
        console.error('Import error:', err);
        res.status(500).json({ error: '导入失败: ' + err.message });
    }
});

// ============== SPA fallback ==============
// Root and admin HTML are handled by the cached HTML routes above static assets.

function getFileSizeSafe(filePath) {
    try {
        return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
    } catch {
        return 0;
    }
}

async function logDatabaseHealth() {
    const started = performance.now();
    const dbPath = path.join(SERVER_DATA_DIR, 'forum.db');
    const tables = [
        'users',
        'character_cards',
        'character_comments',
        'ui_templates',
        'ui_template_comments',
        'page_views',
        'operation_logs',
        'account_view_limits',
        'card_downloads',
        'ui_template_downloads',
        'newapi_redemptions',
        'ip_bans'
    ];
    const counts = {};
    const tableTimings = {};

    for (const table of tables) {
        const tableStart = performance.now();
        try {
            counts[table] = (await sqliteReadPool.get(`SELECT COUNT(*) AS count FROM ${table}`)).count;
            tableTimings[table] = formatDuration(performance.now() - tableStart);
        } catch (err) {
            counts[table] = `ERR:${err.message}`;
            tableTimings[table] = formatDuration(performance.now() - tableStart);
        }
    }

    let quickCheck = DB_HEALTH_QUICK_CHECK ? 'pending' : 'disabled';
    let quickMs = 0;
    if (DB_HEALTH_QUICK_CHECK) {
        const quickStart = performance.now();
        try {
            const row = await sqliteReadPool.get('PRAGMA quick_check');
            quickCheck = row ? Object.values(row)[0] : 'empty';
        } catch (err) {
            quickCheck = `ERR:${err.message}`;
        }
        quickMs = performance.now() - quickStart;
    }

    console.info(`[DB] health total=${formatDuration(performance.now() - started)} dbSize=${getFileSizeSafe(dbPath)} walSize=${getFileSizeSafe(`${dbPath}-wal`)} shmSize=${getFileSizeSafe(`${dbPath}-shm`)} quickCheck=${quickCheck} quickCheckTime=${formatDuration(quickMs)} counts=${JSON.stringify(counts)} countTimes=${JSON.stringify(tableTimings)}`);
}

// ============== Initialize & Start ==============
diagnostics.phase('initialize-database');
initDatabase();
diagnostics.phase('recommendations');
recommendations.initialize(db);
diagnostics.phase('read-pool');
recommendationIndexVersion = getSettingValue('recommendation_index_version');
sqliteReadPool = new SqliteReadPool(DB_PATH);
console.log(`[DB] SQLite read pool started with ${sqliteReadPool.size} workers (${sqliteReadPool.fastSize} reserved for homepage)`);

// Cleanup old login attempts every hour
setInterval(cleanupLoginAttempts, 60 * 60 * 1000);
setInterval(cleanupEmailCodes, 60 * 60 * 1000);
setInterval(cleanupOldLogs, 24 * 60 * 60 * 1000);

const server = app.listen(PORT, HOST, () => {
    diagnostics.phase('listening');
    console.log(`[Server] RP Forum running at http://${HOST}:${PORT}`);
    console.log(`[Server] Admin panel at http://${HOST}:${PORT}/admin`);
    setTimeout(async () => {
        diagnostics.phase('prepare-assets');
        warmPublicAssetCache();
        diagnostics.phase('database-health');
        await logDatabaseHealth();
        diagnostics.phase('image-cache');
        cleanupOutdatedImageCaches();
        scheduleCardUiSummaryBackfill();
        scheduleCardDetailPreviewBackfill();
        scheduleCardDataAvatarCleanup();
        diagnostics.phase('serving');
    }, 1000);
});

// Graceful shutdown for Docker
function gracefulShutdown(signal) {
    console.log(`[Server] ${signal} received, shutting down...`);
    server.close(() => {
        sqliteReadPool.close().finally(() => {
            db.close();
            console.log('[Server] Database closed, exiting.');
            process.exit(0);
        });
    });
    setTimeout(() => { process.exit(1); }, 5000);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
