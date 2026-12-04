const test = require("node:test");
const assert = require("node:assert/strict");
const { replayFundedDepthWhole, exactCutoffPatterns, studyFundedDepthStability, studyFundedDepthAccess,
  studyFundedDepthCeiling, studyFundedDepthNavBand, buildFundedDepthMenus } = require("../lib/qdii-funded-depth-whole");
const { scoreFundingSignalGaps } = require("../lib/qdii-funded-depth-signal-gap");
const { studyFundedDepthPhases } = require("../lib/qdii-funded-depth-phase-sensitivity");
const { studyFundedDepthMixTrainingSensitivity } = require("../lib/qdii-funded-depth-mix");

const path = (earliestUnits, candidateUnits) => ({ earliestUnits, candidateUnits });
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

function fixture({ restricted = false, freshReview = false, nextOrdinaryNav = 1, nextDeepNav = 1 } = {}) {
  const rows = Array.from({ length: 88 }, (_, i) => {
    const date = new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
    const headroom = !restricted ? 4000 : date === "2030-01-28" ? 2000 : date === "2030-02-28" ? 6000 : 0;
    const nav = date === "2030-01-28" ? 2 : date === "2030-01-29" ? nextDeepNav : date === "2030-03-01" ? nextOrdinaryNav : 1;
    return { date, nav, headroom, minOrderCents: 100 };
  });
  const market = [{ date: "2029-12-24", adjustedClose: 100 }, { date: "2029-12-28", adjustedClose: 84 },
    ...rows.map(({ date }) => ({ date,
      adjustedClose: freshReview && date === "2030-01-27" ? 80 : date < "2030-01-28" ? 84 : 86 }))];
  return { rows, market, protocol: { reservePercent: 50, purchaseFeeBps: 0 }, from: rows[0].date };
}
const replay = (options) => replayFundedDepthWhole(fixture(options));

test("Whole-sleeve stress reweights the earliest units after a cutoff miss and retains ordinary months", () => {
  const out = exactCutoffPatterns([{ nominal: "2030-01-28", timely: path(1, 2), late: path(3, 3.1) },
    { nominal: "2030-02-28", timely: path(100, 100) }]);
  assert.equal(out.paths, 2);
  closeTo(out.byExactMisses[0].edgePercent, 100 / 101);
  closeTo(out.byExactMisses[1].edgePercent, 10 / 103);
  assert.deepEqual(out.weakest.missedNominalDates, ["2030-01-28"]);
  assert.equal(out.firstNonpositiveMissCount, null);
});

test("The whole queue shifts half of only the qualifying receipt and falls back after a cutoff miss", () => {
  const out = replay();
  assert.equal(out.status, "verified_nonoverlapping_fills");
  assert.equal(out.fundingMonths, 2);
  assert.equal(out.allocatedPrincipalCents, 8000);
  assert.equal(out.qualifyingMonths, 1);
  assert.equal(out.changedOrderDays, 2);
  assert.equal(out.mark, "2030-03-27");
  closeTo(out.onTimeWholeSleevePercent, 100 * ((1000 + 2000 / 1.001 + 4000) / 6000 - 1));
  assert.equal(out.stress.byExactMisses[1].edgePercent, 0);
  assert.equal(out.stress.firstNonpositiveMissCount, 1);
});

test("A newly known 20% crossing does not use the quiet deep-drawdown wait", () => {
  const out = replay({ freshReview: true });
  assert.equal(out.qualifyingMonths, 0);
  assert.equal(out.changedOrderDays, 0);
  assert.equal(out.onTimeWholeSleevePercent, 0);
  assert.equal(out.stress.paths, 1);
});

test("Overlapping funding queues suppress the exact cutoff bound, not the matched on-time replay", () => {
  const out = replay({ restricted: true });
  assert.equal(out.status, "cross_receipt_queue_bound_unverified");
  assert.equal(out.fundingMonths, 2);
  assert.equal(out.qualifyingMonths, 1);
  assert.equal(out.onTimeWholeSleevePercent, 0);
  assert.equal(out.stress, undefined);
});

