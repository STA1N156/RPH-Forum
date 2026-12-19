const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

test('legacy revisions retain their data and stable versions with a covering summary lookup', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-revision-summary-'));
    const db = new Database(path.join(dir, 'forum.db'));
    t.after(() => {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    function boot() {
        execFileSync(process.execPath, ['-e', `
            const { db, initDatabase } = require('./database');
            initDatabase();
            db.close();
        `], {
            cwd: path.join(__dirname, '..'),
            env: { DATA_DIR: dir, NODE_PATH: process.env.NODE_PATH || '', ADMIN_PASSWORD: 'migration-fixture' }
        });
    }
    const hasVersion = () => db.pragma('table_info(card_revisions)').some(c => c.name === 'revision_version');
    const hasIndex = () => db.pragma('index_list(card_revisions)').some(i => i.name === 'idx_card_revisions_summary');
    const revisions = () => db.prepare('SELECT * FROM card_revisions ORDER BY card_id').all();

    // Start from the real schema, then reproduce the pre-version WITHOUT ROWID table.
    boot();
    db.exec(`
        DROP INDEX IF EXISTS idx_card_revisions_summary;
        ALTER TABLE card_revisions DROP COLUMN revision_version;
        INSERT INTO character_cards (id, name, review_status) VALUES
            ('a', '原作甲', 'approved'), ('b', '原作乙', 'approved');
        INSERT INTO card_revisions (card_id, name, description, creator_notes, data, detail_preview,
            file_changed, status, rejection_reason, submitted_at, reviewed_at) VALUES
            ('a', '修改甲', '简介甲', '#探索', '{"draft":"a"}', '{"preview":"a"}',
             1, 'pending', NULL, '2026-12-01 01:02:03', NULL),
            ('b', '修改乙', '简介乙', '#纯爱', '{"draft":"b"}', '{"preview":"b"}',
             0, 'rejected', '请补充开场白', '2026-12-02 01:02:03', '2026-12-03 04:05:06');
    `);
    assert.equal(hasVersion(), false);
    assert.equal(hasIndex(), false);
    const legacy = revisions();

    boot();
    assert.ok(hasVersion());
    assert.ok(hasIndex());
    const migrated = revisions();
    assert.deepEqual(migrated.map(({ revision_version, ...row }) => row), legacy);
    for (const row of migrated) assert.match(row.revision_version, /^[0-9a-f]{32}$/);
    assert.notEqual(migrated[0].revision_version, migrated[1].revision_version);

    boot();
    assert.ok(hasIndex());
    assert.deepEqual(revisions(), migrated);

    // Explain the server's exact SELECT without starting a listener or copying the query into the test.
    const source = fs.readFileSync(require.resolve('../server'), 'utf8');
    const method = source.match(/^function listCardRevisions\b[\s\S]*?^}/m)?.[0];
    const sql = method?.match(/db\.prepare\(\s*`([^`]+)`\s*\)/)?.[1];
    assert.ok(sql, 'expected the prepared listCardRevisions query');
    assert.match(sql, /\bINDEXED\s+BY\s+idx_card_revisions_summary\b/i);
    const ids = JSON.stringify(['b', 'a']);
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(ids).map(r => r.detail).join('\n');
    assert.match(plan, /\bUSING COVERING INDEX idx_card_revisions_summary\b/);

    const summaries = db.prepare(sql).all(ids).sort((a, b) => a.card_id.localeCompare(b.card_id));
    assert.deepEqual(summaries, migrated.map(({ card_id, revision_version, name, description, creator_notes,
        file_changed, status, rejection_reason, submitted_at, reviewed_at }) => ({
        card_id, revision_version, name, description, creator_notes,
        file_changed, status, rejection_reason, submitted_at, reviewed_at
    })));
});
