const { createHash } = require('node:crypto');
const { catalogGenreSql } = require('./discovery-classifier');

const slots = ['new', 'old', 'interest', 'updated', 'new', 'hot', 'returning', 'interest', 'old', 'maintained', 'new', 'explore'];
// Reserve limited candidates before cards eligible for almost every slot (old or exploration).
const reservationOrder = ['returning', 'maintained', 'updated', 'hot', 'new', 'interest', 'old', 'explore'];
const labels = {
    old: '老卡轮换',
    new: '新卡',
    updated: '近期更新',
    maintained: '持续更新',
    returning: '回归作者',
    interest: '兴趣推荐',
    hot: '近期热门',
    explore: '自由探索'
};

function* rankTier(rows) {
    const pools = {};
    for (const source of reservationOrder) {
        const eligible = rows.filter((r) => source === 'explore' || r[source]);
        // Give each author a turn before taking a second old work from the same author.
        eligible.sort((a, b) => {
            if (source === 'interest' && a.interest !== b.interest) return b.interest - a.interest;
            if (source === 'old')
                return a.authorViews - b.authorViews || a.views - b.views || a.shuffle - b.shuffle;
            return a.views - b.views || a.shuffle - b.shuffle;
        });
        if (source === 'old') {
            const counts = new Map();
            for (const r of eligible) {
                r.authorTurn = counts.get(r.author) || 0;
                counts.set(r.author, r.authorTurn + 1);
            }
            eligible.sort(
                (a, b) =>
                    a.authorTurn - b.authorTurn ||
                    a.authorViews - b.authorViews ||
                    a.authorShuffle - b.authorShuffle ||
                    a.views - b.views ||
                    a.shuffle - b.shuffle
            );
        }
        pools[source] = eligible;
    }
    const used = new Set(),
        cursors = {};
    function take(source, authors, allowRepeat) {
        const pool = pools[source];
        let start = cursors[source] || 0;
        while (start < pool.length && used.has(pool[start].id)) start++;
        cursors[source] = start;
        for (let i = start; i < pool.length; i++) {
            const row = pool[i];
            if (used.has(row.id) || (!allowRepeat && authors.has(row.author))) continue;
            used.add(row.id);
            authors.add(row.author);
            return { id: row.id, index: row.index, reason: labels[source] };
        }
    }
    while (used.size < rows.length) {
        const group = [],
            authors = new Set();
        for (const source of reservationOrder) {
            for (let i = 0; i < slots.length; i++) {
                if (slots[i] === source) group[i] = take(source, authors, false) || take(source, authors, true);
            }
        }
        for (let i = 0; i < slots.length; i++) {
            if (group[i]) continue;
            const alternate = { maintained: 'updated', updated: 'maintained' }[slots[i]];
            if (alternate) group[i] = take(alternate, authors, false) || take(alternate, authors, true);
            if (!group[i]) group[i] = take('explore', authors, false) || take('explore', authors, true);
        }
        yield group.filter(Boolean);
    }
}

const DAY = 86400;
const localWeek = (seconds) => Math.floor((seconds + (3 * 24 + 8) * 3600) / (7 * DAY));

