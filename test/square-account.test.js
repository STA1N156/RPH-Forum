const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
function load(settings = {}) {
  const window = {};
  const localStorage = {
    getItem: (key) => JSON.stringify(settings[key] || []),
  };
  for (const file of ["square-collections.js", "square-discovery.js"]) {
    vm.runInNewContext(
      fs.readFileSync(path.join(__dirname, "../public", file), "utf8"),
      { window, localStorage, URLSearchParams },
    );
  }
  return window;
}
test("Block preferences affect samples, authors, tags and titles and go into server queries", () => {
  const { params, allows } = load({
    "plaza-blocked-authors-v1": [{ id: 81, username: "A" }],
    "plaza-blocked-tags-v1": ["#WIP", "肉卡", null],
    "plaza-blocked-titles-v1": ["Draft"],
  }).SquareDiscovery.rules();
  assert.equal(allows({ name: "me", tags: ["肉卡"] }), true);
  for (const card of [
    { is_r18: true },
    { tags: ["wip"] },
    { list_copy: { tags: ["＃Wip"] } },
    { name: "my DRAFT" },
    { uploader_user_id: 81 },
  ])
    assert.equal(allows(card), false);
  assert.equal(params.get("blocked_authors"), "[81]");
  assert.equal(params.get("blocked"), '["wip"]');
  assert.equal(params.get("blocked_titles"), '["draft"]');
});
test("Pagination retains unavailable and updated favorites and reads all following pages", async () => {
  const { SquareCollections } = load();
  const data = await SquareCollections.load(
    async (url) => {
      const q = new URL(url, "https://example.invalid").searchParams;
      if (q.has("page")) {
        const page = +q.get("page");
        return {
          items: Array.from({ length: page === 1 ? 20 : 5 }, (_, i) => ({
            id: i + (page - 1) * 20,
            name: i === 4 ? null : "N",
            has_update: i === 3,
          })),
          total: 25,
          pageSize: 20,
          page,
        };
      }
      assert.equal(q.get("exclude_r18"), "1");
      assert.equal(q.get("blocked_titles"), '["title"]');
      const offset = +q.get("offset");
      return Array.from({ length: Math.min(201 - offset, 100) }, (_, i) => ({
        id: i + offset,
        uploader_user_id: i + offset + 1,
      }));
    },
    { filters: { blocked_titles: ["title"] } },
  );
  assert.equal(data.savedIds.length, 25);
  assert.equal(data.followedIds.length, 201);
  assert.equal(data.favorites[24].available, false);
  assert.equal(data.favorites[23].has_update, true);
});
test("Seen request uses the opened revision and ignores unavailable favorites", async () => {
  const { SquareCollections } = load();
  const calls = [];
  const api = (path, data) => calls.push([path, data.reviewed_at]);
  for (const c of [
    { id: "a" },
    { id: "a", reviewed_at: "y", available: false },
    { id: "a", reviewed_at: "x" },
  ])
    await SquareCollections.markSeen(api, c);
  assert.deepEqual(calls, [["/api/user/favorites/a/seen", "x"]]);
});
test("A repeated full page stops pagination with a visible error", async () => {
  const { SquareCollections } = load();
  await assert.rejects(
    SquareCollections.loadFollowing(async () => Array(100).fill({ id: "a" })),
    /分页异常/,
  );
});