test("One missed cutoff decomposes access and policy effects even if the missed receipt would never wait", () => {
  const out = studyFundedDepthAccess(fixture({ nextOrdinaryNav: 2 }));
  const [deep, ordinary] = out.cases;
  assert.equal(deep.originallyEligible, true);
  assert.equal(ordinary.originallyEligible, false);
  closeTo(deep.accessPercent, 100 / 3);
  assert.equal(deep.policyPercent, 0);
  closeTo(ordinary.accessPercent, -100 / 3);
  closeTo(ordinary.policyPercent, out.onTimePolicyPercent);
  closeTo(ordinary.totalPercent, ordinary.accessPercent + ordinary.policyPercent);
  assert.equal(out.ordinary.accessLossExceedsAbsoluteOnTimePolicyEffect, 1);
  assert.equal(out.all.gainFromLaterAccess, 1);
});

test("One miss stops scoring that path when the common terminal principal cannot be invested", () => {
  const out = studyFundedDepthAccess(fixture({ restricted: true }));
  assert.equal(out.status, "matched_timely_principal");
  assert.equal(out.all.unmatched, 2);
  assert.equal(out.all.access.weakest, null);
  assert.ok(out.cases.every(({ totalPercent }) => totalPercent === null));
});

test("Only a signal gap falls back at the original opening; deliberate deferral pays for all actual shifted fills", () => {
  const lane = buildFundedDepthMenus(fixture({ nextOrdinaryNav: 2 }));
  const gaps = new Set(["2030-01-28"]);
  const setup = { gaps, choose: () => 2 };
  assert.deepEqual(lane.replaySignalGaps({ ...setup, defer: false }), { edgePercent: 0, changedOrderDays: 0 });
  const deferred = lane.replaySignalGaps({ ...setup, defer: true });
  assert.equal(deferred.changedOrderDays, 2);
  closeTo(deferred.edgePercent, 100 * ((4000 / 1.001 + 4000) / 6000 - 1));
  const output = scoreFundingSignalGaps({ index: lane, nav: lane }, { name: "fixed2", whenTrue: 2, whenFalse: 2 });
  assert.equal(output.singleGap.qualifying.deferAheadInAll, 1);
  assert.equal(output.singleGap.ordinary.deferBehindInAll, 1);
  assert.equal(output.singleGap.ordinary.byValuation.index.fallbackBelowEarliest, 0);
  assert.equal(output.singleGap.ordinary.byValuation.index.deferBelowEarliest, 1);
  assert.equal(output.byRound["2029-12-28"].fallback.nav.edgePercent, 0);
  assert.equal(scoreFundingSignalGaps({ index: lane }, { name: "fixed3", whenTrue: 3, whenFalse: 3 }).status,
    "rule_outside_verified_menu");
});

test("Monthly payday sensitivity compares only mature common months, with the same final NAV date and never a refit", () => {
  const left = fixture(), right = { ...left, from: "2030-01-05", rows: left.rows.slice(0, -1) };
  const rule = { name: "fixed2", gate: null, whenTrue: 2, whenFalse: 2 };
  const report = studyFundedDepthPhases({ left, right }, rule);
  assert.equal(report.status, "matched_funding_phase_sensitivity_not_independent_tests");
  assert.equal(report.mark, right.rows.at(-1).date);
  assert.equal(report.fundingMonths, 1);
  assert.equal(report.firstMonth, "2030-02");
  assert.equal(report.lastMonth, "2030-02");
  assert.deepEqual(report.phaseScores.map(({ payday }) => payday), Array.from({ length: 28 }, (_, i) => i + 1));
  assert.ok(report.phaseScores.every(({ worst }) => worst.atMostOneMiss.edgePercent === 0));
  assert.deepEqual(report.rule, rule);
  assert.equal(report.authorizesChange, false);
  assert.equal(studyFundedDepthPhases({ short: { ...left, rows: left.rows.slice(0, 15) } }, rule).status, "no_matched_inputs");
  assert.throws(() => buildFundedDepthMenus({ ...left, payday: 31 }), /payday/);
});

test("Round deletion rebuilds the training book without removing price history or changing the frozen later book", () => {
  const extended = fixture(), early = buildFundedDepthMenus({ ...extended, from: "2030-02-01" });
  const shift = ({ date, ...row }) => ({ date: String(Number(date.slice(0, 4)) + 1) + date.slice(4), ...row });
  const later = buildFundedDepthMenus({ ...extended, from: "2031-01-01", rows: extended.rows.map(shift), market: extended.market.map(shift) });
  const result = studyFundedDepthMixTrainingSensitivity(early, extended, { index: later }, "2031-01-01");
  assert.equal(result.status, "historical_training_round_sensitivity_not_fresh_evidence");
  assert.equal(result.books.original.months, 1);
  assert.equal(result.books.extended.months, 2);
  assert.deepEqual(result.books.extended.eligibleByRound, { "2029-12-28": 1 });
  assert.deepEqual(result.books["without_2029-12-28"].eligibleByRound, {});
  assert.equal(result.books["without_2029-12-28"].firstNominal, result.books.original.firstNominal);
  assert.ok(result.results.onTime.byTrainingSample.extended.later.edgePercent > 0);
  assert.deepEqual(result.results.onTime.joint.trained.weights, { earliest: 1 });
  assert.equal(result.results.onTime.joint.later.edgePercent, 0);
});

