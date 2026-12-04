const test = require("node:test");
const assert = require("node:assert/strict");
const { simulateFillSignal } = require("../lib/top-up-review-stage-fill-signal");
const { withStageFxStates, auditStageFx, walkStageFx, FX_MENU } = require("../lib/top-up-review-stage-fx");

const archive = (year, month) => Array.from({ length: 30 }, (_, i) => ({
  date: `${year}-${month}-${String(i + 1).padStart(2, "0")}`, cnyPerUsd: 5 + i / 100
}));

test("the FX gate uses only its buffered past and rejects archived H.10 publication hiatus", () => {
  const rates = [...archive(2004, "06"), ...archive(2007, "06")];
  const rows = [{ date: "2004-06-26" }, { date: "2007-06-26" }];
  const adjusted = rates.map((row) => row.date > "2004-06-12" ? { ...row, cnyPerUsd: 8 } : row);
  const assigned = withStageFxStates(rows, rates);
  assert.deepEqual(assigned[0].fxStates, { 14: "usdUp", 21: null });
  assert.deepEqual(assigned[1].fxStates, { 14: null, 21: null });
  assert.deepEqual(withStageFxStates(rows, adjusted), assigned);
});

test("missing FX defaults to no wait; matching FX moves a fill without changing principal", () => {
  const fills = [
    { date: "2004-06-27", headroom: 10, minOrderCents: 2, nav: 2 },
    { date: "2004-06-28", headroom: 10, minOrderCents: 2, nav: 1 }
  ];
  const policy = FX_MENU.find(({ id }) => id === "all:blind:50:usdUp:14");
  const missing = simulateFillSignal(fills, [6, 0], new Set([0]), policy, 10);
  assert.equal(missing.missingFxDays, 1);
  assert.deepEqual(missing.amounts, [6, 0]);
  fills[0].fxStates = { 14: "usdUp", 21: "usdNotUp" };
  assert.deepEqual(simulateFillSignal(fills, [6, 0], new Set([0]), policy, 10).amounts, [3, 3]);
});

test("exclude a missing gate from both sides and never promote with fewer than four rounds", () => {
  const normal = { edgePercent: 0, unsettledCents: 0, overdueDays: 0, carriedDays: 0, afterReceiptDays: 0 };
  const made = (missing) => ({ fillSignalPaths: [Object.fromEntries(FX_MENU.map(({ id, fxState }) =>
    [id, { ...normal, missingFxDays: fxState && missing ? 1 : 0 }]))] });
  const rows = [made(false), made(true), made(false), made(false)];
  const report = auditStageFx(rows, { fund: rows });
  assert.equal(report.training.pairedRounds, 3);
  assert.equal(report.training.excludedMissingFx, 1);
  assert.equal(report.holdouts.fund.parents.earliest.rounds, 3);
  assert.equal(report.frozenFx.id, "earliest");
});

test("expanding FX folds train only on fully settled earlier episodes and compare matching cutoff lanes", () => {
  const parent = "all:rise2:50", gate = `${parent}:usdUp`;
  const made = (episode, firstTrigger, mark, x, second = x) => ({
    episode, firstTrigger, mark, fillSignalPaths: [x, second].map((edge) => Object.fromEntries(FX_MENU.map(({ id }) =>
      [id, { edgePercent: id === parent ? edge : id.startsWith(`${gate}:`) ? edge * 2 : 0,
        unsettledCents: 0, overdueDays: 0, carriedDays: 0, afterReceiptDays: 0 }])))
  });
  const training = ["01", "02", "03"].map((d) => made(`old-${d}`, "2000-01-01", `2000-05-${d}`, 0.5));
  const sameEpisode = made("evaluation", "2000-12-02", "2000-12-04", -5);
  const earlier = made("earlier", "2000-12-01", "2000-12-08", 0.3);
  const onDate = made("on-date", "2000-12-01", "2000-12-12", -5);
  const future = made("future", "2000-12-01", "2000-12-13", -5);
  const evaluated = made("evaluation", "2000-12-12", "2000-12-26", 0.6, -0.1);
  const view = walkStageFx(training, { ndxCapped: [sameEpisode, earlier, onDate, future], fund: [evaluated] }).fund;
  const fold = view.folds[0];
  assert.equal(fold.trainingRounds, 4);
  assert.equal(fold.latestTrainingMark, "2000-12-08");
  assert.equal(fold.guarded.priceRule, parent);
  assert.equal(fold.guarded.fxRule, gate);
  assert.equal(view.guarded.fx[14].meanWeakestPercent, -0.2);
  assert.equal(view.guarded.fx[21].meanWeakestPairedVsPricePercent, -0.1);
});
