const assert = require("node:assert/strict");
const { test } = require("node:test");
const { GRID, auditQuotaGrid, alignTerms, expandedQuotaTraining, walkQuotaRoutes } = require("../lib/top-up-review-stage-quota-grid");

const STD = "20000:100", TIGHT = "10000:2000", BASE = "fixed:0:0", ZERO = "fixed:0:0:0:0";
const fixed = [{ id: ZERO }, { id: "delay" }];
const daily = [{ id: "earliest" }, { id: "conditional" }];

const round = (episode, stage, delay, dailyEdge = null) => ({
  status: "matched", episode, reviewIdentity: `${stage}:${episode}`, mark: `${episode}-mark`,
  entries: [`${episode}-entry`], stages: [stage], fundedPrincipalCents: 1000, laneBaselineUnits: [1, 1],
  lanes: Array.from({ length: 2 }, () => ({ [ZERO]: 0, delay })),
  fillSignalPaths: [{ earliest: { edgePercent: 0, unsettledCents: 0 },
    conditional: { edgePercent: dailyEdge, unsettledCents: dailyEdge === null ? 100 : 0 } }]
});
const terms = (build) => Object.fromEntries(GRID.map(({ id }) => [id, build(id)]));

test("grid training excludes incomplete shared rules and a frozen rule is not refit in tight terms", () => {
  const historical = terms((id) => [round("A", 15, id === TIGHT ? null : 2)]);
  const result = auditQuotaGrid(historical, { nav: historical }, fixed, daily);
  const { shared } = result.stress.noRestore;
  assert.equal(result.feasibleInAllHoldouts, 1);
  assert.equal(shared.frozen.standard.fitted.rule15, "delay");
  assert.equal(shared.frozen.standard.outcomes[`nav/${STD}`].weakestPercent, 2);
  assert.deepEqual(shared.frozen.standard.outcomes[`nav/${TIGHT}`], { status: "unsettled_rule" });
  assert.equal(shared.frozen.acrossGrid.fitted.rule15, BASE);
  assert.equal(shared.hindsightAll.weakestPercent, 0);
});

test("a routed rule must settle only on the turns where it is used", () => {
  const historical = terms(() => [round("A", 15, null), round("B", 20, 4)]);
  const result = auditQuotaGrid(historical, { nav: historical }, fixed, daily);
  const plain = result.stress.noRestore;
  assert.equal(plain.shared.hindsightAll.weakestPercent, 0);
  assert.deepEqual(plain.byFirstStage.hindsightAll, { rule15: BASE, rule20: "delay", weakestPercent: 2 });
  assert.deepEqual(plain.byFirstStage.frozen.acrossGrid.feasibleTrainingRules, [1, 2]);
  assert.equal(plain.byFirstStage.frozen.acrossGrid.outcomes[`nav/${STD}`].weakestPercent, 2);
  assert.equal(result.stress.oneRoundRestored.byFirstStage.hindsightAll.weakestPercent, 0);
});

test("grid aligns mature earliest rounds without treating uninvested principal as a gain", () => {
  const historical = terms((id) => [
    round("A", 15, 0, 1),
    id === TIGHT ? { ...round("B", 20, 3), status: "unmatched_principal" } : round("B", 20, 3)
  ]);
  const aligned = alignTerms(historical, ["delay"], ["conditional"]);
  assert.equal(aligned.matchedRounds, 1);
  assert.deepEqual(aligned.excluded, [{ episode: "B", unavailableIn: [TIGHT] }]);
  assert.equal(aligned.panels[TIGHT][0].lanes[1].conditional, 1);
  assert.throws(() => alignTerms({ ...historical, [STD]: [{ ...historical[STD][0], mark: "moved" }, historical[STD][1]] },
    ["delay"], ["conditional"]), /mark/);
  assert.throws(() => alignTerms({ ...historical, [STD]: historical[STD].slice(0, 1) },
    ["delay"], ["conditional"]), /original review set/);
});

