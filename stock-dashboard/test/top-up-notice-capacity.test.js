const test = require("node:test");
const assert = require("node:assert/strict");
const { auditNoticeCapacity, noticeDays, waitLag } = require("../lib/top-up-notice-capacity");
const terms = require("../research-protocols/guangfa-a-announced-terms-2026.json");

test("the new capacity applies on the effective date rather than the publication date", () => {
  const from = "2030-01-01", through = "2030-01-05";
  const limits = [
    { effective: from, published: from, limitCents: 600 },
    { effective: "2030-01-04", published: "2030-01-02", limitCents: 0 }
  ];
  const rows = [1, 2, 3, 4, 5].map((n) => ({ date: "2030-01-0" + n, nav: 1 }));
  assert.deepEqual(noticeDays(rows, { from, through, limits }).map(({ noticeCap }) => noticeCap), [600, 600, 600, 0, 0]);
  assert.throws(() => noticeDays(rows.slice(1), { from, through, limits }), /snapshot endpoint/);
  assert.throws(() => noticeDays(rows, { from, through, limits: [limits[0], { ...limits[1], published: through }] }),
    /dated subscription notices/);
});

test("a paused valuation cannot trigger a waiting tail or advance its application deadline", () => {
  const closed = { canApply: false, depth: 25 };
  const open = { canApply: true, depth: 0 };
  const plan = [open, closed, open, closed, ...Array(21).fill(open)];
  assert.equal(waitLag(plan, 0, 10), 24);
  assert.equal(waitLag([open, closed, closed], 0, 10), 3);
  assert.equal(waitLag([closed, { ...open, depth: 12 }], 0, 10), 1);
});

test("unmatched principal cannot masquerade as a gain or loss even if two fills are identical", () => {
  const start = Date.parse("2025-07-01");
  const n = 1 + (Date.parse(terms.through) - start) / 86400000;
  const market = Array.from({ length: n }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10), nav: 1, adjustedClose: 100
  }));
  const r = auditNoticeCapacity({ market, rows: market, terms });
  for (const { ordinaryPriority, capacityOnly } of Object.values(r.paydays)) {
    for (const [name, value] of Object.entries(ordinaryPriority.noticeLimits.strategies)) {
      assert.equal(value.pendingCents + value.investedCents, 12000);
      assert.equal(value.edgeVsOwnEarliestPercent, null, "policy " + name);
      assert.ok(value.fills.every(({ date }) => date < "2026-09-21" || (date >= "2026-10-13" && date < "2026-10-15")));
    }
    assert.equal(capacityOnly.valuationDays.strategies[0].edgeVsOwnEarliestPercent, 0);
    assert.ok(ordinaryPriority.noticeLimits.ordinaryPendingCents > 0);
  }
});