test("The historical ceiling picks the more favorable one-day fill and cannot wait after depth clears", () => {
  const out = studyFundedDepthCeiling(fixture({ nextDeepNav: 0.75 }));
  assert.equal(out.status, "verified_nonoverlapping_fills");
  assert.equal(out.exactOneMissPaths, 2);
  assert.equal(out.onTime.waits, 1);
  closeTo(out.onTime.edgePercent, 100 * ((1000 + 2000 / 0.75 / 1.001 + 4000) / 6000 - 1));
  assert.deepEqual(out.weakestSingleMiss, { missedNominal: "2030-01-28", edgePercent: 0, waits: 0 });
  assert.deepEqual(out.withoutRound, [{ episode: "2029-12-28", edgePercent: 0, waits: 0 }]);
});

test("The per-receipt ceiling is withheld if an action can only settle by borrowing the next receipt window", () => {
  const out = studyFundedDepthCeiling(fixture({ restricted: true }));
  assert.equal(out.status, "cross_receipt_queue_bound_unverified");
  assert.equal(out.onTime, undefined);
});

test("The NAV band recreates the unchanged ledger and will not score cutoffs with unmatched cash", () => {
  const inputs = fixture();
  const base = replayFundedDepthWhole(inputs);
  const out = studyFundedDepthNavBand(inputs);
  assert.equal(out.atMostOneMiss[0].edgePercent, 0);
  closeTo(out.onTime.worstByBand[0], base.onTimeWholeSleevePercent);
  assert.ok(out.onTime.worstByBand.at(-1) < out.onTime.worstByBand[0]);
  const backedUp = studyFundedDepthNavBand(fixture({ restricted: true }));
  assert.equal(backedUp.unmatchedScenarios, 2);
  assert.equal(backedUp.atMostOneMiss, null);
});

test("Rolling windows use 36 consecutive lots without refitting and round omission keeps all contributions", () => {
  const rows = [];
  for (const date = new Date("2030-01-01"); date.toISOString().slice(0, 10) <= "2033-03-27"; date.setUTCDate(date.getUTCDate() + 1)) {
    const day = date.toISOString().slice(0, 10);
    rows.push({ date: day, nav: day === "2030-01-28" ? 2 : day === "2033-02-28" ? 0.5 : 1, headroom: 4000 });
  }
  const market = [{ date: "2029-12-31", adjustedClose: 100 }, ...rows.map(({ date }) => ({ date,
    adjustedClose: date < "2030-01-28" || (date >= "2033-02-01" && date < "2033-02-28") ? 84 : 100 }))];
  const out = studyFundedDepthStability({ rows, market, protocol: { reservePercent: 50, purchaseFeeBps: 0 }, from: rows[0].date });
  assert.equal(out.fullFundingMonths, 38);
  assert.equal(out.distinctQualifyingRounds, 2);
  assert.equal(out.mark, "2033-03-27");
  assert.equal(out.rolling.windows, 3);
  assert.equal(out.rolling.noQualifyingReceipt, 1);
  assert.equal(out.rolling.unmatchedWithoutQualifying, 0);
  assert.deepEqual(out.rolling.onTime, { ahead: 1, tied: 0, behind: 1, unmatched: 0 });
  assert.deepEqual(out.rolling.atMostOneMiss, { ahead: 0, tied: 1, behind: 1, unmatched: 0 });
  assert.deepEqual(out.rolling.rows.map(({ firstReceipt, lastReceipt }) => [firstReceipt, lastReceipt]),
    [["2030-01-28", "2032-12-28"], ["2030-02-28", "2033-01-28"], ["2030-03-28", "2033-02-28"]]);
  closeTo(out.byOmittedRound[0].edgePercent, 100 * ((154000 - 4000 + 2000 / 1.001) / 154000 - 1));
  closeTo(out.byOmittedRound[1].edgePercent, 100 * ((154000 - 1000 + 2000 / 1.001) / 154000 - 1));
});
