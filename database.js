const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'forum.db');
const db = new Database(DB_PATH);

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 30000');
db.pragma('foreign_keys = ON');

const ensureCardDiscoverySchema = db.transaction(() => {
    db.exec(`
        CREATE TABLE IF NOT EXISTS card_discovery (
            card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE,
            genre TEXT,
            adult_chars INTEGER,
            effective_chars INTEGER,
            meat_excluded INTEGER DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_card_discovery_genre ON card_discovery(genre, card_id);
    `);
    if (!db.pragma('table_info(card_discovery)').some(column => column.name === 'meat_excluded')) {
        db.exec('ALTER TABLE card_discovery ADD COLUMN meat_excluded INTEGER DEFAULT 0');
    }
}).immediate;

function initDatabase() {
    db.exec(`
        CREATE TABLE IF NOT EXISTS admin_users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            token_version INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_login DATETIME
        );

        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            email TEXT,
            email_verified INTEGER DEFAULT 0,
            newapi_user_id TEXT,
            newapi_redeemed_cookies REAL DEFAULT 0,
            newapi_penalty_cookies REAL DEFAULT 0,
            comment_email_keywords TEXT NOT NULL DEFAULT '',
            comment_email_keywords_custom INTEGER NOT NULL DEFAULT 0,
            comment_email_notifications INTEGER DEFAULT 1,
            password_hash TEXT NOT NULL,
            download_credits INTEGER DEFAULT 2,
            token_version INTEGER DEFAULT 0,
            is_moderator INTEGER DEFAULT 0,
            is_banned INTEGER DEFAULT 0,
            ban_reason TEXT,
            banned_at DATETIME,
            banned_by_admin_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_login DATETIME,
            FOREIGN KEY (banned_by_admin_id) REFERENCES admin_users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS character_cards (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT,
            avatar_url TEXT,
            data TEXT,
            detail_preview TEXT,
            has_ui_templates INTEGER,
            ui_template_count INTEGER,
            ui_template_variable_count INTEGER,
            creator_notes TEXT,
            downloads_count INTEGER DEFAULT 0,
            views_count INTEGER DEFAULT 0,
            is_featured INTEGER DEFAULT 0,
            comment_count_override INTEGER,
            uploader_user_id INTEGER,
            review_status TEXT DEFAULT 'pending',
            reviewed_by_admin_id INTEGER,
            reviewed_at DATETIME,
            rejection_reason TEXT,
            uploader_ip_address TEXT,
            heat_email_milestone INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            latest_rank_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (uploader_user_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS card_thumbnail_keys (
            card_id TEXT NOT NULL REFERENCES character_cards(id) ON DELETE CASCADE,
            width INTEGER NOT NULL,
            cache_version TEXT NOT NULL,
            cache_key TEXT NOT NULL,
            PRIMARY KEY (card_id, width)
        ) WITHOUT ROWID;
        CREATE TRIGGER IF NOT EXISTS invalidate_card_thumbnail_keys
        AFTER UPDATE OF avatar_url, name ON character_cards BEGIN
            DELETE FROM card_thumbnail_keys WHERE card_id = NEW.id;
        END;

        CREATE TABLE IF NOT EXISTS character_card_tags (
            card_id TEXT NOT NULL,
            tag TEXT NOT NULL,
            tag_key TEXT NOT NULL,
            PRIMARY KEY (card_id, tag_key),
            FOREIGN KEY (card_id) REFERENCES character_cards(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS card_downloads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            card_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(card_id, user_id),
            FOREIGN KEY (card_id) REFERENCES character_cards(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ui_template_downloads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            template_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(template_id, user_id),
            FOREIGN KEY (template_id) REFERENCES ui_templates(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS character_comments (
            id TEXT PRIMARY KEY,
            card_id TEXT NOT NULL,
            user_id INTEGER,
            nickname TEXT DEFAULT '匿名用户',
            content TEXT NOT NULL,
            likes_count INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (card_id) REFERENCES character_cards(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS comment_likes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            comment_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(comment_id, user_id),
            FOREIGN KEY (comment_id) REFERENCES character_comments(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ui_template_comments (
            id TEXT PRIMARY KEY,
            template_id TEXT NOT NULL,
            user_id INTEGER,
            nickname TEXT DEFAULT '匿名用户',
            content TEXT NOT NULL,
            likes_count INTEGER DEFAULT 0,
            reply_to_id TEXT,
            reply_to_name TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (template_id) REFERENCES ui_templates(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS ui_template_comment_likes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            comment_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(comment_id, user_id),
            FOREIGN KEY (comment_id) REFERENCES ui_template_comments(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS card_likes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            card_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(card_id, user_id),
            FOREIGN KEY (card_id) REFERENCES character_cards(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS ui_templates (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            description TEXT,
            file_name TEXT NOT NULL,
            file_ext TEXT,
            mime_type TEXT,
            content TEXT NOT NULL,
            file_size INTEGER DEFAULT 0,
            downloads_count INTEGER DEFAULT 0,
            views_count INTEGER DEFAULT 0,
            comment_count_override INTEGER,
            is_featured INTEGER DEFAULT 0,
            uploader_user_id INTEGER,
            review_status TEXT DEFAULT 'pending',
            reviewed_by_admin_id INTEGER,
            reviewed_at DATETIME,
            rejection_reason TEXT,
            uploader_ip_address TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            latest_rank_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (uploader_user_id) REFERENCES users(id) ON DELETE SET NULL,
            FOREIGN KEY (reviewed_by_admin_id) REFERENCES admin_users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS login_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_address TEXT NOT NULL,
            username TEXT,
            attempt_time DATETIME DEFAULT CURRENT_TIMESTAMP,
            success INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS operation_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_type TEXT NOT NULL DEFAULT 'anonymous',
            user_id INTEGER,
            username TEXT,
            action TEXT NOT NULL,
            target_type TEXT,
            target_id TEXT,
            ip_address TEXT,
            details TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS page_views (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            path TEXT,
            ip_address TEXT,
            user_agent TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS account_view_limits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content_type TEXT NOT NULL,
            content_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            view_count INTEGER DEFAULT 0,
            window_started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            last_view_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(content_type, content_id, user_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS content_view_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content_type TEXT NOT NULL,
            content_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS ip_bans (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_pattern TEXT UNIQUE NOT NULL,
            reason TEXT,
            created_by_admin_id INTEGER,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            expires_at DATETIME,
            is_active INTEGER DEFAULT 1,
            FOREIGN KEY (created_by_admin_id) REFERENCES admin_users(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS email_verification_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            email TEXT NOT NULL,
            purpose TEXT NOT NULL,
            user_id INTEGER,
            code_hash TEXT NOT NULL,
            attempts INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            expires_at DATETIME NOT NULL,
            used_at DATETIME,
            ip_address TEXT,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS newapi_redemptions (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            newapi_user_id TEXT NOT NULL,
            cookies REAL NOT NULL,
            quota INTEGER NOT NULL,
            heat_used REAL NOT NULL,
            quota_before INTEGER,
            quota_after INTEGER,
            status TEXT DEFAULT 'pending',
            error TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            completed_at DATETIME,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_cards_created_at ON character_cards(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_cards_review_created ON character_cards(review_status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_cards_review_updated ON character_cards(review_status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_cards_review_featured ON character_cards(review_status, is_featured, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_cards_uploader_review ON character_cards(uploader_user_id, review_status);
        CREATE INDEX IF NOT EXISTS idx_card_tags_lookup ON character_card_tags(tag_key, card_id);
        CREATE INDEX IF NOT EXISTS idx_comments_card_id ON character_comments(card_id);
        CREATE INDEX IF NOT EXISTS idx_comments_card_user ON character_comments(card_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_comments_card_time ON character_comments(card_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_comments_user_time ON character_comments(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_comment_likes_comment ON comment_likes(comment_id);
        CREATE INDEX IF NOT EXISTS idx_comment_likes_user ON comment_likes(user_id);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comments_template_id ON ui_template_comments(template_id);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comments_template_user ON ui_template_comments(template_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comments_time ON ui_template_comments(template_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comments_user_time ON ui_template_comments(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comments_reply ON ui_template_comments(reply_to_id);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comment_likes_comment ON ui_template_comment_likes(comment_id);
        CREATE INDEX IF NOT EXISTS idx_ui_template_comment_likes_user ON ui_template_comment_likes(user_id);
        CREATE INDEX IF NOT EXISTS idx_card_likes_card ON card_likes(card_id);
        CREATE INDEX IF NOT EXISTS idx_card_likes_user ON card_likes(user_id);
        CREATE INDEX IF NOT EXISTS idx_ui_templates_review_status ON ui_templates(review_status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ui_templates_uploader_review ON ui_templates(uploader_user_id, review_status);
        CREATE INDEX IF NOT EXISTS idx_ui_templates_created_at ON ui_templates(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_time ON login_attempts(ip_address, attempt_time);
        CREATE INDEX IF NOT EXISTS idx_operation_logs_created_at ON operation_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_operation_logs_action ON operation_logs(action);
        -- Match the review repair predicates below without indexing unrelated log entries.
        CREATE INDEX IF NOT EXISTS idx_operation_logs_review_target ON operation_logs(target_id, target_type, action)
            WHERE action = 'upload_pending' OR action = 'upload_ui_template_pending'
               OR action IN ('admin_approve_card', 'moderator_approve_card')
               OR action IN ('admin_approve_ui_template', 'moderator_approve_ui_template');
        CREATE INDEX IF NOT EXISTS idx_card_rejections_time ON operation_logs(julianday(created_at) DESC, id DESC)
            WHERE target_type = 'card' AND action IN ('admin_reject_card','moderator_reject_card');
        CREATE INDEX IF NOT EXISTS idx_page_views_created_at ON page_views(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_account_view_limits_lookup ON account_view_limits(content_type, content_id, user_id);
        CREATE INDEX IF NOT EXISTS idx_account_view_limits_last ON account_view_limits(last_view_at);
        CREATE INDEX IF NOT EXISTS idx_content_view_events_lookup ON content_view_events(content_type, content_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ip_bans_active ON ip_bans(is_active);
        CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_verification_codes(email, purpose, user_id, used_at, expires_at);
        CREATE INDEX IF NOT EXISTS idx_email_codes_ip_created ON email_verification_codes(ip_address, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_newapi_redemptions_user ON newapi_redemptions(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_newapi_redemptions_created_at ON newapi_redemptions(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_newapi_redemptions_status ON newapi_redemptions(status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_card_downloads_user ON card_downloads(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_card_downloads_card_time ON card_downloads(card_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ui_template_downloads_user ON ui_template_downloads(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_ui_template_downloads_time ON ui_template_downloads(template_id, created_at DESC);
    `);
    ensureCardDiscoverySchema();

    try {
        const backfilled = db.prepare("SELECT value FROM settings WHERE key = 'character_card_tags_backfilled'").get();
        if (!backfilled) {
            const rows = db.prepare('SELECT id, creator_notes FROM character_cards').all();
            const insert = db.prepare('INSERT OR IGNORE INTO character_card_tags (card_id, tag, tag_key) VALUES (?, ?, ?)');
            const backfillTags = db.transaction(() => {
                for (const row of rows) {
                    const seen = new Set();
                    for (const match of String(row.creator_notes || '').matchAll(/#([^#\s]+)/g)) {
                        const tag = match[1].trim();
                        const tagKey = tag.toLowerCase();
                        if (tag && !seen.has(tagKey)) {
                            seen.add(tagKey);
                            insert.run(row.id, tag, tagKey);
                        }
                    }
                }
                db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
                    .run('character_card_tags_backfilled', '1', new Date().toISOString());
            });
            backfillTags();
        }
    } catch (e) {
        console.warn('[DB] Failed to build card tag index:', e.message);
    }

    // Migration: add columns if they don't exist (for existing databases)
    try { db.exec('ALTER TABLE admin_users ADD COLUMN token_version INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN email TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN newapi_user_id TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN newapi_redeemed_cookies REAL DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN newapi_penalty_cookies REAL DEFAULT 0'); } catch (e) { /* column exists */ }
    if (!db.pragma('table_info(users)').some(column => column.name === 'comment_email_keywords_custom')) {
        db.exec('ALTER TABLE users ADD COLUMN comment_email_keywords_custom INTEGER NOT NULL DEFAULT 0');
    }
    if (!db.pragma('table_info(users)').some(column => column.name === 'comment_email_keywords')) {
        db.exec("ALTER TABLE users ADD COLUMN comment_email_keywords TEXT NOT NULL DEFAULT ''");
    }
    try { db.exec('ALTER TABLE users ADD COLUMN comment_email_notifications INTEGER DEFAULT 1'); } catch (e) { /* column exists */ }
    try {
        const migrated = db.prepare("SELECT value FROM settings WHERE key = 'comment_email_notifications_default_on_migrated'").get();
        if (!migrated) {
            db.prepare('UPDATE users SET comment_email_notifications = 1 WHERE comment_email_notifications IS NULL OR comment_email_notifications = 0').run();
            db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
                .run('comment_email_notifications_default_on_migrated', '1', new Date().toISOString());
        }
    } catch (e) { /* best effort default migration */ }
    try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_newapi_user_unique ON users(newapi_user_id) WHERE newapi_user_id IS NOT NULL AND newapi_user_id != ''"); } catch (e) { /* index exists */ }
    try { db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique ON users(email COLLATE NOCASE) WHERE email IS NOT NULL AND email != ''"); } catch (e) { /* index exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    // 为 1 时登录后只能先改密码，其他接口一律拒绝。
    try { db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN is_moderator INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_users_is_moderator ON users(is_moderator)'); } catch (e) { /* index exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN is_banned INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN ban_reason TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN banned_at DATETIME'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN banned_by_admin_id INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_users_is_banned ON users(is_banned)'); } catch (e) { /* index exists */ }
    // 被封账号登录过的浏览器存的就是这串随机记号，一个账号一直用同一个，封着的时候才算数。
    try { db.exec('ALTER TABLE users ADD COLUMN ban_mark TEXT'); } catch (e) { /* column exists */ }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ban_mark ON users(ban_mark) WHERE ban_mark IS NOT NULL');
    db.exec('UPDATE users SET ban_mark = lower(hex(randomblob(16))) WHERE is_banned = 1 AND ban_mark IS NULL');
    try { db.exec('ALTER TABLE character_comments ADD COLUMN user_id INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_comments ADD COLUMN likes_count INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_comments_card_user ON character_comments(card_id, user_id)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_comments_card_time ON character_comments(card_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_comments_user_time ON character_comments(user_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN uploader_user_id INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN data_hash TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN detail_preview TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN has_ui_templates INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN worldbook_entry_count INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN ui_template_count INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN ui_template_variable_count INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN likes_count INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN comment_count_override INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_cards_likes_count ON character_cards(likes_count DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cards_data_hash_unique ON character_cards (data_hash) WHERE data_hash IS NOT NULL'); } catch (e) { /* index exists */ }
    try { db.exec('ALTER TABLE character_comments ADD COLUMN reply_to_id TEXT'); } catch (e) { /* column exists */ }
    if (!db.prepare('PRAGMA table_info(character_comments)').all().some(column => column.name === 'featured_at')) {
        db.exec('ALTER TABLE character_comments ADD COLUMN featured_at INTEGER');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_comments_featured ON character_comments(card_id, featured_at DESC) WHERE featured_at IS NOT NULL');
    try { db.exec('ALTER TABLE character_comments ADD COLUMN reply_to_name TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_comments_reply ON character_comments(reply_to_id)'); } catch (e) { /* index exists */ }
    try { db.exec('ALTER TABLE ui_template_comments ADD COLUMN reply_to_id TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE ui_template_comments ADD COLUMN reply_to_name TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_template_comments_template_user ON ui_template_comments(template_id, user_id)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_template_comments_time ON ui_template_comments(template_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_template_comments_user_time ON ui_template_comments(user_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_template_comments_reply ON ui_template_comments(reply_to_id)'); } catch (e) { /* index exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN views_count INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN is_featured INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec("ALTER TABLE character_cards ADD COLUMN review_status TEXT DEFAULT 'approved'"); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN reviewed_by_admin_id INTEGER'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN reviewed_at DATETIME'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN rejection_reason TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN uploader_ip_address TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN heat_email_milestone INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN updated_at DATETIME'); } catch (e) { /* column exists */ }
    try { db.exec("UPDATE character_cards SET updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP) WHERE updated_at IS NULL"); } catch (e) { /* ignore */ }
    try { db.exec('ALTER TABLE character_cards ADD COLUMN latest_rank_at DATETIME'); } catch (e) { /* column exists */ }
    try { db.exec("ALTER TABLE character_cards ADD COLUMN audience TEXT NOT NULL DEFAULT 'general'"); } catch (e) { /* column exists */ }
    // Author pages: follows, avatars, renames and the notices sent to followers and authors.
    db.exec(`
        CREATE TABLE IF NOT EXISTS author_follows (
            follower_user_id INTEGER NOT NULL,
            author_user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (follower_user_id, author_user_id),
            FOREIGN KEY (follower_user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE CASCADE
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS idx_author_follows_author ON author_follows(author_user_id);
        CREATE TABLE IF NOT EXISTS card_favorites (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            card_id TEXT NOT NULL REFERENCES character_cards(id) ON DELETE CASCADE,
            last_revision TEXT,
            unread_approval TEXT,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id, card_id)
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS idx_card_favorites_card ON card_favorites(card_id);
        CREATE INDEX IF NOT EXISTS idx_card_favorites_shelf ON card_favorites(user_id, created_at DESC, card_id);
        CREATE TABLE IF NOT EXISTS user_avatars (
            user_id INTEGER PRIMARY KEY,
            mime_type TEXT NOT NULL,
            data BLOB NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
    `);
    // The shelf records the latest add. Weekly ranking keeps the first add even after removal.
    db.transaction(() => {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='card_favorite_history'").get()) return;
        db.exec(`
            CREATE TABLE card_favorite_history (
                card_id TEXT NOT NULL REFERENCES character_cards(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                first_at INTEGER NOT NULL,
                PRIMARY KEY (card_id, user_id)
            ) WITHOUT ROWID;
            CREATE INDEX idx_card_favorite_history_week ON card_favorite_history(card_id, first_at);
            INSERT INTO card_favorite_history (card_id, user_id, first_at)
                SELECT card_id, user_id, COALESCE(unixepoch(created_at), 0) FROM card_favorites;
            CREATE TRIGGER record_first_card_favorite AFTER INSERT ON card_favorites BEGIN
                INSERT INTO card_favorite_history (card_id, user_id, first_at)
                VALUES (NEW.card_id, NEW.user_id, unixepoch(NEW.created_at))
                ON CONFLICT (card_id, user_id) DO NOTHING;
            END;
        `);
    }).immediate();
    try { db.exec('ALTER TABLE users ADD COLUMN avatar_updated_at TEXT'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN username_changed_at TEXT'); } catch (e) { /* column exists */ }
    try { db.exec("ALTER TABLE users ADD COLUMN bio TEXT DEFAULT ''"); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE users ADD COLUMN follower_email_milestone INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    // 作者自己挑的主页封面：角色卡编号的 JSON 数组，按摆放顺序。空着就按热度自动摆。
    try { db.exec("ALTER TABLE users ADD COLUMN cover_cards TEXT NOT NULL DEFAULT ''"); } catch (e) { /* column exists */ }
    // In-site notifications, one row per recipient; a user has read everything up to notifications_read_id.
    db.exec(`
        CREATE TABLE IF NOT EXISTS user_notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            type TEXT NOT NULL,
            actor_user_id INTEGER,
            card_id TEXT,
            template_id TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_user_notifications_user ON user_notifications(user_id, id);
    `);
    try { db.exec('ALTER TABLE users ADD COLUMN notifications_read_id INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    // Heat earned by approved work that has since been deleted; it still counts towards the author's 🍪.
    try { db.exec('ALTER TABLE users ADD COLUMN newapi_retained_heat REAL DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE user_notifications ADD COLUMN tip_id INTEGER'); } catch (e) { /* column exists */ }
    // Keep the author's review history independently of notification retention and card deletion.
    db.exec(`
        CREATE TABLE IF NOT EXISTS card_approval_notes (
            id INTEGER PRIMARY KEY,
            card_id TEXT NOT NULL,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            card_name TEXT NOT NULL,
            approval_note TEXT NOT NULL,
            created_at TEXT NOT NULL,
            UNIQUE(card_id, created_at)
        );
    `);
    if (!db.pragma('table_info(user_notifications)').some(column => column.name === 'approval_note_id')) {
        db.exec('ALTER TABLE user_notifications ADD COLUMN approval_note_id INTEGER REFERENCES card_approval_notes(id) ON DELETE CASCADE');
    }
    // Tips in 🍪: taken from the tipper's STA1N balance; once successful they count towards the author's withdrawable 🍪.
    db.exec(`
        CREATE TABLE IF NOT EXISTS author_tips (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tipper_user_id INTEGER NOT NULL,
            author_user_id INTEGER NOT NULL,
            newapi_user_id TEXT NOT NULL,
            cookies REAL NOT NULL,
            quota INTEGER NOT NULL,
            quota_before INTEGER,
            quota_after INTEGER,
            status TEXT NOT NULL DEFAULT 'pending',
            error TEXT,
            created_at TEXT NOT NULL,
            completed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_author_tips_author ON author_tips(author_user_id, status, id);
        CREATE INDEX IF NOT EXISTS idx_author_tips_tipper ON author_tips(tipper_user_id, id);
    `);
    try { db.exec('ALTER TABLE author_tips ADD COLUMN message TEXT'); } catch (e) { /* column exists */ }
    try {
        db.exec('ALTER TABLE character_cards ADD COLUMN follow_notified_at TEXT');
        // Cards already out, or edited before, count as announced: followers only hear about work from now on.
        db.exec(`UPDATE character_cards SET follow_notified_at = created_at
                 WHERE review_status IN ('approved', 'unreviewed') OR julianday(updated_at) > julianday(created_at)`);
    } catch (e) { /* column exists */ }
    try { db.exec("UPDATE character_cards SET latest_rank_at = COALESCE(latest_rank_at, created_at, updated_at, CURRENT_TIMESTAMP) WHERE latest_rank_at IS NULL"); } catch (e) { /* ignore */ }
    try { db.exec("UPDATE character_cards SET review_status = 'approved' WHERE review_status IS NULL OR review_status = ''"); } catch (e) { /* migration best effort */ }
    // The AI review is gone: cards it had not reached yet wait for a moderator, and its settings (key included) go too.
    try { db.exec("UPDATE character_cards SET review_status = 'pending' WHERE review_status = 'ai_pending'"); } catch (e) { /* migration best effort */ }
    try { db.exec("DELETE FROM settings WHERE key LIKE 'ai_review_%'"); } catch (e) { /* migration best effort */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_cards_review_status ON character_cards(review_status, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_cards_latest_rank ON character_cards(review_status, latest_rank_at DESC, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_cards_uploader_review ON character_cards(uploader_user_id, review_status)'); } catch (e) { /* index exists */ }
    try { db.exec("UPDATE ui_templates SET review_status = 'approved' WHERE review_status IS NULL OR review_status = ''"); } catch (e) { /* migration best effort */ }
    try { db.exec('ALTER TABLE ui_templates ADD COLUMN is_featured INTEGER DEFAULT 0'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE ui_templates ADD COLUMN comment_count_override INTEGER'); } catch (e) { /* column exists */ }
    // 旧版 comment_count_override 曾按用户去重，已长期停用。只记录新的手动调整，
    // 不回填历史值。未调整的作品继续按真实条数计算，增删评论在同一事务里同步。
    for (const [kind, works, comments] of [
        ['card', 'character_cards', 'character_comments'],
        ['template', 'ui_templates', 'ui_template_comments']
    ]) {
        db.exec(`
            CREATE TABLE IF NOT EXISTS ${kind}_comment_heat (
                id TEXT PRIMARY KEY REFERENCES ${works}(id) ON DELETE CASCADE,
                amount INTEGER NOT NULL CHECK(amount >= 0)
            ) WITHOUT ROWID;
            CREATE TRIGGER IF NOT EXISTS trg_${kind}_heat_add AFTER INSERT ON ${comments} BEGIN
                UPDATE ${kind}_comment_heat SET amount = amount + 1 WHERE id = NEW.${kind}_id;
            END;
            CREATE TRIGGER IF NOT EXISTS trg_${kind}_heat_remove AFTER DELETE ON ${comments} BEGIN
                UPDATE ${kind}_comment_heat SET amount = MAX(0, amount - 1) WHERE id = OLD.${kind}_id;
            END;
        `);
    }
    try { db.exec('ALTER TABLE ui_templates ADD COLUMN latest_rank_at DATETIME'); } catch (e) { /* column exists */ }
    try { db.exec('ALTER TABLE ui_templates ADD COLUMN updated_at DATETIME'); } catch (e) { /* column exists */ }
    try { db.exec("UPDATE ui_templates SET latest_rank_at = COALESCE(latest_rank_at, created_at, updated_at, CURRENT_TIMESTAMP) WHERE latest_rank_at IS NULL"); } catch (e) { /* ignore */ }
    try { db.exec("UPDATE ui_templates SET updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP) WHERE updated_at IS NULL"); } catch (e) { /* ignore */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_templates_review_status ON ui_templates(review_status, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_templates_uploader_review ON ui_templates(uploader_user_id, review_status)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_templates_featured ON ui_templates(is_featured, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_templates_created_at ON ui_templates(created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_templates_latest_rank ON ui_templates(review_status, latest_rank_at DESC, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_verification_codes(email, purpose, user_id, used_at, expires_at)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_email_codes_ip_created ON email_verification_codes(ip_address, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_newapi_redemptions_user ON newapi_redemptions(user_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_newapi_redemptions_created_at ON newapi_redemptions(created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_newapi_redemptions_status ON newapi_redemptions(status, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS card_downloads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            card_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(card_id, user_id),
            FOREIGN KEY (card_id) REFERENCES character_cards(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    `); } catch (e) { /* table exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_card_downloads_user ON card_downloads(user_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_card_downloads_card_time ON card_downloads(card_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS ui_template_downloads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            template_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(template_id, user_id),
            FOREIGN KEY (template_id) REFERENCES ui_templates(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
    `); } catch (e) { /* table exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_template_downloads_user ON ui_template_downloads(user_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_ui_template_downloads_time ON ui_template_downloads(template_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try { db.exec(`
        CREATE TABLE IF NOT EXISTS content_view_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            content_type TEXT NOT NULL,
            content_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `); } catch (e) { /* table exists */ }
    try { db.exec('CREATE INDEX IF NOT EXISTS idx_content_view_events_lookup ON content_view_events(content_type, content_id, created_at DESC)'); } catch (e) { /* index exists */ }
    try {
        const migrated = db.prepare("SELECT value FROM settings WHERE key = 'content_view_events_backfilled'").get();
        if (!migrated) {
            db.prepare(`
                INSERT INTO content_view_events (content_type, content_id, user_id, created_at)
                SELECT content_type, content_id, user_id, last_view_at
                FROM account_view_limits
                WHERE view_count > 0
            `).run();
            db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
                .run('content_view_events_backfilled', '1', new Date().toISOString());
        }
    } catch (e) { /* best effort view history backfill */ }

    try {
        db.exec(`
            CREATE TRIGGER IF NOT EXISTS trg_character_cards_review_guard_insert
            AFTER INSERT ON character_cards
            WHEN NEW.review_status IS NULL
                OR NEW.review_status = ''
                OR (NEW.review_status = 'approved' AND NEW.reviewed_at IS NULL)
            BEGIN
                UPDATE character_cards
                   SET review_status = 'pending',
                       reviewed_by_admin_id = NULL,
                       reviewed_at = NULL,
                       rejection_reason = NULL
                 WHERE id = NEW.id;
            END;

            CREATE TRIGGER IF NOT EXISTS trg_character_cards_review_guard_update
            AFTER UPDATE OF review_status ON character_cards
            WHEN NEW.review_status IS NULL
                OR NEW.review_status = ''
                OR (NEW.review_status = 'approved' AND NEW.reviewed_at IS NULL)
            BEGIN
                UPDATE character_cards
                   SET review_status = 'pending',
                       reviewed_by_admin_id = NULL,
                       reviewed_at = NULL,
                       rejection_reason = NULL
                 WHERE id = NEW.id;
            END;

            CREATE TRIGGER IF NOT EXISTS trg_ui_templates_review_guard_insert
            AFTER INSERT ON ui_templates
            WHEN NEW.review_status IS NULL
                OR NEW.review_status = ''
                OR (NEW.review_status = 'approved' AND NEW.reviewed_at IS NULL)
            BEGIN
                UPDATE ui_templates
                   SET review_status = 'pending',
                       reviewed_by_admin_id = NULL,
                       reviewed_at = NULL,
                       rejection_reason = NULL
                 WHERE id = NEW.id;
            END;

            CREATE TRIGGER IF NOT EXISTS trg_ui_templates_review_guard_update
            AFTER UPDATE OF review_status ON ui_templates
            WHEN NEW.review_status IS NULL
                OR NEW.review_status = ''
                OR (NEW.review_status = 'approved' AND NEW.reviewed_at IS NULL)
            BEGIN
                UPDATE ui_templates
                   SET review_status = 'pending',
                       reviewed_by_admin_id = NULL,
                       reviewed_at = NULL,
                       rejection_reason = NULL
                 WHERE id = NEW.id;
            END;
        `);
    } catch (e) {
        console.warn('[DB] Failed to install review guard triggers:', e.message);
    }

    try {
        const repairedCards = db.prepare(`
            UPDATE character_cards
               SET review_status = 'pending',
                   reviewed_by_admin_id = NULL,
                   reviewed_at = NULL,
                   rejection_reason = NULL
             WHERE review_status = 'approved'
               AND EXISTS (
                   SELECT 1
                     FROM operation_logs
                    WHERE target_type = 'card'
                      AND target_id = character_cards.id
                      AND action = 'upload_pending'
               )
               AND NOT EXISTS (
                   SELECT 1
                     FROM operation_logs
                    WHERE target_type = 'card'
                      AND target_id = character_cards.id
                      AND action IN ('admin_approve_card', 'moderator_approve_card')
               )
        `).run();
        if (repairedCards.changes > 0) {
            console.warn(`[DB] Reverted ${repairedCards.changes} unreviewed approved card(s) back to pending.`);
        }
    } catch (e) {
        console.warn('[DB] Failed to repair unreviewed approved cards:', e.message);
    }

    try {
        const repairedTemplates = db.prepare(`
            UPDATE ui_templates
               SET review_status = 'pending',
                   reviewed_by_admin_id = NULL,
                   reviewed_at = NULL,
                   rejection_reason = NULL
             WHERE review_status = 'approved'
               AND EXISTS (
                   SELECT 1
                     FROM operation_logs
                    WHERE target_type = 'ui_template'
                      AND target_id = ui_templates.id
                      AND action = 'upload_ui_template_pending'
               )
               AND NOT EXISTS (
                   SELECT 1
                     FROM operation_logs
                    WHERE target_type = 'ui_template'
                      AND target_id = ui_templates.id
                      AND action IN ('admin_approve_ui_template', 'moderator_approve_ui_template')
               )
        `).run();
        if (repairedTemplates.changes > 0) {
            console.warn(`[DB] Reverted ${repairedTemplates.changes} unreviewed approved UI template(s) back to pending.`);
        }
    } catch (e) {
        console.warn('[DB] Failed to repair unreviewed approved UI templates:', e.message);
    }

    try {
        db.exec(`
            CREATE TABLE IF NOT EXISTS character_card_catalog (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                creator_notes TEXT,
                search_text TEXT NOT NULL,
                downloads_count INTEGER DEFAULT 0,
                uploader_user_id INTEGER,
                created_at DATETIME,
                latest_rank_at DATETIME,
                updated_at DATETIME,
                views_count INTEGER DEFAULT 0,
                is_featured INTEGER DEFAULT 0,
                review_status TEXT,
                reviewed_at DATETIME,
                rejection_reason TEXT,
                uploader_ip_address TEXT,
                has_ui_templates INTEGER,
                ui_template_count INTEGER,
                ui_template_variable_count INTEGER,
                audience TEXT NOT NULL DEFAULT 'general',
                FOREIGN KEY (id) REFERENCES character_cards(id) ON DELETE CASCADE
            ) WITHOUT ROWID;
        `);
        try { db.exec("ALTER TABLE character_card_catalog ADD COLUMN worldbook_entry_count INTEGER"); } catch (e) { /* column exists */ }
        try { db.exec("ALTER TABLE character_card_catalog ADD COLUMN audience TEXT NOT NULL DEFAULT 'general'"); } catch (e) { /* column exists */ }
        db.exec(`
            DROP INDEX IF EXISTS idx_card_catalog_review_updated;
            DROP INDEX IF EXISTS idx_card_catalog_review_featured;
            DROP TRIGGER IF EXISTS trg_card_catalog_insert;
            DROP TRIGGER IF EXISTS trg_card_catalog_update;

            CREATE INDEX IF NOT EXISTS idx_card_catalog_review_approved ON character_card_catalog(review_status, COALESCE(reviewed_at, created_at) DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_card_catalog_review_created
                ON character_card_catalog(review_status, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_card_catalog_audience_created
                ON character_card_catalog(audience, review_status, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_card_catalog_audience_updated
                ON character_card_catalog(audience, review_status, updated_at DESC, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_card_catalog_audience_featured
                ON character_card_catalog(audience, review_status, is_featured, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_card_catalog_latest_rank
                ON character_card_catalog(review_status, latest_rank_at DESC, created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_card_catalog_uploader_review
                ON character_card_catalog(uploader_user_id, review_status);

            CREATE TRIGGER IF NOT EXISTS trg_card_catalog_insert
            AFTER INSERT ON character_cards BEGIN
                INSERT OR REPLACE INTO character_card_catalog (
                    id, name, description, creator_notes, search_text, downloads_count,
                    uploader_user_id, created_at, latest_rank_at, updated_at, views_count,
                    is_featured, review_status, reviewed_at, rejection_reason,
                    uploader_ip_address, has_ui_templates, ui_template_count,
                    ui_template_variable_count, worldbook_entry_count, audience
                )
                SELECT id, name, description, creator_notes,
                       LOWER(COALESCE(name, '') || CHAR(10) || COALESCE(description, '') || CHAR(10) || COALESCE(creator_notes, '')),
                       downloads_count, uploader_user_id, created_at, latest_rank_at,
                       updated_at, views_count, is_featured, review_status, reviewed_at,
                       rejection_reason, uploader_ip_address, has_ui_templates,
                       ui_template_count, ui_template_variable_count, worldbook_entry_count, audience
                  FROM character_cards WHERE id = NEW.id;
            END;

            CREATE TRIGGER IF NOT EXISTS trg_card_catalog_update
            AFTER UPDATE OF name, description, creator_notes, downloads_count,
                uploader_user_id, created_at, latest_rank_at, updated_at, views_count,
                is_featured, review_status, reviewed_at, rejection_reason,
                uploader_ip_address, has_ui_templates, ui_template_count,
                ui_template_variable_count, worldbook_entry_count, audience ON character_cards BEGIN
                INSERT OR REPLACE INTO character_card_catalog (
                    id, name, description, creator_notes, search_text, downloads_count,
                    uploader_user_id, created_at, latest_rank_at, updated_at, views_count,
                    is_featured, review_status, reviewed_at, rejection_reason,
                    uploader_ip_address, has_ui_templates, ui_template_count,
                    ui_template_variable_count, worldbook_entry_count, audience
                )
                SELECT id, name, description, creator_notes,
                       LOWER(COALESCE(name, '') || CHAR(10) || COALESCE(description, '') || CHAR(10) || COALESCE(creator_notes, '')),
                       downloads_count, uploader_user_id, created_at, latest_rank_at,
                       updated_at, views_count, is_featured, review_status, reviewed_at,
                       rejection_reason, uploader_ip_address, has_ui_templates,
                       ui_template_count, ui_template_variable_count, worldbook_entry_count, audience
                  FROM character_cards WHERE id = NEW.id;
            END;
        `);

        const backfilled = db.prepare("SELECT value FROM settings WHERE key = 'character_card_catalog_backfilled_v1'").get();
        if (!backfilled) {
            db.transaction(() => {
                db.prepare('DELETE FROM character_card_catalog').run();
                db.prepare(`
                    INSERT INTO character_card_catalog (
                        id, name, description, creator_notes, search_text, downloads_count,
                        uploader_user_id, created_at, latest_rank_at, updated_at, views_count,
                        is_featured, review_status, reviewed_at, rejection_reason,
                        uploader_ip_address, has_ui_templates, ui_template_count,
                        ui_template_variable_count, worldbook_entry_count, audience
                    )
                    SELECT id, name, description, creator_notes,
                           LOWER(COALESCE(name, '') || CHAR(10) || COALESCE(description, '') || CHAR(10) || COALESCE(creator_notes, '')),
                           downloads_count, uploader_user_id, created_at, latest_rank_at,
                           updated_at, views_count, is_featured, review_status, reviewed_at,
                           rejection_reason, uploader_ip_address, has_ui_templates,
                           ui_template_count, ui_template_variable_count, worldbook_entry_count, audience
                      FROM character_cards
                `).run();
                db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
                    .run('character_card_catalog_backfilled_v1', '1', new Date().toISOString());
            })();
        }
    } catch (e) {
        console.warn('[DB] Failed to build card catalog:', e.message);
    }

    // An entry exists only while at least one independent visibility restriction is active.
    // Reference the original card, since catalog rows are replaced on every metadata update.
    db.exec(`
        CREATE TABLE IF NOT EXISTS card_visibility (
            card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE,
            author_hidden INTEGER NOT NULL DEFAULT 0 CHECK (author_hidden IN (0, 1)),
            moderation_state TEXT CHECK (moderation_state IN ('needs_changes', 'revised')),
            moderation_reason TEXT,
            moderated_at TEXT,
            revised_at TEXT,
            visibility_version TEXT,
            CHECK (author_hidden = 1 OR moderation_state IS NOT NULL),
            CHECK (moderation_state IS NULL OR (moderation_reason IS NOT NULL AND visibility_version IS NOT NULL))
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS idx_card_visibility_queue
            ON card_visibility(moderation_state, moderated_at DESC);
        CREATE VIEW IF NOT EXISTS visible_card_catalog AS
            SELECT c.* FROM character_card_catalog c
            WHERE NOT EXISTS (SELECT 1 FROM card_visibility v WHERE v.card_id = c.id);
        CREATE VIEW IF NOT EXISTS visible_character_cards AS
            SELECT c.* FROM character_cards c
            WHERE NOT EXISTS (SELECT 1 FROM card_visibility v WHERE v.card_id = c.id);
    `);

    // 无收益区：作者只想分享、不要收益的卡。投稿时选定，待审、退回期间也靠这张表和收益区分开排队。
    // 没查出脚本、外部资源和敏感词的直接上架，查出来的进快审。上架后 character_cards.review_status
    // 记为 'unreviewed'，沿用原来「公开但不计收益」的那套规则。
    // card_scans 存脚本检查的结果，version 写明查的是哪一稿，内容变了就要重查。
    db.exec(`
        CREATE TABLE IF NOT EXISTS free_zone_cards (
            card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE,
            joined_at TEXT NOT NULL
        ) WITHOUT ROWID;
        -- 被审核员退回或下架过的卡，以后每次改动都要人看，不能自动上架。
        CREATE TABLE IF NOT EXISTS hand_reviewed_cards (
            card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE
        ) WITHOUT ROWID;
        -- 在无收益区被退回或下架过的作者，这段时间里投无收益区都先过快审。删了重投也一样。
        CREATE TABLE IF NOT EXISTS free_zone_watch (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            until_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS card_scans (
            card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE,
            version TEXT NOT NULL,
            rules INTEGER NOT NULL,
            kind TEXT NOT NULL,
            alerts INTEGER NOT NULL,
            result TEXT NOT NULL
        );
    `);

    // 书单：一人一周一个，由 UNIQUE 保证，连点两下也只会成功一次。
    // 自己删掉的（deleted）仍占这一周的名额；被审核下架的（removed）留给本人看原因。
    db.exec(`
        CREATE TABLE IF NOT EXISTS card_lists (
            id TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            week_start INTEGER NOT NULL,
            status TEXT NOT NULL DEFAULT 'public' CHECK (status IN ('public', 'deleted', 'removed')),
            category TEXT NOT NULL,
            title TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            intro TEXT NOT NULL,
            removed_reason TEXT NOT NULL DEFAULT '',
            UNIQUE (user_id, week_start)
        );
        CREATE INDEX IF NOT EXISTS idx_card_lists_open ON card_lists(status, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_card_lists_category ON card_lists(status, category, created_at DESC, id DESC);
        CREATE TABLE IF NOT EXISTS card_list_items (
            list_id TEXT NOT NULL REFERENCES card_lists(id) ON DELETE CASCADE,
            position INTEGER NOT NULL,
            card_id TEXT NOT NULL,
            reason TEXT NOT NULL,
            PRIMARY KEY (list_id, position),
            UNIQUE (list_id, card_id)
        ) WITHOUT ROWID;
    `);
    // 书单的评论。列名和作品评论一样，读评论的代码是同一份；不奖励下载次数，也不算进热度和收益。
    db.exec(`
        CREATE TABLE IF NOT EXISTS card_list_comments (
            id TEXT PRIMARY KEY,
            list_id TEXT NOT NULL REFERENCES card_lists(id) ON DELETE CASCADE,
            user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
            nickname TEXT NOT NULL,
            content TEXT NOT NULL,
            likes_count INTEGER NOT NULL DEFAULT 0,
            reply_to_id TEXT,
            reply_to_name TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_card_list_comments_list ON card_list_comments(list_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_card_list_comments_user ON card_list_comments(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_card_list_comments_reply ON card_list_comments(reply_to_id);
        CREATE TABLE IF NOT EXISTS card_list_comment_likes (
            comment_id TEXT NOT NULL REFERENCES card_list_comments(id) ON DELETE CASCADE,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY (comment_id, user_id)
        ) WITHOUT ROWID;
    `);
    try { db.exec('ALTER TABLE user_notifications ADD COLUMN list_id TEXT'); } catch (e) { /* column exists */ }

    // 已公开作品的待审新版：作者改已公开的作品时，改动先存在这里，广场上照常显示旧版；
    // 审核通过后写回 character_cards 并删掉这一行，退回则留着（status = 'rejected'）给作者看原因。
    db.exec(`
        CREATE TABLE IF NOT EXISTS card_revisions (
            card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE,
            revision_version TEXT,
            author_id INTEGER,
            name TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            avatar_url TEXT,
            data TEXT,
            data_hash TEXT,
            detail_preview TEXT,
            creator_notes TEXT,
            audience TEXT,
            file_changed INTEGER NOT NULL DEFAULT 0 CHECK (file_changed IN (0, 1)),
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'rejected')),
            rejection_reason TEXT,
            submitted_at TEXT NOT NULL,
            reviewed_at TEXT
        ) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS idx_card_revisions_queue ON card_revisions(status, submitted_at);
    `);
    if (process.env.NODE_ENV === 'production'
        && !db.prepare("SELECT 1 FROM settings WHERE key = 'forced_password_change_20261221'").get()) {
        // 12 月 21 日有账号被盗用：所有已有账号下次登录都要先设新密码。只执行一次，之后注册的账号不受影响。
        db.transaction(() => {
            const flagged = db.prepare('UPDATE users SET must_change_password = 1').run().changes;
            db.prepare("INSERT INTO settings (key, value) VALUES ('forced_password_change_20261221', ?)")
                .run(JSON.stringify({ at: new Date().toISOString(), users: flagged }));
            console.warn(`[Security] Required ${flagged} accounts to set a new password at next sign-in.`);
        })();
    }
    // 12 月 21 日关闭的无审核区：每张卡原来的状态，需要时可以按这张表恢复。
    db.exec(`CREATE TABLE IF NOT EXISTS closed_unreviewed_cards (
        card_id TEXT PRIMARY KEY REFERENCES character_cards(id) ON DELETE CASCADE,
        previous_rejection_reason TEXT,
        closed_at TEXT NOT NULL,
        previous_visibility TEXT
    ) WITHOUT ROWID`);
    if (!db.pragma('table_info(closed_unreviewed_cards)').some(column => column.name === 'previous_visibility')) {
        db.exec('ALTER TABLE closed_unreviewed_cards ADD COLUMN previous_visibility TEXT');
    }
    if (process.env.NODE_ENV === 'production'
        && !db.prepare("SELECT 1 FROM settings WHERE key = 'unreviewed_zone_closed_20261221'").get()) {
        // 12 月 21 日起关闭无审核区（无收益专区）：区里的卡一律改为退回，作者想继续公开就编辑后走正常审核。只执行一次。
        db.transaction(() => {
            const now = new Date().toISOString();
            db.prepare(`INSERT OR IGNORE INTO closed_unreviewed_cards (card_id, previous_rejection_reason, closed_at)
                SELECT id, rejection_reason, ? FROM character_cards WHERE review_status = 'unreviewed'`).run(now);
            const closed = db.prepare(`UPDATE character_cards SET review_status = 'rejected', rejection_reason = ?, reviewed_at = ?
                WHERE review_status = 'unreviewed'`)
                .run('无审核区已关闭，这张卡已下架。想继续公开，请编辑后提交正常审核。', now).changes;
            db.prepare("INSERT INTO settings (key, value) VALUES ('unreviewed_zone_closed_20261221', ?)")
                .run(JSON.stringify({ at: now, cards: closed }));
            console.warn(`[Security] Closed the unreviewed zone: ${closed} cards taken down.`);
        })();
    }
    // Older previews already have drafts. Give each one a stable identity without
    // changing its submission timestamp or sorting position.
    if (!db.pragma('table_info(card_revisions)').some(column => column.name === 'revision_version')) {
        db.exec('ALTER TABLE card_revisions ADD COLUMN revision_version TEXT');
    }
    db.exec('UPDATE card_revisions SET revision_version = lower(hex(randomblob(16))) WHERE revision_version IS NULL');

    // 旧库必须先补 revision_version。列表只读摘要，避免穿过整份卡片和预览的溢出页。
    db.exec(`CREATE INDEX IF NOT EXISTS idx_card_revisions_summary ON card_revisions(
        card_id, status, revision_version, file_changed, submitted_at, reviewed_at,
        rejection_reason, name, description, creator_notes
    )`);

    db.exec(`
        CREATE TABLE IF NOT EXISTS submission_pauses (
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            scope TEXT NOT NULL CHECK (scope IN ('upload','request')), until_ms INTEGER NOT NULL,
            PRIMARY KEY (user_id, scope)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS card_submission_requests (
            id INTEGER PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            week_start INTEGER NOT NULL, requested INTEGER NOT NULL CHECK(requested > 0),
            reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
            granted INTEGER NOT NULL DEFAULT 0 CHECK(granted BETWEEN 0 AND requested),
            reply TEXT NOT NULL DEFAULT '', reviewer_type TEXT, reviewer_id INTEGER, reviewed_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_submission_requests_week ON card_submission_requests(week_start, status, user_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_submission_requests_pending
            ON card_submission_requests(user_id, week_start) WHERE status = 'pending';
    `);

    // A submission survives deletion of its card. On upgrade, include this week's
    // deleted submissions from the upload log and older installs' surviving cards.
    db.transaction(() => {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='card_submissions'").get()) return;
        db.exec(`
            CREATE TABLE card_submissions (
                card_id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                submitted_at INTEGER NOT NULL
            ) WITHOUT ROWID;
            CREATE INDEX idx_card_submissions_user_time ON card_submissions(user_id, submitted_at);
            INSERT OR IGNORE INTO card_submissions
                SELECT target_id, user_id, unixepoch(created_at) FROM operation_logs
                WHERE action = 'upload_pending' AND target_type = 'card' AND user_type = 'user'
                  AND target_id IS NOT NULL AND user_id IS NOT NULL AND unixepoch(created_at) >= unixepoch('now', '-7 days');
            INSERT OR IGNORE INTO card_submissions
                SELECT id, uploader_user_id, unixepoch(created_at) FROM character_cards
                WHERE uploader_user_id IS NOT NULL AND unixepoch(created_at) >= unixepoch('now', '-7 days');
        `);
    }).immediate();

    // A first approval settles the original submission week permanently, including after card deletion.
    db.transaction(() => {
        const hasTable = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
        if (hasTable('card_publication_slots')) return;
        // On a fresh or older installation the recommendation tables are initialized *after* this migration.
        // A publication proves prior approval, but its seeded first_at may be an estimated publication date.
        const publications = hasTable('recommendation_publications')
            ? 'SELECT card_id, author_id FROM recommendation_publications'
            : 'SELECT NULL, NULL WHERE 0';
        db.exec(`
            CREATE TABLE card_publication_slots (
                card_id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                reserved_at INTEGER,
                approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0, 1))
            ) WITHOUT ROWID;
            CREATE INDEX idx_card_publication_slots_user_time ON card_publication_slots(user_id, reserved_at);

            WITH publications(card_id, author_id) AS (${publications}),
            approvals AS (
                SELECT target_id AS card_id, MIN(id) AS first_approval
                FROM operation_logs WHERE target_type = 'card' AND action IN ('admin_approve_card','moderator_approve_card')
                GROUP BY target_id
            ),
            authors AS (
                SELECT target_id AS card_id, MAX(user_id) AS user_id,
                       MIN(CASE WHEN action = 'upload_pending' THEN unixepoch(created_at) END) AS submitted_at
                FROM operation_logs WHERE target_type = 'card' AND user_type = 'user' AND action IN ('upload_pending','edit','delete')
                GROUP BY target_id
            ),
            tracked(card_id) AS (
                SELECT id FROM character_cards WHERE review_status IN ('pending','approved')
                UNION SELECT card_id FROM approvals
                UNION SELECT card_id FROM publications
            ),
            cards AS (
                SELECT t.card_id, COALESCE(c.uploader_user_id, p.author_id, s.user_id, a.user_id) AS user_id,
                       COALESCE(a.submitted_at, s.submitted_at, unixepoch(c.created_at)) AS submitted_at,
                       unixepoch(c.updated_at) AS updated_at, r.first_approval,
                       (p.card_id IS NOT NULL OR r.card_id IS NOT NULL OR c.review_status IS 'approved') AS approved
                FROM tracked t LEFT JOIN character_cards c ON c.id = t.card_id
                LEFT JOIN approvals r ON r.card_id = t.card_id LEFT JOIN publications p ON p.card_id = t.card_id
                LEFT JOIN authors a ON a.card_id = t.card_id LEFT JOIN card_submissions s ON s.card_id = t.card_id
            ),
            -- A rejection released the attempt. For established publications, only reconstruct a retry
            -- when the retained moderation history covers the original submission through first approval.
            rejections AS (
                SELECT l.target_id AS card_id, MAX(l.id) AS last_rejection, MAX(unixepoch(l.created_at)) AS rejected_at
                FROM operation_logs l JOIN cards c ON c.card_id = l.target_id
                WHERE l.target_type = 'card' AND l.action IN ('admin_reject_card','moderator_reject_card')
                  AND (c.approved = 0 OR (l.id < c.first_approval AND c.submitted_at >= unixepoch('now','-89 days')))
                GROUP BY l.target_id
            ),
            retries AS (
                SELECT c.card_id, MIN(unixepoch(l.created_at)) AS resubmitted_at
                FROM rejections r JOIN cards c ON c.card_id = r.card_id JOIN operation_logs l ON l.target_id = r.card_id
                WHERE l.target_type = 'card' AND l.action = 'edit' AND l.user_type = 'user' AND l.user_id = c.user_id
                  AND l.id > r.last_rejection AND (c.first_approval IS NULL OR l.id < c.first_approval)
                GROUP BY c.card_id
            )
            INSERT INTO card_publication_slots(card_id, user_id, reserved_at, approved)
            SELECT c.card_id, c.user_id, COALESCE(e.resubmitted_at,
                       CASE WHEN c.approved = 0 AND c.updated_at >= r.rejected_at THEN c.updated_at END,
                       c.submitted_at), c.approved
            FROM cards c LEFT JOIN rejections r ON r.card_id = c.card_id LEFT JOIN retries e ON e.card_id = c.card_id
            WHERE c.user_id IS NOT NULL;
        `);
    }).immediate();

    db.exec(`CREATE TRIGGER IF NOT EXISTS release_pending_card_slot AFTER DELETE ON character_cards BEGIN
        DELETE FROM card_publication_slots WHERE card_id = OLD.id AND approved = 0;
    END`);

    if (process.env.NODE_ENV === 'production'
        && db.prepare("SELECT 1 FROM settings WHERE key = 'unreviewed_zone_closed_20261221'").get()
        && !db.prepare("SELECT 1 FROM settings WHERE key = 'unreviewed_zone_followup_20261221'").get()) {
        // 关闭无审核区的收尾，只执行一次：
        // 1. 关闭前被审核员暂时下架（或改完等复核）的卡：退回后下架已无意义，留着会让「审核」和「下架复核」互相拒绝。
        //    原来的下架状态记进 closed_unreviewed_cards，下架原因并进退回说明；作者自己隐藏的仍保持隐藏。
        // 2. 这些是早就公开过的旧作品，补上一条已发布的名额记录（按原上传时间），重新送审不占本周新卡名额。
        db.transaction(() => {
            const held = db.prepare(`SELECT v.card_id, v.author_hidden, v.moderation_state, v.moderation_reason, v.moderated_at, v.revised_at, v.visibility_version
                FROM card_visibility v JOIN closed_unreviewed_cards z ON z.card_id = v.card_id
                WHERE v.moderation_state IS NOT NULL`).all();
            const remember = db.prepare('UPDATE closed_unreviewed_cards SET previous_visibility = ? WHERE card_id = ?');
            const note = db.prepare(`UPDATE character_cards SET rejection_reason = rejection_reason || ?
                WHERE id = ? AND review_status = 'rejected' AND rejection_reason LIKE '无审核区已关闭%'`);
            for (const row of held) {
                remember.run(JSON.stringify(row), row.card_id);
                if (row.moderation_reason) note.run(`此前下架原因：${row.moderation_reason}`, row.card_id);
                if (row.author_hidden) {
                    db.prepare(`UPDATE card_visibility SET moderation_state = NULL, moderation_reason = NULL, moderated_at = NULL,
                        revised_at = NULL, visibility_version = NULL WHERE card_id = ?`).run(row.card_id);
                } else {
                    db.prepare('DELETE FROM card_visibility WHERE card_id = ?').run(row.card_id);
                }
            }
            const slots = db.prepare(`INSERT OR IGNORE INTO card_publication_slots (card_id, user_id, reserved_at, approved)
                SELECT c.id, c.uploader_user_id, COALESCE(CAST(strftime('%s', c.created_at) AS INTEGER), 0), 1
                FROM character_cards c JOIN closed_unreviewed_cards z ON z.card_id = c.id
                WHERE c.uploader_user_id IS NOT NULL`).run().changes;
            db.prepare(`UPDATE card_publication_slots SET approved = 1
                WHERE approved = 0 AND card_id IN (SELECT card_id FROM closed_unreviewed_cards)`).run();
            db.prepare("INSERT INTO settings (key, value) VALUES ('unreviewed_zone_followup_20261221', ?)")
                .run(JSON.stringify({ at: new Date().toISOString(), released_holds: held.length, slots }));
            console.warn(`[Security] Unreviewed zone follow-up: ${held.length} holds released, ${slots} publication slots added.`);
        })();
    }

    // 公开着的无收益卡都要在归区表里，改稿时才会排进快审。
    db.exec(`INSERT OR IGNORE INTO free_zone_cards (card_id, joined_at)
        SELECT id, COALESCE(created_at, '') FROM character_card_catalog WHERE review_status = 'unreviewed'`);

    // The column and grandfathered accounts commit together. Later restarts never
    // infer a player's role from activity that occurred after this migration.
    db.transaction(() => {
        if (db.pragma('table_info(users)').some(column => column.name === 'is_certified_author')) return;
        const hasPublications = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recommendation_publications'").get();
        db.exec(`
            ALTER TABLE users ADD COLUMN is_certified_author INTEGER NOT NULL DEFAULT 0 CHECK (is_certified_author IN (0, 1));
            UPDATE users SET is_certified_author = 1 WHERE id IN (
                SELECT uploader_user_id FROM character_cards
                UNION ALL SELECT user_id FROM card_publication_slots
                UNION ALL SELECT user_id FROM card_submissions
                UNION ALL SELECT actor_user_id FROM user_notifications
                    WHERE type IN ('card_new', 'card_update') AND card_id IS NOT NULL
                UNION ALL SELECT user_id FROM operation_logs WHERE user_type = 'user' AND target_type = 'card'
                    AND target_id IS NOT NULL AND action IN ('upload', 'upload_pending', 'edit', 'delete')
                ${hasPublications ? 'UNION ALL SELECT author_id FROM recommendation_publications' : ''}
            );
        `);
    }).immediate();

    // Seed internal admin user. Login only checks ADMIN_PASSWORD.
    const adminUsername = 'admin';
    if (process.env.NODE_ENV === 'production' && (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD === '123456')) {
        throw new Error('[FATAL] ADMIN_PASSWORD must be explicitly set in production and must not use the default value');
    }
    const adminPassword = process.env.ADMIN_PASSWORD || '123456';

    if (adminPassword === '123456') {
        console.warn('[Security] Using the default admin password. Set ADMIN_PASSWORD before deploying to production.');
    }

    const existing = db.prepare('SELECT id, password_hash FROM admin_users ORDER BY id LIMIT 1').get();
    if (!existing) {
        const hash = bcrypt.hashSync(adminPassword, 12);
        db.prepare('INSERT INTO admin_users (username, password_hash) VALUES (?, ?)').run(adminUsername, hash);
        console.log(`[DB] Admin user "${adminUsername}" created.`);
    } else {
        const passwordChanged = !bcrypt.compareSync(adminPassword, existing.password_hash);
        const nextHash = passwordChanged ? bcrypt.hashSync(adminPassword, 12) : existing.password_hash;
        db.prepare(`
            UPDATE admin_users
               SET username = ?,
                   password_hash = ?,
                   token_version = token_version + ?
             WHERE id = ?
        `).run(adminUsername, nextHash, passwordChanged ? 1 : 0, existing.id);
        if (passwordChanged) console.log('[DB] Admin password synced from ADMIN_PASSWORD.');
    }

    // Seed default settings
    const defaultSettings = {
        site_name: '角色卡广场',
        site_description: '发现和分享角色卡',
        allow_anonymous_upload: 'true',
        allow_anonymous_comment: 'true',
        max_upload_size_mb: '50',
        popular_tags: '',
        tag_library: '',
        hidden_popular_tags: '',
        hidden_tag_library: '',
        comment_email_block_words: '已严肃\n严肃\n12345',
        announcement_enabled: 'false',
        announcement_title: '网站公告',
        announcement_content: '',
        announcement_version: '',
        // 只放行广场来源的图床，广场代为取图（见 server.js 的图片中转）。这个图床的主人已把广场加进防盗链白名单。
        referer_image_hosts: 'img.typhoon8191.uk',
        // 被要求更换密码时，收不到邮件的人可以用当前密码换新密码（见 server.js 的 /api/user/password-renewal）。
        old_password_renewal: 'true'
    };
    const upsertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    for (const [key, value] of Object.entries(defaultSettings)) {
        upsertSetting.run(key, value);
    }
    try {
        db.prepare('UPDATE settings SET value = ? WHERE key = ? AND value = ?')
            .run('已严肃\n严肃\n12345', 'comment_email_block_words', '已严肃\n严肃');
    } catch (e) { /* best effort default migration */ }

    console.log(`[DB] Database initialized at ${DB_PATH}`);
}

// Cleanup old login attempts periodically (keep 24h)
function cleanupLoginAttempts() {
    db.prepare("DELETE FROM login_attempts WHERE attempt_time < datetime('now', '-24 hours')").run();
}

// Cleanup old logs periodically
function cleanupOldLogs() {
    db.prepare("DELETE FROM recommendation_impressions WHERE day < unixepoch()/86400-7").run();
    db.prepare("DELETE FROM recommendation_edits WHERE at < unixepoch('now','-29 days')").run();
    db.prepare("DELETE FROM card_submissions WHERE submitted_at < unixepoch('now', '-8 days')").run();
    db.prepare("DELETE FROM operation_logs WHERE created_at < datetime('now', '-90 days')").run();
    db.prepare("DELETE FROM page_views WHERE created_at < datetime('now', '-30 days')").run();
    db.prepare("DELETE FROM account_view_limits WHERE last_view_at < datetime('now', '-30 days')").run();
    db.prepare("DELETE FROM content_view_events WHERE created_at < datetime('now', '-31 days')").run();
}

module.exports = { db, DB_PATH, ensureCardDiscoverySchema, initDatabase, cleanupLoginAttempts, cleanupOldLogs };