test("known terms can improve one scenario without requiring an improvement where they choose earliest", () => {
  const training = terms((id) => [round("A", 15, id === STD ? 2 : -2), round("B", 20, id === STD ? 2 : -2)]);
  const holdout = terms((id) => [round("C", 15, id === STD ? 3 : 9), round("D", 20, id === STD ? 3 : 9)]);
  const result = auditQuotaGrid(training, { index: holdout, nav: holdout }, fixed, daily);
  const { exactTerms, adjacentTerms } = result.stress.oneRoundRestored.shared.frozenTermRoutes;
  assert.equal(exactTerms.improvesWithoutRegression, true);
  assert.equal(exactTerms.counts.paired_improvement, 1);
  assert.equal(exactTerms.counts.tie, 8);
  assert.equal(exactTerms.cells[STD].outcomes.nav.weakestPercent, 1.5);
  assert.equal(exactTerms.cells[TIGHT].fitted.rule15, BASE);
  assert.deepEqual(adjacentTerms.cells[STD].trainingTerms, ["10000:100", STD, "20000:1000", "40000:100"]);
  assert.equal(adjacentTerms.improvesWithoutRegression, false);
  assert.equal(adjacentTerms.counts.tie, 9);
});

test("a favorable result cannot hide a losing or incomplete paired valuation", () => {
  const training = terms(() => [round("A", 15, 6)]);
  const index = terms(() => [round("B", 15, 2)]);
  const nav = terms((id) => [round("B", 15, id === TIGHT ? null : id === STD ? -1 : 0)]);
  const result = auditQuotaGrid(training, { index, nav }, fixed, daily);
  const { exactTerms } = result.stress.noRestore.shared.frozenTermRoutes;
  assert.equal(exactTerms.cells[STD].status, "regression");
  assert.equal(exactTerms.cells[TIGHT].status, "incomplete");
  assert.equal(exactTerms.counts.partial_improvement, 7);
  assert.equal(exactTerms.improvesWithoutRegression, false);
});

test("attribution restores the same round, preserves the denominator, and compares FX on common cutoff lanes", () => {
  const fx = [{ id: "earliest" }, { id: "plain" }, { id: "gated", fxState: "usdUp", parent: "plain" }];
  const withFx = (episode, values) => ({
    ...round(episode, 15, 0), laneBaselineUnits: [2, 2, 2, 2],
    lanes: Array.from({ length: 4 }, () => ({ [ZERO]: 0, delay: 0 })),
    fillSignalPaths: values.map(([plain, gated]) => ({ earliest: { edgePercent: 0 },
      plain: { edgePercent: plain }, gated: { edgePercent: gated } }))
  });
  const historical = terms(() => [withFx("train", [[0, 5], [0, 5]])]);
  const index = terms(() => [withFx("C", [[3, 8], [6, 5]]), withFx("D", [[-2, -2], [-2, -2]])]);
  const nav = terms(() => [withFx("D", [[-1, -1], [-1, -1]]), withFx("C", [[2, 4], [3, 4]])]);
  const result = auditQuotaGrid(historical, { index, nav }, fixed, fx);
  const cell = result.stress.noRestore.shared.frozenTermRoutes.exactTerms.cells[STD];
  assert.equal(cell.fitted.rule15, "gated");
  assert.equal(cell.outcomes.index.weakestPercent, 1.5);
  assert.equal(cell.attribution.rounds[0].episode, "C");
  assert.equal(cell.attribution.rounds[0].evidence.index.fullWithRoundRestored.weakestPercent, -1);
  assert.equal(cell.attribution.rounds[0].evidence.nav.fullWithRoundRestored.weakestPercent, -0.5);
  assert.equal(cell.attribution.vsPriceOnly.cohorts.index.control.weakestPercent, 0.5);
  assert.equal(cell.attribution.vsPriceOnly.cohorts.index.weakestPairedPercentOfEarliest, -0.5);

  const unpaired = auditQuotaGrid(historical, { index, nav: terms(() => [withFx("different", [[2, 4], [3, 4]])]) },
    fixed, fx);
  const attribution = unpaired.stress.noRestore.shared.frozenTermRoutes.exactTerms.cells[STD].attribution;
  assert.equal(attribution.status, "partially_matched");
  assert.deepEqual(attribution.strictlyMatched, { count: 0, outcomes: { index: null, nav: null } });
  assert.equal(attribution.rounds[0].evidence.nav, null);

  const onlyLossMatched = terms((id) => nav[id].map((row) => row.episode === "C" ?
    { ...row, reviewIdentity: "20:C" } : row));
  const mismatchedReview = auditQuotaGrid(historical, { index, nav: onlyLossMatched }, fixed, fx)
    .stress.noRestore.shared.frozenTermRoutes.exactTerms.cells[STD].attribution;
  assert.equal(mismatchedReview.rounds[0].strictlyMatched, false);
  assert.equal(mismatchedReview.strictlyMatched.count, 1);
  assert.equal(mismatchedReview.strictlyMatched.outcomes.index.weakestPercent, -2);
  assert.equal(mismatchedReview.strictlyMatched.outcomes.nav.weakestPercent, -1);
});

