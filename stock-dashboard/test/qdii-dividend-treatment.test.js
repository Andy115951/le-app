const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiDividendTreatment, cashDividendValuationRows, projectCashPrices } = require("../lib/qdii-dividend-treatment");

const approximate = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `expected ${a} close to ${b}`);

test("mark-specific valuation credits distributions only after purchase, including those on the valuation day", () => {
  const rows = [3, 2, 1.8, 2.4].map((unitNav, i) => ({ date: `2030-01-0${i + 1}`, unitNav }));
  const path = cashDividendValuationRows(rows, [
    { date: rows[1].date, cashPerUnit: 1 },
    { date: rows[3].date, cashPerUnit: 0.4 }
  ]);
  const atMid = projectCashPrices(path, path[2]);
  approximate(1 / atMid[0].nav, (1.8 + 1) / 3);
  approximate(1 / atMid[1].nav, 1.8 / 2);
  assert.equal(atMid[2].nav, 1);
  const atLast = projectCashPrices(path, path[3]);
  approximate(1 / atLast[0].nav, (2.4 + 1 + 0.4) / 3);
  approximate(1 / atLast[1].nav, (2.4 + 0.4) / 2);
  assert.equal(atLast[3].nav, 1);
});

function fixture(exIndex = 410, length = 800) {
  const market = Array.from({ length }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10),
    adjustedClose: i === 400 ? 77 : 100
  }));
  const rows = market.map(({ date }, i) => {
    const unitNav = i < exIndex ? 2 : i < 600 ? 1.5 : 2.4;
    return { date, unitNav, cumulativeNav: unitNav + (i < exIndex ? 0 : 0.5) };
  });
  const through = market.at(-1).date;
  const navBasis = { from: rows[0].date, through, rows, distributions: [{ date: rows[exIndex].date, cashPerUnit: 0.5 }] };
  return { market, navBasis, from: market[390].date, signalEnd: market[450].date, through,
    trancheCents: 4800, minOrderCents: 100, dealing: { calendarMode: "jointNavProxy", capMode: "unlimited" } };
}

test("a retained dividend does not fund a new order and differs from reinvestment as the fund subsequently rises", () => {
  const report = buildQdiiDividendTreatment(fixture());
  const halfYear = report.horizons[0].reviews[0].policies;
  const year = report.horizons[1].reviews[0].policies;
  assert.equal(report.horizons[1].scoredReviews, 1);
  approximate(halfYear.immediate.cashRetainedReturnPercent, 0);
  approximate(year.immediate.cashRetainedReturnPercent, 45);
  approximate(year.immediate.reinvestedReturnPercent, 60);
  approximate(year.fixedSplit.cashRetainedReturnPercent, 52.5);
  approximate(year.fixedSplit.reinvestedReturnPercent, 60);
  assert.equal(year.immediate.cashDividendValueCents, 1200);
  assert.equal(year.fixedSplit.cashDividendValueCents, 600);
  assert.equal(year.fixedDelay.cashDividendValueCents, 0);
  const summary = report.horizons[1].policies.fixedSplit;
  assert.equal(summary.episodeWeightedReinvestedDeltaPoints, 0);
  assert.equal(summary.episodeWeightedCashRetainedDeltaPoints, 7.5);
  assert.equal(summary.episodeWeightedCashRetainedValueEdgePercent, 5.172414);
});

test("ex-date orders can be excluded from both modes, and unknown quota does not create a scored return", () => {
  const input = fixture(401);
  const open = buildQdiiDividendTreatment(input).horizons[1].reviews[0];
  const excluded = buildQdiiDividendTreatment({ ...input, excludeExDateOrders: true }).horizons[1].reviews[0];
  assert.equal(open.policies.immediate.firstFillDate, input.market[401].date);
  assert.equal(excluded.policies.immediate.firstFillDate, input.market[402].date);
  assert.equal(open.policies.immediate.cashDividendValueCents, 0);
  const unknown = buildQdiiDividendTreatment({ ...input, dealing: { calendarMode: "jointNavProxy", capMode: "periods" } });
  assert.equal(unknown.horizons[1].scoredReviews, 0);
  assert.equal(unknown.horizons[1].skippedReviews, 1);
  assert.equal(unknown.horizons[1].policies.fixedSplit.episodeWeightedCashRetainedValueEdgePercent, null);
});

test("later marks accrue additional declared cash only for settled units and not for the cash sleeve", () => {
  const input = fixture(410, 2600);
  const rows = input.navBasis.rows;
  input.navBasis.distributions.push({ date: rows[1000].date, cashPerUnit: 0.4 });
  for (const [i, row] of rows.entries()) {
    if (i >= 1000) row.cumulativeNav += 0.4;
    if (i >= 1200) { row.unitNav += 1; row.cumulativeNav += 1; }
  }
  const year = buildQdiiDividendTreatment(input).horizons[1];
  const shares = year.reviews[0].observedFollowups;
  assert.deepEqual(shares.map((row) => row.days), [1095, 1825]);
  approximate(shares[0].policies.immediate.cashRetainedValue, (4800 / 2) * (3.4 + 0.4) + 1200);
  approximate(shares[0].policies.immediate.reinvestedValue, 7680 * (2.8 / 2.4) * (3.4 / 2.4));
  assert.equal(year.followupSummaries[1].policies.fixedSplit.reviews, 1);
  const scarce = buildQdiiDividendTreatment({ ...input, dealing: { ...input.dealing, capMode: "constant", limitCents: 0 } });
  assert.equal(scarce.horizons[1].followupSummaries[0].policies.fixedSplit.reviews, 0);
});
