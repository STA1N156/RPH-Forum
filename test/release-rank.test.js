const test = require('node:test');
const assert = require('node:assert/strict');
const { shouldAdvanceRelease, parseTime } = require('../release-rank');

const hour = 3600 * 1000;
const now = Date.parse('2026-12-01T12:00:00Z');
const base = { requested: true, previousHash: 'old', nextHash: 'new', createdAt: '2026-11-20T00:00:00Z', now, hours: 24 };

test('a changed file moves the card up once the cooldown has passed', () => {
    assert.equal(shouldAdvanceRelease({ ...base, latestRankAt: new Date(now - 25 * hour).toISOString() }), true);
});

test('repeated uploads inside the cooldown keep the card where it was', () => {
    assert.equal(shouldAdvanceRelease({ ...base, latestRankAt: new Date(now - 3 * hour).toISOString() }), false);
});

test('an unchanged file or a listing edit never moves the card', () => {
    assert.equal(shouldAdvanceRelease({ ...base, nextHash: 'old', latestRankAt: '2026-11-01T00:00:00Z' }), false);
    assert.equal(shouldAdvanceRelease({ ...base, requested: false, latestRankAt: '2026-11-01T00:00:00Z' }), false);
    assert.equal(shouldAdvanceRelease({ ...base, nextHash: null, latestRankAt: '2026-11-01T00:00:00Z' }), false);
});

test('the first release also waits a cooldown after publishing', () => {
    const created = new Date(now - 2 * hour).toISOString();
    assert.equal(shouldAdvanceRelease({ ...base, createdAt: created, latestRankAt: created }), false);
    const older = new Date(now - 30 * hour).toISOString();
    assert.equal(shouldAdvanceRelease({ ...base, createdAt: older, latestRankAt: older }), true);
});

test('SQLite timestamps without an offset are read as UTC', () => {
    assert.equal(parseTime('2026-11-02 20:00:00'), Date.parse('2026-11-02T20:00:00Z'));
    assert.equal(shouldAdvanceRelease({ ...base, latestRankAt: '2026-12-01 11:00:00' }), false);
});
