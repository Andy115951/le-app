const assert = require("node:assert/strict");
const test = require("node:test");
const { auditReviewRisk } = require("../lib/top-up-review-risk");
const { fillTrace } = require("../lib/top-up-burst-study");

const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
const date = (i) => new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10);
const days = (changes = []) => Array.from({ length: 23 }, (_, i) => ({
  i, date: date(i), nav: 100, minOrderCents: 100, headroom: 400, deposit: i === 0, ...changes[i]
}));
const review = (rows, drop = true) => {
  const worth = (lag) => fillTrace(rows, protocol.budgetCents, protocol, [lag]).markedFundCents;
  return { index: 0, date: date(0), markDate: date(22), episode: "2029-12-30", status: "priced",
    drop, edges: { oneAfterDrop: drop ? (worth(1) / worth(0) - 1) * 100 : 0 } };
};
const close = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-8);

test("mark remaining cash and acquired shares together so extra reserves scale the risk benefit only when fills change", () => {
  const plan = days([{}, { nav: 80 }]);
  const result = auditReviewRisk(plan, [review(plan)], protocol);
  const [row] = result.lots;
  close(row.earliestWorst5Percent, -20);
  close(row.earliestWorst22Percent, -20);
  for (const pct of [25, 50, 75]) {
    close(row.fractions[pct].terminalEdgePercent, pct / 4);
    close(row.fractions[pct].worst22ImprovementPoints, pct / 5);
    close(row.fractions[pct].extraCashDealingDays, pct / 100);
    assert.equal(result.triggeredOnly.fractions[pct].reviewsImprovedBoth22, 1);
  }
  assert.equal(auditReviewRisk(plan, [review(plan, false)], protocol).allReviews.fractions[50].changedFills, 0);
});

test("buying the tail at a rebound can increase later drawdown and reduce terminal units", () => {
  const plan = days([{}, { nav: 120 }, { nav: 70 }]);
  const { triggeredOnly } = auditReviewRisk(plan, [review(plan)], protocol);
  const split = triggeredOnly.fractions[50];
  close(split.terminalEdgePercent, -100 / 12);
  close(split.worst22ImprovementPoints, -70 / 12);
  assert.equal(split.reviewsWorsenedBoth22, 1);
  assert.equal(split.reviewsWorsenedWorst5, 1);
});

test("an existing queue may mask every reserve choice, or make the larger reserve unpriceable", () => {
  const masked = days([{ headroom: 100 }, { nav: 80 }]);
  const result = auditReviewRisk(masked, [review(masked)], protocol);
  assert.equal(result.triggeredOnly.fractions[75].changedFills, 0);

  const smallMinimum = days().map((row, i) => ({ ...row, minOrderCents: 200, headroom: [400, 200][i] ?? 0 }));
  const unmatched = auditReviewRisk(smallMinimum, [review(smallMinimum)], protocol);
  assert.equal(unmatched.excludedForUnequalDeployment, 1);
  assert.equal(unmatched.allReviews.fractions[25].terminalEdgePercent, null);
});
