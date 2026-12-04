const assert = require("node:assert/strict");
const { test } = require("node:test");
const { assignDurations, auditDurationSelection, compareIncrement, earlierCathayBlocks } = require("../lib/top-up-five-day-duration-selection");

test("both earlier blocks have all months and fully settle before the next evaluation starts", () => {
  const months = [2016, 2020].flatMap((year) => Array.from({ length: 46 }, (_, i) =>
    ({ start: new Date(Date.UTC(year, i, 1)).toISOString().slice(0, 10), markIndex: i + (year === 2016 ? 0 : 46) })));
  const rows = months.map(({ start }) => ({ date: start }));
  assert.deepEqual(earlierCathayBlocks(months, rows, "2024-04-02").map((block) => block.length), [46, 46]);
  assert.throws(() => earlierCathayBlocks(months.slice(1), rows, "2024-04-02"), /46-month/);
  rows[45].date = "2020-01-01";
  assert.throws(() => earlierCathayBlocks(months, rows, "2024-04-02"), /nonoverlapping settlement/);
});

const row = (first, second) => new Map([[1, { delta: first[0], centDays: first[1] }], [2, { delta: second[0], centDays: second[1] }]]);

test("exact assignment counts, means and limits match a brute-force duration control", () => {
  const input = [row([1, 10], [3, 25]), row([2, 11], [0, 31]), row([-1, 9], [5, 20])];
  const actual = [1, 2, 1];
  assert.deepEqual(assignDurations(input, actual), { status: "exact", assignments: "3", mean: 4, low: 0, high: 8 });
  assert.deepEqual(assignDurations(input, actual, { matchCashDelay: true }),
    { status: "exact", assignments: "1", mean: 0, low: 0, high: 0 });
  assert.deepEqual(assignDurations(input, actual, { stateLimit: 1 }), { status: "complexity_limit" });
});

test("price the full principal and refuse a cap scenario coupling alternative paths across funding dates", () => {
  const rows = [1, 2, 1, 0.5, 1, 2, 1, 1, 2, 1].map((nav, index) => ({ index, nav, headroom: 1000 }));
  const config = { rows, deposits: [rows[0], rows[4]], endIndex: 9, budgetCents: 1000, releases: [1, 2],
    protocol: { reservePercent: 50, purchaseFeeBps: 0 } };
  const result = auditDurationSelection(config);
  assert.equal(result.status, "priced");
  assert.equal(result.durationAndCashDelay.assignments, "2");
  assert.ok(Math.abs(result.observedPercent - result.durationAndCashDelay.minPercent) < 1e-9);
  const limited = rows.map((r) => ({ ...r, headroom: r.index < 4 ? 250 : 1000 }));
  assert.equal(auditDurationSelection({ ...config, rows: limited, releases: [1, 4] }).status, "nonseparable_duration_assignments");
});

test("a paired advantage decomposes into the blind-control change and the remaining selection difference", () => {
  const result = compareIncrement({ price: { observedPercent: 0.1, durationAndCashDelay: { meanPercent: 0.3 } },
    withRelative: { observedPercent: 0.15, durationAndCashDelay: { meanPercent: 0.2 } } });
  assert.ok(Math.abs(result.observedPoints - 0.05) < 1e-9);
  assert.ok(Math.abs(result.durationMixPoints + 0.10) < 1e-9);
  assert.ok(Math.abs(result.residualSelectionPoints - 0.15) < 1e-9);
});
