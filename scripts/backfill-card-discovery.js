// Run manually with the forum's DATA_DIR and Node runtime.
// An interrupted run resumes by skipping cards with an existing discovery row.
const fs = require('node:fs');
const path = require('node:path');
const { computeCardDiscovery } = require('../discovery-classifier');

const directory = process.env.DATA_DIR || path.resolve(__dirname, '../data');
if (!fs.existsSync(path.join(directory, 'forum.db'))) {
    throw new Error(`找不到广场数据库：${path.join(directory, 'forum.db')}`);
}

const { db, ensureCardDiscoverySchema } = require('../database');

function backfill() {
    const missing = `cc.review_status = 'approved'
        AND NOT EXISTS (SELECT 1 FROM card_discovery cd WHERE cd.card_id = cc.id)`;
    ensureCardDiscoverySchema();
    const nextIds = db.prepare(`SELECT cc.id FROM character_cards cc
        WHERE ${missing} AND cc.id > ? ORDER BY cc.id LIMIT 24`);
    const source = db.prepare(`SELECT cc.name, cc.description, cc.creator_notes, cc.data, cc.updated_at, cc.data_hash
        FROM character_cards cc WHERE cc.id = ? AND ${missing}`);
    // Calculate outside the write lock. A concurrent edit either writes its own
    // discovery row in the same transaction, or changes the version checked here.
    const save = db.prepare(`INSERT INTO card_discovery (card_id, genre, adult_chars, effective_chars)
        SELECT id, @genre, @adult_chars, @effective_chars FROM character_cards
        WHERE id = @id AND review_status = 'approved' AND updated_at IS @updated_at AND data_hash IS @data_hash
        ON CONFLICT(card_id) DO NOTHING`);
    const saveBatch = db.transaction(rows => {
        let count = 0;
        for (const row of rows) count += save.run(row).changes;
        return count;
    });

    let cursor = '';
    let written = 0;
    for (;;) {
        const batch = nextIds.all(cursor);
        if (!batch.length) break;
        const results = [];
        for (const { id } of batch) {
            const card = source.get(id);
            if (!card) continue;
            results.push({
                id, updated_at: card.updated_at, data_hash: card.data_hash,
                ...computeCardDiscovery(card.data, card.name, card.description, card.creator_notes)
            });
        }
        written += saveBatch.immediate(results);
        cursor = batch[batch.length - 1].id;
    }
    const { remaining } = db.prepare(`SELECT COUNT(*) AS remaining FROM character_cards cc WHERE ${missing}`).get();
    console.log(`已回填 ${written} 张，仍待回填 ${remaining} 张。`);
    if (remaining) process.exitCode = 1;
}

try {
    backfill();
} finally {
    db.close();
}
