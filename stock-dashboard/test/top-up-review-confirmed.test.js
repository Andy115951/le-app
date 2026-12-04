const assert = require("node:assert/strict");
const test = require("node:test");
const { auditReviewContinuation } = require("../lib/top-up-review-confirmed");

const day = (i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10);
const market = Array.from({ length: 32 }, (_, i) => ({ date: day(i), adjustedClose: 100 }));
const protocol = { reservePercent: 50, budgetCents: 400, waitSessions: 22, purchaseFeeBps: 0 };
const rows = Array.from({ length: 23 }, (_, i) => ({ date: day(i + 3), priorCloseDate: day(i + 2),
  nav: [100, 80, 120][i] ?? 100, headroom: 400, minOrderCents: 100, bucket: i < 2 ? "drop" : "neither" }));
const run = (days, drop = true) => auditReviewContinuation(days, market, [{
  index: 0, markDate: days.at(-1).date, episode: day(0), date: day(3), status: "priced", drop,
  edges: { oneAfterDrop: drop ? 12.5 : 0 }
}], protocol);

test("a later confirmed crash can extend only an existing wait and is scored on the same terminal date", () => {
  const { all, lots } = run(rows);
  const [lot] = lots;
  assert.equal(lot.extend, true);
  assert.equal(lot.anyExecutionChange, true);
  assert.equal(lot.markDate, day(25));
  assert.equal(lot.oneAfterDropPercent, 12.5);
  assert.ok(Math.abs(lot.confirmedContinuationPercent - (-100 / 12)) < 1e-8);
  assert.equal(all.conditionalMinusBlindPoints, 0);
  assert.equal(all.perfectEligibleExtensionUpperPoints, 0);
  const noInitial = run(rows, false).lots[0];
  assert.equal(noInitial.extend, false);
  assert.equal(noInitial.confirmedContinuationPercent, 0);
});

test("a repeated or skipped US close is not a second decision signal", () => {
  const stale = rows.map((row, i) => i === 1 ? { ...row, priorCloseDate: rows[0].priorCloseDate } : row);
  const holiday = rows.map((row, i) => i ? { ...row, date: day(i + 4), priorCloseDate: day(i + 3) } : row);
  for (const days of [stale, holiday]) {
    const { all, lots } = run(days);
    assert.equal(lots[0].extend, false);
    assert.equal(all.repeatedOrSkippedUsClose, 1);
    assert.equal(lots[0].confirmedContinuationPercent, 12.5);
  }
  const future = rows.map((row, i) => i === 1 ? { ...row, priorCloseDate: row.date } : row);
  assert.throws(() => run(future), /strictly before/);
});

test("do not use incomplete deployment to evaluate the two-day wait", () => {
  const quota = rows.map((row, i) => ({ ...row, headroom: [400, 200][i] ?? 0 }));
  const result = run(quota);
  assert.equal(result.excludedForUnequalDeployment, 1);
  assert.equal(result.all.meanConditionalPercent, null);
});