// A publication keeps the same numeric index through edits, cache refreshes and restarts.
function initialize(db) {
    db.transaction(() => {
        db.exec(`
            CREATE TABLE IF NOT EXISTS recommendation_publications (
                idx INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL UNIQUE,
                author_id INTEGER, first_at INTEGER NOT NULL, approved_hash TEXT, pending_hash TEXT
            );
            CREATE TABLE IF NOT EXISTS recommendation_edits (
                card_id TEXT NOT NULL REFERENCES character_cards(id) ON DELETE CASCADE, at INTEGER NOT NULL,
                PRIMARY KEY (card_id, at)
            ) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS recommendation_impressions (
                day INTEGER NOT NULL, idx INTEGER NOT NULL REFERENCES recommendation_publications(idx) ON DELETE CASCADE,
                views INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, idx)
            ) WITHOUT ROWID;
            INSERT OR IGNORE INTO settings (key,value) VALUES ('recommendation_index_version',lower(hex(randomblob(8))));
        `);
        if (db.prepare("SELECT 1 FROM settings WHERE key='recommendation_history_seeded'").get()) return;
        // Recover first approvals from surviving moderation records. For older cards only an approximate date may remain.
        db.exec(`
            WITH approvals AS (
              SELECT target_id, MIN(unixepoch(created_at)) AS first_at FROM operation_logs
              WHERE target_type='card' AND action IN ('admin_approve_card','moderator_approve_card') GROUP BY target_id
            )
            INSERT OR IGNORE INTO recommendation_publications (card_id,author_id,first_at)
            SELECT c.id,c.uploader_user_id,COALESCE(
              CASE WHEN a.first_at IS NOT NULL AND unixepoch(c.created_at) >= unixepoch('now','-89 days') THEN a.first_at END,
              CASE WHEN c.latest_rank_at IS c.created_at AND c.updated_at IS c.created_at THEN unixepoch(c.reviewed_at) END,
              unixepoch(c.created_at),unixepoch(c.reviewed_at),0)
            FROM character_cards c LEFT JOIN approvals a ON a.target_id=c.id
            WHERE c.review_status='approved' OR a.first_at IS NOT NULL;
            INSERT OR IGNORE INTO recommendation_edits
            SELECT p.card_id, unixepoch(c.latest_rank_at) FROM recommendation_publications p
            JOIN character_cards c ON c.id=p.card_id
            WHERE c.review_status='approved' AND unixepoch(c.latest_rank_at)>p.first_at
              AND unixepoch(c.latest_rank_at)>=unixepoch('now','-28 days');
            INSERT INTO settings(key,value) VALUES ('recommendation_history_seeded','1');
        `);
    }).immediate();
}

// Both functions run inside the caller's existing card write transaction.
function approve(db, id, at) {
    db.prepare(
        `INSERT OR IGNORE INTO recommendation_publications(card_id,author_id,first_at)
        SELECT id,uploader_user_id,unixepoch(?) FROM character_cards WHERE id=? AND review_status='approved'`
    ).run(at, id);
    db.prepare(
        `INSERT OR IGNORE INTO recommendation_edits
        SELECT card_id,unixepoch(?) FROM recommendation_publications
        WHERE card_id=? AND pending_hash IS NOT NULL AND pending_hash IS NOT approved_hash
          AND NOT EXISTS (SELECT 1 FROM recommendation_edits e WHERE e.card_id=recommendation_publications.card_id
              AND e.at>unixepoch(?)-604800)`
    ).run(at, id, at);
    db.prepare(
        `UPDATE recommendation_publications SET approved_hash=pending_hash,pending_hash=NULL
        WHERE card_id=? AND pending_hash IS NOT NULL`
    ).run(id);
}

function replace(db, id, previousHash, nextHash) {
    db.prepare(
        `UPDATE recommendation_publications SET approved_hash=COALESCE(approved_hash,?),pending_hash=?
        WHERE card_id=?`
    ).run(previousHash, nextHash, id);
}