test("extending the history uses an earlier episode and a settled terminal review, not a still-open shallow review", () => {
  const opening = { ...round("old", 20, -2), from: "1990-01-02", mark: "1990-02-05" };
  const original = { ...round("original", 15, 1), from: "1999-03-01", mark: "1999-04-01" };
  const active = { ...round("active", 20, -3), from: "2000-03-01", mark: "2000-04-01" };
  const start = "1995-01-01", cut = "2005-01-01";
  const extension = expandedQuotaTraining(terms(() => [opening, original, active]), start, cut, "active");
  assert.deepEqual(extension.earlierStart[STD], [opening, original]);
  assert.deepEqual(extension.terminalReview[STD], [original, active]);
  assert.deepEqual(extension.both[STD], [opening, original, active]);
  for (const invalid of [{ ...active, stages: [15] }, { ...active, mark: cut }, { ...active, status: "awaiting_mark" }]) {
    assert.deepEqual(expandedQuotaTraining(terms(() => [original, invalid]), start, cut, "active").both[STD], [original]);
  }
  const replay = auditQuotaGrid(terms(() => [original]), { nav: terms(() => [round("later", 15, 1)]) },
    fixed, daily, extension);
  assert.deepEqual(replay.expandedTraining.both.added, ["old", "active"]);
  assert.equal(replay.expandedTraining.both.trainingRounds, 3);

  const repriced = terms((id) => [id === TIGHT ? { ...original, laneBaselineUnits: [2, 1] } : original, active]);
  assert.throws(() => auditQuotaGrid(terms(() => [original]), { nav: terms(() => [round("later", 15, 1)]) },
    fixed, daily, { repriced }), /cannot remove or reprice/);
});

test("walk-forward chooses only from strictly earlier settled episodes and keeps unsettled picks visible", () => {
  const dated = (episode, firstTrigger, mark, delay) => ({
    ...round(episode, 15, delay), firstTrigger, mark
  });
  const older = [
    dated("01", "01", "02", 3),
    dated("03", "03", "04", 3),
    dated("05", "05", "06", 3),
    dated("07", "07", "10", -100),
    dated("08", "08", "13", -100),
    dated("09", "09", "10", 3)
  ];
  const index = [dated("10", "10", "11", 100), dated("12", "12", "14", null)];
  const fund = [dated("12", "12", "15", 2)];
  const aligned = (rows) => alignTerms(terms(() => rows), ["delay"], []);
  const result = walkQuotaRoutes(aligned(older), { ndxCapped: aligned(index), cathayCapped: aligned(fund) }, [BASE, "delay"])
    .fits.unguardedFit.shared.exactTerms[STD];
  assert.deepEqual(result.ndxCapped.folds[0].trainingEpisodes, ["01", "03", "05"]);
  assert.equal(result.ndxCapped.folds[0].rule, BASE);
  assert.deepEqual(result.ndxCapped.folds[1].trainingEpisodes, ["01", "03", "05", "07", "09", "10"]);
  assert.equal(result.ndxCapped.folds[1].latestTrainingMark, "11");
  assert.equal(result.ndxCapped.folds[1].rule, "delay");
  assert.equal(result.ndxCapped.noRestore.status, "unsettled_rule");
  assert.equal(result.cathayCapped.folds[0].rule, "delay");
  assert.equal(result.cathayCapped.noRestore.weakestPercent, 2);
  assert.equal(result.cathayCapped.oneRoundRestored.weakestPercent, 0);
});
