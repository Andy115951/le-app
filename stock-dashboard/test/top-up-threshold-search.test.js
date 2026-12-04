const test = require("node:test");
const assert = require("node:assert/strict");
const { changedThresholds, prepareBlock, rotations, scoreOnLater } = require("../lib/top-up-threshold-search");
const { firstPullbackLag } = require("../lib/top-up-pullback-ladder");

test("breakpoint representatives cover every outcome of all 2001 grid thresholds", () => {
  const depths = [0.01 - 1e-9, 5.2, 2.8, 9.999999999, 20.01, ...Array(27).fill(1.23)];
  const arrivals = [0, 8];
  const changes = changedThresholds(depths, arrivals);
  const signature = (bp) => arrivals.map((i) => firstPullbackLag(depths, i, bp / 100));
  for (let bp = 0; bp <= 2000; bp++) {
    assert.deepEqual(signature(changes.findLast((x) => x <= bp)), signature(bp));
  }
  assert.ok(changes.length < 15);
});

test("equal fills are deduplicated and tied outcomes select earliest", () => {
  const start = Date.parse("2030-01-01");
  const rows = Array.from({ length: 128 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    nav: 1, headroom: Infinity, minOrderCents: 100
  }));
  const block = prepareBlock(rows, rows.map((_, i) => i % 3 === 1 ? 8 : 0), rows[0].date, rows.at(-1).date, 4000);
  const winners = block.select();
  assert.equal(winners.bestMean.thresholdBp, 0);
  assert.equal(winners.bestWorstPhase.thresholdBp, 0);
  assert.equal(winners.bestMean.meanPlannedTailWaitDays, 0);
  assert.ok(winners.distinctFilledSchedules > 1);
  assert.equal(block.price(750).meanEdgePercent, 0);
});

test("the later period is priced using only training thresholds and cannot overlap settlement", () => {
  const funded = { from: "2030-01-01", mark: "2034-11-01", months: 58 };
  const tested = { from: "2035-01-01", mark: "2039-11-01", months: 58, price: (bp) => ({ thresholdBp: bp }),
    select: () => { throw new Error("Test data must not choose a threshold"); } };
  const chosen = { bestMean: { thresholdBp: 88 }, bestWorstPhase: { thresholdBp: 0 } };
  const result = scoreOnLater(funded, tested, chosen);
  assert.deepEqual(result.actual, { bestMean: { thresholdBp: 88 }, bestWorstPhase: { thresholdBp: 0 } });
  assert.throws(() => scoreOnLater(funded, { ...tested, from: funded.mark }, chosen), /end before/);
});

test("blind calendar rotations preserve wait counts and exclude duplicate or unchanged schedules", () => {
  assert.deepEqual(rotations([0, 2, 0, 2]), [[2, 0, 2, 0]]);
  assert.deepEqual(rotations([0, 0]), []);
  const waits = [0, 0, 1, 7];
  const controls = rotations(waits);
  assert.equal(controls.length, 3);
  for (const schedule of controls) assert.deepEqual([...schedule].sort(), waits);
});

test("the fixed-lag comparison also chooses on training data with the matching objective", () => {
  const train = { from: "2030-01-01", mark: "2034-11-01", months: 58, fixed: (lag) => ({
    lag, meanEdgePercent: [0, 1, 2, 2][lag], worstPhaseEdgePercent: [0, 1, -1, -2][lag]
  }) };
  const later = { from: "2035-01-01", mark: "2039-11-01", months: 58, price: (bp) => ({ thresholdBp: bp }),
    fixed: () => { throw new Error("Test data must not select a lag"); }, controls: (bp, lag) => ({ bp, lag }) };
  const selected = { bestMean: { thresholdBp: 90 }, bestWorstPhase: { thresholdBp: 105 } };
  assert.deepEqual(scoreOnLater(train, later, selected, true).controls, {
    bestMean: { bp: 90, lag: 2 }, bestWorstPhase: { bp: 105, lag: 1 }
  });
});

test("funded rotations match cash-days without inventing controls for the immediate schedule", () => {
  const start = Date.parse("2030-01-01");
  const rows = Array.from({ length: 185 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    nav: 1, headroom: Infinity, minOrderCents: 100
  }));
  const block = prepareBlock(rows, rows.map(({ date }) => date.slice(5, 7) === "02" ? 4 : 0), rows[0].date, rows.at(-1).date, 4000);
  const report = block.controls(100, 2);
  assert.equal(report.trainedFixed.lag, 2);
  assert.equal(report.versusTrainedFixedPoints, 0);
  assert.equal(report.versusRotatedMeanPoints, 0);
  assert.ok(report.testedSingleFundingMonthCancellations > 1);
  assert.equal(report.weakestOmission.meanEdgePercent, 0);
  for (const phase of Object.values(report.rotationByPhase)) {
    assert.ok(phase.count > 0);
    assert.equal(phase.largestCashDaysMismatch, 0);
  }
  const immediate = block.controls(0, 0);
  assert.equal(immediate.versusRotatedMeanPoints, null);
  assert.equal(immediate.testedSingleFundingMonthCancellations, 0);
  assert.equal(immediate.weakestOmission, null);
});

test("policy ledgers reconcile dated fills to the same score and reject invalid waits", () => {
  const start = Date.parse("2030-01-01");
  const rows = Array.from({ length: 153 }, (_, i) => ({ date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    nav: 100 - i % 13, minOrderCents: 100, headroom: Infinity }));
  const block = prepareBlock(rows, rows.map((_, i) => i % 2 ? 2 : 0), rows[0].date, rows.at(-1).date, 4000, "2030-03-28");
  assert.deepEqual(block.fundingMonths, ["2030-01", "2030-02", "2030-03"]);
  const lag = (i) => i % 2 ? 0 : 1;
  const scored = block.scoreArrivalPolicy(lag);
  const replayed = block.executionLedgerForPolicy(lag);
  assert.deepEqual(replayed, block.executionLedger(100));
  for (const row of replayed) {
    assert.equal(row.fundEdgePercent, scored.phaseEdges[row.payday]);
    assert.equal(row.fills.reduce((total, fill) => total + fill.candidateCents, 0), 12000);
    assert.equal(row.fills.reduce((total, fill) => total + fill.earliestCents, 0), 12000);
  }
  assert.throws(() => block.executionLedgerForPolicy(() => undefined), /valid dealing-day lag/);
});

test("expanding paydays preserves the existing funding dates, mark and individual lane scores", () => {
  const start = Date.parse("2030-01-01");
  const rows = Array.from({ length: 150 }, (_, i) => ({ date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    nav: 100 + i % 9, minOrderCents: 100, headroom: Infinity }));
  const args = [rows, null, rows[0].date, rows.at(-1).date, 4000, "2030-03-28"];
  const original = prepareBlock(...args), all = prepareBlock(...args, Array.from({ length: 28 }, (_, i) => i + 1));
  assert.equal(original.mark, all.mark);
  assert.deepEqual(original.fundingMonths, all.fundingMonths);
  const scores = all.scoreArrivalPolicy(() => 1).phaseEdges;
  assert.equal(Object.keys(scores).length, 28);
  for (const [day, score] of Object.entries(original.scoreArrivalPolicy(() => 1).phaseEdges)) assert.equal(scores[day], score);
  assert.throws(() => prepareBlock(...args, [1, 1, 28]), /ordered unique nominal paydays/);
});
