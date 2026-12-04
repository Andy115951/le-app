const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiHoldingEdge, contrastPositions } = require("../lib/qdii-holding-edge");

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);

test("relative wealth equals the unit edge after both strategies finish buying, regardless of the positive NAV", () => {
  for (const nav of [0.55, 1.6, 17.8]) {
    const result = contrastPositions({ units: 83, cash: 0 }, { units: 100, cash: 0 }, nav);
    near(result.unitEdgePercent, -17);
    near(result.endValueEdgePercent, -17);
    assert.equal(result.breakevenNavMultipleIfNoMoreOrders, null);
  }
});

test("cash can change the winner if the mark changes and there are no more orders", () => {
  const candidate = { units: 40, cash: 200 }, baseline = { units: 100, cash: 50 };
  const result = contrastPositions(candidate, baseline, 2);
  assert.equal(result.unitEdgePercent, null);
  assert.equal(result.candidateLeadsAboveBreakeven, false);
  near(result.breakevenNavMultipleIfNoMoreOrders, 1.25);
  assert.ok(result.endValueEdgePercent > 0);
  near(contrastPositions(candidate, baseline, 2.5).endValueEdgePercent, 0);
  assert.ok(contrastPositions(candidate, baseline, 3).endValueEdgePercent < 0);
  assert.equal(contrastPositions(baseline, candidate, 2).candidateLeadsAboveBreakeven, true);
  assert.equal(contrastPositions(candidate, { units: 39, cash: 190 }, 2).breakevenNavMultipleIfNoMoreOrders, null);
});

const scenario = () => {
  const market = Array.from({ length: 2660 }, (_, i) => ({
    date: new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: i === 400 ? 75 : 100
  }));
  const nav = market.map(({ date }, i) => ({ date, nav: i <= 401 ? 1 : i < 850 ? 2 : 5 }));
  return { market, nav, from: market[399].date, signalEnd: market[490].date, through: market.at(-1).date,
    trancheCents: 25_000, minOrderCents: 250, purchaseFeeBps: 50,
    dealing: { calendarMode: "jointNavProxy", capMode: "unlimited" } };
};

test("historical NAV at 3/5 years verifies the one-year unit edge for the original identical budget", () => {
  const report = buildQdiiHoldingEdge(scenario());
  const [halfYear, year] = report.checkpoints.map(({ policies }) => policies.fixedSplit);
  assert.equal(year.fullyInvestedReviews, 1);
  assert.equal(year.fewerUnitsReviews, 1);
  near(halfYear.equalEpisodeMeanUnitEdgePercent, -25);
  near(year.equalEpisodeMeanUnitEdgePercent, -25);
  const [{ observedFollowups, contrast }] = year.reviews;
  assert.deepEqual(observedFollowups.map(({ days, endValueEdgePercent }) => [days, endValueEdgePercent]),
    [[1095, -25], [1825, -25]]);
  near(contrast.unitEdgePercent, -25);
});

test("unknown quota is excluded and incomplete fills are not projected as settled purchases", () => {
  const input = scenario();
  const missing = buildQdiiHoldingEdge({ ...input, dealing: { calendarMode: "jointNavProxy", capMode: "periods" } });
  assert.equal(missing.checkpoints[1].skippedUnknownQuota, 1);
  assert.equal(missing.checkpoints[1].policies.fixedSplit.pricedReviews, 0);
  const scarce = buildQdiiHoldingEdge({ ...input, dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 0 } });
  const policy = scarce.checkpoints[1].policies.fixedSplit;
  assert.equal(policy.reviewsWithResidualCash, 1);
  assert.equal(policy.equalEpisodeMeanUnitEdgePercent, null);
  assert.equal(policy.reviews[0].contrast.endValueEdgePercent, 0);
  assert.deepEqual(policy.reviews[0].observedFollowups, []);
});
