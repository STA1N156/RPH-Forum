/* When re-uploading a card file moves the card up 「最近更新」 (latest_rank_at).
 *
 * A replacement only counts as a release when the file really changed and the card has not
 * moved up within the cooldown (counted from its last release, or from publishing if it has
 * never been released). The file itself is always saved; only the ranking timestamp waits.
 * This stops repeated small re-uploads from keeping a card at the top of the timeline. */
const DEFAULT_COOLDOWN_HOURS = 24;

function cooldownHours() {
    const value = Number(process.env.RELEASE_BUMP_COOLDOWN_HOURS);
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_COOLDOWN_HOURS;
}

// Older SQLite rows store CURRENT_TIMESTAMP (UTC) without an offset.
function parseTime(value) {
    if (value == null || value === '') return NaN;
    const text = String(value);
    if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(text)) return Date.parse(text.replace(' ', 'T') + 'Z');
    return Date.parse(text);
}

function shouldAdvanceRelease({ requested, previousHash, nextHash, createdAt, latestRankAt, now = Date.now(), hours = cooldownHours() }) {
    if (!requested || !nextHash || nextHash === previousHash) return false;
    const marks = [parseTime(createdAt), parseTime(latestRankAt)].filter(Number.isFinite);
    if (!marks.length) return true;
    return now - Math.max(...marks) >= hours * 3600 * 1000;
}

module.exports = { shouldAdvanceRelease, parseTime, DEFAULT_COOLDOWN_HOURS };
