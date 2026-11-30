const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

test('legacy cards keep their original or resubmission week and settle only once', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forum-slot-migration-'));
    const db = new Database(path.join(dir, 'forum.db'));
    t.after(() => {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    function boot() {
        execFileSync(process.execPath, ['-e', `
            const { db, initDatabase } = require('./database');
            initDatabase();
            require('./recommendations').initialize(db);
        `], { cwd: path.join(__dirname, '..'), env: { DATA_DIR: dir, ADMIN_PASSWORD: 'migration-fixture' } });
    }
    boot();
    // Retain the previous release's real schema and indexes, without the new ledger.
    db.exec('DROP TRIGGER release_pending_card_slot; DROP TABLE card_publication_slots');
    const author = db.prepare("INSERT INTO users(username,password_hash) VALUES ('author','fixture')").run().lastInsertRowid;
    const reviewer = db.prepare("INSERT INTO users(username,password_hash) VALUES ('reviewer','fixture')").run().lastInsertRowid;
    const day = 86400;
    const first = Math.floor(Date.now() / 1000) - 10 * day;
    const retry = first + 8 * day;
    const legacy = db.prepare('INSERT INTO card_submissions(card_id,user_id,submitted_at) VALUES (?,?,?)');
    const card = db.prepare(`INSERT INTO character_cards(id,name,uploader_user_id,review_status,created_at,updated_at)
        VALUES (?, ?, ?, ?, datetime(?, 'unixepoch'), datetime(?, 'unixepoch'))`);
    const event = db.prepare(`INSERT INTO operation_logs(target_type,target_id,action,user_type,user_id,created_at)
        VALUES ('card', ?, ?, 'user', ?, datetime(?, 'unixepoch'))`);
    function record(id, action, at) {
        event.run(id, action, action.startsWith('moderator_') ? reviewer : author, at);
    }

    for (const [id, status] of [
        ['waiting', 'pending'], ['rejected', 'rejected'], ['deleted-draft', null],
        ['retry', 'pending'], ['published-again', 'pending'], ['deleted-published', null]
    ]) {
        if (id === 'deleted-published') record(id, 'upload_pending', first);
        else legacy.run(id, author, first);
        if (status) card.run(id, id, author, status, first, retry + 4);
    }
    record('rejected', 'moderator_reject_card', first + 1);
    for (const id of ['retry', 'published-again', 'deleted-published']) {
        record(id, 'moderator_reject_card', first + 1);
        record(id, 'edit', retry);
        record(id, 'edit', retry + 1);
    }
    for (const id of ['published-again', 'deleted-published']) {
        record(id, 'moderator_approve_card', retry + 2);
        record(id, 'edit', retry + 3);
        record(id, 'moderator_reject_card', retry + 4);
        record(id, 'edit', retry + 5);
    }
    // The recommendation index survives deletion but does not establish when its author submitted.
    db.prepare('INSERT INTO recommendation_publications(card_id,author_id,first_at) VALUES (?,?,?)')
        .run('undated-publication', author, retry);

    const slots = () => db.prepare('SELECT card_id,user_id,reserved_at,approved FROM card_publication_slots ORDER BY card_id').raw().all();
    const expected = [
        ['deleted-published', author, retry, 1],
        ['published-again', author, retry, 1],
        ['retry', author, retry, 0],
        ['undated-publication', author, null, 1],
        ['waiting', author, first, 0]
    ];
    boot();
    assert.deepEqual(slots(), expected);
    boot();
    assert.deepEqual(slots(), expected);
});
