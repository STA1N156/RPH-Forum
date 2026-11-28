// Local preview: the approved-card snapshot supplies publication and revision history.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');

const slots = [
    'old',
    'new',
    'interest',
    'updated',
    'old',
    'hot',
    'returning',
    'interest',
    'new',
    'maintained',
    'old',
    'explore'
];
// Reserve limited candidates before cards eligible for almost every slot (old or exploration).
const reservationOrder = ['returning', 'maintained', 'updated', 'new', 'interest', 'hot', 'old', 'explore'];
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

function rankTier(rows, output) {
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
                if (slots[i] === source) group[i] = take(source, authors, false);
            }
        }
        for (let i = 0; i < slots.length; i++) {
            if (group[i]) continue;
            const fallback =
                {
                    maintained: 'updated',
                    updated: 'maintained',
                    returning: 'old',
                    new: 'old',
                    interest: i === 2 ? 'old' : 'explore'
                }[slots[i]] || 'explore';
            group[i] =
                take(fallback, authors, false) ||
                take('explore', authors, false) ||
                take(slots[i], authors, true) ||
                take('explore', authors, true);
        }
        output.push(...group.filter(Boolean));
    }
}

module.exports = function createDiscoveryPreview(filename) {
    const { asOf, cards } = JSON.parse(readFileSync(filename, 'utf8'));
    const indices = Object.keys(cards).sort();
    const version = createHash('sha256').update(asOf).digest('hex').slice(0, 12);
    const impressions = new Map(),
        decks = new Map();
    indices.forEach((id, index) => {
        cards[id].index = index;
    });
    function terms(row) {
        const tags = (row.creator_notes || '').match(/#[^#\s]+/g) || [];
        return new Set(
            [row.genre, ...tags.map((tag) => tag.slice(1))].filter(
                (t) => t && !['R18', 'NSFW', '肉卡', '成人向'].includes(t.toUpperCase())
            )
        );
    }
    return {
        version,
        publicIds: JSON.stringify(indices),
        record(indicesShown) {
            for (const index of new Set(indicesShown)) {
                if (!Number.isInteger(index) || index < 0 || index >= indices.length) continue;
                const id = indices[index];
                impressions.set(id, (impressions.get(id) || 0) + 1);
            }
        },
        async deck(key, seed, query, load, readSignals) {
            if (decks.has(key)) return decks.get(key);
            const build = async () => {
                const history = query.rv === version;
                const maxBytes = Math.ceil(indices.length / 8);
                const seen = Buffer.from(
                    history ? String(query.seen || '').slice(0, Math.ceil(maxBytes / 3) * 4) : '',
                    'base64url'
                );
                const last = new Set(
                    history && query.last ? String(query.last).split('.').slice(-100).map(Number) : []
                );
                const opened =
                    history && query.opened
                        ? String(query.opened)
                              .split('.')
                              .slice(-30)
                              .map(Number)
                              .filter((i) => Number.isInteger(i) && indices[i])
                              .map((i) => indices[i])
                        : [];
                const [rows, samples] = await Promise.all([
                    load(),
                    opened.length ? readSignals([...new Set(opened)]) : []
                ]);
                const weights = new Map(),
                    byId = new Map(samples.map((r) => [r.id, terms(r)]));
                for (const id of opened)
                    for (const term of byId.get(id) || []) weights.set(term, (weights.get(term) || 0) + 1);
                const frequency = new Map();
                const candidates = rows
                    .filter((r) => cards[r.id])
                    .map((r) => {
                        const c = cards[r.id],
                            tags = terms(r);
                        for (const t of tags) frequency.set(t, (frequency.get(t) || 0) + 1);
                        return {
                            ...c,
                            id: r.id,
                            author: c.author || r.id,
                            tags,
                            views: impressions.get(r.id) || 0,
                            shuffle: createHash('sha256')
                                .update(seed + ':' + r.id)
                                .digest()
                                .readUInt32BE()
                        };
                    });
                const authorViews = new Map(),
                    authorShuffle = new Map();
                for (const r of candidates)
                    authorViews.set(r.author, (authorViews.get(r.author) || 0) + r.views);
                const tiers = [[], [], []];
                for (const r of candidates) {
                    r.authorViews = authorViews.get(r.author);
                    if (!authorShuffle.has(r.author))
                        authorShuffle.set(
                            r.author,
                            createHash('sha256')
                                .update(seed + ':author:' + r.author)
                                .digest()
                                .readUInt32BE()
                        );
                    r.authorShuffle = authorShuffle.get(r.author);
                    r.interest = 0;
                    for (const t of r.tags)
                        if (weights.get(t) >= 2 && frequency.get(t) < candidates.length * 0.75)
                            r.interest += Math.min(weights.get(t), 5);
                    const wasSeen = seen[r.index >> 3] & (1 << (r.index % 8));
                    tiers[last.has(r.index) ? 2 : wasSeen ? 1 : 0].push(r);
                }
                const result = [];
                for (const tier of tiers) if (tier.length) rankTier(tier, result);
                return result;
            };
            const pending = build();
            decks.set(key, pending);
            if (decks.size > 64) decks.delete(decks.keys().next().value);
            try {
                return await pending;
            } catch (err) {
                decks.delete(key);
                throw err;
            }
        }
    };
};
