// Usage: node scripts/prepare-discovery-preview.js catalog.json weekly-ids.json output.json [verified-edits.json]
// Inputs are the forum's public approved-card list, weekly ranking and optional dated release notes from the card or its author on the forum.
const fs = require('node:fs');
const [catalogFile, weeklyFile, outputFile, notesFile] = process.argv.slice(2);
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const catalog = read(catalogFile);
const weekly = read(weeklyFile).slice(0, 48);
const notes = notesFile ? read(notesFile) : {};
const now = Date.now(),
    day = 86400000;
const week = (timestamp) => Math.floor((timestamp + 8 * 3600000 + 3 * day) / (7 * day)); // Monday, UTC+8.
const cards = {},
    authors = new Map();
for (const row of catalog) {
    if (row.review_status !== 'approved') continue;
    const created = Date.parse(row.created_at),
        reviewed = Date.parse(row.reviewed_at);
    const replaced = Date.parse(row.latest_rank_at);
    // When a replacement obscures the first approval, creation is the historical approximation.
    const published =
        reviewed >= created && !(replaced > created) && !(Date.parse(row.updated_at) > created)
            ? reviewed
            : created;
    const edits = (notes[row.id] || []).map((note) => Date.parse(note.date));
    if (replaced > created) edits.push(replaced);
    const dates = edits.filter((t) => t > published && t <= now && t > now - 28 * day);
    const updated = published <= now - 7 * day && dates.some((t) => t >= now - 7 * day);
    const uid = row.uploader_user_id;
    cards[row.id] = {
        author: uid,
        published,
        new: published >= now - 7 * day,
        old: published <= now - 30 * day,
        updated,
        maintained: updated && new Set(dates.map(week)).size >= 2,
        returning: false,
        hot: weekly.indexOf(row.id) + 1
    };
    if (uid) {
        if (!authors.has(uid)) authors.set(uid, []);
        authors.get(uid).push(row.id);
    }
}
for (const ids of authors.values()) {
    ids.sort((a, b) => cards[a].published - cards[b].published || a.localeCompare(b));
    for (let i = 1; i < ids.length; i++) {
        const row = cards[ids[i]];
        row.returning = row.new && row.published - cards[ids[i - 1]].published >= 60 * day;
    }
}
fs.writeFileSync(outputFile, JSON.stringify({ asOf: new Date(now).toISOString(), cards }));
console.log(
    Object.fromEntries(
        ['new', 'old', 'updated', 'maintained', 'returning', 'hot'].map((k) => [
            k,
            Object.values(cards).filter((row) => row[k]).length
        ])
    )
);