const ignore = new Set(['R18', 'NSFW', '肉卡', '成人向']);
function terms(row) {
    const tags = (row.creator_notes || '').match(/#[^#\s]+/g) || [];
    return new Set(
        [row.genre, ...tags.map((t) => t.slice(1))].filter((t) => t && !ignore.has(t.toUpperCase()))
    );
}

function loadCatalog(db, heatExpression, now) {
    const hot = new Set(
        db
            .prepare(
                `SELECT cc.id, ${heatExpression} AS heat FROM character_card_catalog cc
        WHERE cc.review_status='approved' ORDER BY heat DESC,cc.id LIMIT 48`
            )
            .all()
            .filter((r) => r.heat > 0)
            .map((r) => r.id)
    );
    const weeks = new Map();
    for (const { card_id, at } of db
        .prepare('SELECT card_id,at FROM recommendation_edits WHERE at > ? ORDER BY at')
        .all(now - 28 * DAY)) {
        if (!weeks.has(card_id)) weeks.set(card_id, { weeks: new Set(), latest: 0 });
        const edits = weeks.get(card_id);
        edits.latest = at;
        edits.weeks.add(localWeek(at));
    }
    const daily = db
        .prepare('SELECT idx,SUM(views) AS views FROM recommendation_impressions WHERE day>=? GROUP BY idx')
        .all(Math.floor(now / DAY) - 6);
    const impressions = new Map(daily.map((r) => [r.idx, r.views]));
    const rows = db
        .prepare(
            `WITH history AS (
          SELECT *,LAG(first_at) OVER (PARTITION BY author_id ORDER BY first_at,idx) AS previous_at FROM recommendation_publications
        )
        SELECT cc.id,cc.creator_notes,${catalogGenreSql} AS genre,h.idx,h.author_id,h.first_at,h.previous_at
        FROM history h JOIN character_card_catalog cc ON cc.id=h.card_id
        LEFT JOIN card_discovery cd ON cd.card_id=cc.id WHERE cc.review_status='approved'`
        )
        .all();
    const byId = new Map(),
        byIndex = new Map();
    for (const row of rows) {
        const age = now - row.first_at,
            edit = weeks.get(row.id);
        const updated = age >= 7 * DAY && edit?.latest > now - 7 * DAY;
        const card = {
            id: row.id,
            index: row.idx,
            author: row.author_id || row.id,
            tags: terms(row),
            new: age >= 0 && age < 7 * DAY,
            old: age >= 30 * DAY,
            updated,
            maintained: updated && edit.weeks.size >= 2,
            returning:
                age >= 0 &&
                age < 7 * DAY &&
                row.author_id &&
                row.previous_at &&
                row.first_at - row.previous_at >= 60 * DAY,
            hot: hot.has(row.id),
            views: impressions.get(row.idx) || 0
        };
        byId.set(card.id, card);
        byIndex.set(card.index, card);
    }
    return { byId, byIndex };
}

function shuffle(seed, key) {
    return createHash('sha256')
        .update(seed + ':' + key)
        .digest()
        .readUInt32BE();
}

// Runs in a read-only worker. All users share the catalog, each tab supplies its own brief interest history.
function createRanker(db) {
    let catalog, generation;
    function prepare({ sql, params, seed, revision, heat, history }) {
        const now = Math.floor(Date.now() / 1000);
        const next = revision + ':' + Math.floor(now / 60);
        if (generation !== next) {
            catalog = loadCatalog(db, heat, now);
            generation = next;
        }
        const weights = new Map();
        for (const i of new Set(history.opened)) {
            for (const t of catalog.byIndex.get(i)?.tags || []) weights.set(t, (weights.get(t) || 0) + 1);
        }
        const seen = Buffer.from(history.seen, 'base64url'),
            last = new Set(history.last);
        const candidates = [],
            frequency = new Map(),
            authors = new Map();
        for (const { id } of db.prepare(sql).all(...params)) {
            const card = catalog.byId.get(id);
            if (!card) continue;
            for (const t of card.tags) frequency.set(t, (frequency.get(t) || 0) + 1);
            if (!authors.has(card.author))
                authors.set(card.author, { views: 0, shuffle: shuffle(seed, 'author:' + card.author) });
            authors.get(card.author).views += card.views;
            candidates.push(card);
        }
        const tiers = [[], [], []];
        for (const card of candidates) {
            let interest = 0;
            for (const t of card.tags)
                if (weights.get(t) >= 2 && frequency.get(t) < candidates.length * 0.75)
                    interest += Math.min(weights.get(t), 5);
            const author = authors.get(card.author);
            const byte = seen[Math.floor(card.index / 8) - (history.base || 0)];
            const previouslySeen = (byte & (1 << (card.index % 8))) !== 0;
            const tier = last.has(card.index) ? 2 : previouslySeen ? 1 : 0;
            tiers[tier].push({
                ...card,
                interest,
                shuffle: shuffle(seed, card.id),
                authorViews: author.views,
                authorShuffle: author.shuffle
            });
        }
        function* batches() {
            for (const tier of tiers) if (tier.length) yield* rankTier(tier);
        }
        return { batches: batches(), rows: [], total: candidates.length, minute: Math.floor(now / 60) };
    }

    // Each seed stays on the same worker. Reuse its original candidates and cursors on later pages.
    const decks = new Map();
    return request => {
        const { key, offset = 0, limit } = request;
        let deck = decks.get(key);
        if (!deck || (offset === 0 && deck.minute !== Math.floor(Date.now() / 60000))) {
            deck = prepare(request);
        }
        if (key) {
            decks.delete(key);
            if (decks.size >= 8) decks.delete(decks.keys().next().value);
            decks.set(key, deck);
        }
        const end = limit == null ? deck.total : Math.min(offset + limit, deck.total);
        while (deck.rows.length < end) deck.rows.push(...deck.batches.next().value);
        if (deck.rows.length === deck.total) deck.batches = null;
        if (!key) return deck.rows;
        return { rows: deck.rows.slice(offset, end), total: deck.total };
    };
}
module.exports = { initialize, approve, replace, createRanker };
