const assert = require("node:assert/strict");
const test = require("node:test");
const { priorCloseFeatures, fitPayoffs, chooseWait, evaluatePayoffs, compareVxnPayoffs, compareFxPayoffs, compareBreadthPayoffs, replayEntryPayoff,
  replayAnnualEntryPayoff, replayWarmMonitorEpoch, replayExtendedPayoff, replayCheckpointPayoff,
  fitCheckpointPayoff, fitYearHeldCheckpoint, checkpointRelease, payoffDecision } =
  require("../lib/top-up-entry-payoff");

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);
const date = (year, i) => new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10);

test("features use the latest strictly prior close and ignore target-day and later prices", () => {
  const data = Array.from({ length: 270 }, (_, i) => ({ date: date(2030, i), adjustedClose: 100 + i }));
  const row = { date: data[260].date, priorCloseDate: data[259].date };
  const changed = data.map((v, i) => i >= 260 ? { ...v, adjustedClose: v.adjustedClose * 10 } : v);
  const x = priorCloseFeatures(data)(row);
  assert.deepEqual(x, priorCloseFeatures(changed)(row));
  close(x[0], 100 * Math.log(359 / 354));
  assert.equal(x[3], 0);
  assert.throws(() => priorCloseFeatures(data)({ ...row, priorCloseDate: data[258].date }), /latest strictly prior/);
  assert.throws(() => priorCloseFeatures(data)({ ...row, priorCloseDate: row.date }), /latest strictly prior/);
});

test("ridge shrinks standardized payoffs and abstention uses the predicted, not realized, edge", () => {
  const train = Array.from({ length: 3 }, (_, i) => [-1, 1].map((v, j) => ({
    date: date(2030 + i, j), i: j, x: [v, 5], y: [0, -0.1, 0.3 * v, -0.2]
  }))).flat();
  const model = fitPayoffs(train);
  close(model.coefficients[2][0], 0.15);
  assert.equal(model.scale[1], 1);
  assert.equal(chooseWait(model, [1, 5], 0.1), 3);
  assert.equal(chooseWait(model, [1, 5], 0.15), 0);
  assert.equal(chooseWait(model, [1, 5], 0, true), 0);
  const testRow = { date: "2033-01-01", i: 23, x: [1, 5], y: [0, 1, -0.2, 2] };
  assert.equal(evaluatePayoffs(model, [testRow]).zeroMargin.edgeVsEarliestPercent, -0.2);
  assert.equal(evaluatePayoffs(model, [{ ...testRow, y: [0, 1, 0.2, -1] }]).zeroMargin.lagCounts[3], 1);
});

test("annual refits freeze the preceding five years and leave year-end immature arrivals out", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const market = Array.from({ length: 6200 }, (_, i) => ({ date: date(2010, i), adjustedClose: 100 + i + 12 * Math.sin(i / 10) }));
  const rows = market.flatMap(({ date: day }, i) => day >= "2011-01-01" && day <= "2026-12-31" && day.slice(5, 7) === "01" ?
    [{ date: day, priorCloseDate: market[i - 1].date, nav: 100 + Math.sin(i / 8), netCapacityCents: 400, minOrderCents: 100 }] : []);
  const paired = rows.filter(({ date }) => date >= "2025-01-01");
  const complete = new Map(rows.map(({ date }) => [date, [-1, 0]]));
  const redacted = new Map(complete);
  redacted.set(paired.find(({ date }) => date.startsWith("2026-")).date, [-1, null]);
  const { epochs } = replayAnnualEntryPayoff({ cathay: rows, paired: { cathay: paired, southern: paired },
    protocol, market, through: "2026-12-31", ofrStress: { publishedHistory: complete, excludingKnownRevisions: redacted },
    includeSimilarPayoffs: true, includePayoffOverlap: true });
  assert.equal(epochs.length, 11);
  assert.equal(epochs[0].trainingFrom, "2011-01-01");
  assert.equal(epochs.at(-1).trainingThrough, "2025-01-31");
  assert.equal(epochs.at(-1).evaluation.southern.lots, 9);
  assert.deepEqual(epochs.at(-1).evaluation.southern, epochs.at(-1).evaluation.cathay);
  assert.equal(epochs.at(-1).ofr.publishedHistory.evaluation.southern.matchedLots, 9);
  const matched = epochs.at(-1).ofr.excludingKnownRevisions.evaluation.southern;
  assert.equal(matched.priceOnly.lots, 8);
  assert.equal(matched.conservativeLag3.augmented.lots, 8);
  assert.equal(matched.sensitivityLag2.augmented.lots, 8);
  const similar = epochs.at(-1).similarity.evaluation;
  assert.deepEqual(similar.cathay, similar.southern);
  assert.equal(similar.southern.matchedLots, epochs.at(-1).evaluation.southern.lots);
  assert.equal(similar.southern.agreement.overlapVsEarliest.zeroMargin.lots, similar.southern.matchedLots);
  assert.throws(() => replayEntryPayoff({ training: rows, evaluation: { overlap: rows }, protocol, market }), /after completed training/);
});

test("VXN and price-only use the same lots, and missing one lag excludes both", () => {
  const rank = new Map();
  const make = (year, i, vxn, edge) => {
    const day = date(year, i);
    rank.set(day, vxn);
    return { date: day, i, x: [10], y: [0, -0.5, edge, -0.5] };
  };
  const train = [2030, 2031, 2032].flatMap((year) =>
    [make(year, 0, [25, 50], -0.3), make(year, 1, [75, 50], 0.3), make(year, 2, [75, null], 5)]);
  const later = [make(2033, 0, [25, 50], -0.3), make(2033, 1, [75, 50], 0.2), make(2033, 2, [75, null], -5)];
  const report = compareVxnPayoffs(train, { later }, rank);
  assert.equal(report.status, "trained");
  assert.equal(report.trainingBeforeVxnFilter, 9);
  assert.equal(report.matchedTrainingLots, 6);
  const paired = report.evaluation.later;
  assert.equal(paired.priceableBeforeVxnFilter, 3);
  assert.equal(paired.priceOnly.lots, 2);
  assert.equal(paired.conservativeLag1.augmented.lots, 2);
  assert.equal(paired.conservativeLag1.zeroMargin.changedLots, 1);
  close(paired.conservativeLag1.zeroMargin.deltaVsPricePoints, 0.1);
  close(paired.conservativeLag1.zeroMargin.worstRevertOneToPricePoints, 0);
  assert.equal(paired.sensitivityLag0.zeroMargin.changedLots, 0);
  assert.equal(compareVxnPayoffs(train.slice(0, 6), { later }, rank).status, "insufficient_matched_training");
});

test("execution can only use an already completed fit and reads features from the actual decision row", () => {
  const fit = { trainingThrough: "2030-12-31", model: {
    center: [0], scale: [1], intercepts: [0, 0, 0, 0], coefficients: [[0], [0], [1], [0]]
  } };
  assert.throws(() => payoffDecision(fit, { date: "2030-12-31" }, () => [1]), /completed payoff training/);
  assert.throws(() => payoffDecision(null, { date: "2031-01-01" }, () => [1]), /completed payoff training/);
  const featureAt = ({ signal }) => [signal];
  assert.equal(payoffDecision(fit, { date: "2031-01-01", signal: 1 }, featureAt), 3);
  assert.equal(payoffDecision(fit, { date: "2031-01-02", signal: -1 }, featureAt), 0);
});

test("index training transfer compares unchanged fund dates and ignores index training rows after the fit cutoff", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const market = Array.from({ length: 8100 }, (_, i) => ({ date: date(2008, i),
    adjustedClose: 100 + i / 100 + 3 * Math.sin(i / 17) }));
  const indexRows = market.slice(365).map(({ date: day, adjustedClose }, i) => ({
    date: day, nav: adjustedClose, priorCloseDate: market[364 + i].date, netCapacityCents: 400, minOrderCents: 100
  }));
  const training = indexRows.filter(({ date: day }, i) => day >= "2024-01-01" && day <= "2028-12-31" && i % 2 === 0)
    .map(({ nav, ...row }, i) => ({ ...row, nav: nav * (1 + 0.01 * Math.sin(i / 7)) }));
  const later = indexRows.filter(({ date: day }) => day >= "2029-01-01").slice(0, 45);
  const run = (source) => replayEntryPayoff({ protocol, market, training, evaluation: { later }, indexTrainingRows: source });
  const { evaluation, trainingTransfer: report } = run(indexRows);
  const { fund, indexMatchedCalendar, indexShort, index20Years } = report.bases;
  assert.equal(fund.trainingLots, indexMatchedCalendar.trainingLots);
  assert.equal(fund.trainingLastArrival, indexMatchedCalendar.trainingLastArrival);
  assert.ok(fund.trainingLots < indexShort.trainingLots && indexShort.trainingLots < index20Years.trainingLots);
  assert.match(index20Years.trainingFrom, /^2009-/);
  assert.deepEqual(fund.evaluation.later.linear.zeroMargin, evaluation.later.zeroMargin);
  for (const base of Object.values(report.bases)) assert.equal(base.evaluation.later.matchedLots, 23);
  const futureChanged = indexRows.map((row) => row.date >= "2029-01-01" ? { ...row, nav: row.nav * 100 } : row);
  assert.deepEqual(run(futureChanged).trainingTransfer, report);
  assert.throws(() => run(indexRows.filter(({ date: day }) => day >= "2010-01-01")), /complete 20-year calendar/);
});

test("paired breadth admits negative values, excludes missing lags from both fits and reports thin coverage", () => {
  const spreads = new Map();
  const lots = (year) => [[-1, 0], [1, 0], [-1, null]].map((spread, i) => {
    const day = date(year, i);
    spreads.set(day, spread);
    return { date: day, i, x: [5], y: [0, 0.4 * spread[0], -1, -1] };
  });
  const training = [2030, 2031, 2032].flatMap(lots);
  const testRows = { later: lots(2033) };
  const result = compareBreadthPayoffs(training, testRows, spreads, true);
  assert.equal(result.matchedTrainingLots, 6);
  const later = result.evaluation.later;
  assert.equal(later.priceOnly.lots, 2);
  assert.equal(later.conservativeLag1.augmented.lots, 2);
  close(later.conservativeLag1.zeroMargin.deltaVsPricePoints, 0.2);
  const overlap = later.conservativeLag1.overlapVsPrice.zeroMargin;
  close(overlap.meanEdgePoints, later.conservativeLag1.zeroMargin.deltaVsPricePoints);
  assert.equal(overlap.lots, 2);
  assert.deepEqual(overlap.offsetSigns, { positive: 1, negative: 0, tied: 1 });
  assert.equal(later.sensitivityLag0.zeroMargin.changedLots, 0);
  assert.equal(compareBreadthPayoffs(training.slice(0, 6), testRows, spreads).status, "insufficient_matched_training");
});

test("warm monitoring rejects calibration that touches either adjacent period", () => {
  const day = { date: "2031-01-01" };
  assert.throws(() => replayWarmMonitorEpoch({ training: [{ date: "2030-12-31" }],
    windows: { any: { calibration: [day], evaluation: [day] } } }), /separate training/);
  assert.throws(() => replayWarmMonitorEpoch({ training: [day],
    windows: { any: { calibration: [day], evaluation: [{ date: "2032-01-01" }] } } }), /separate training/);
});

test("long and short models use the same completed lots even when the chosen long action loses", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const market = Array.from({ length: 1700 }, (_, i) => ({ date: date(2030, i), adjustedClose: 100 }));
  const from = (sets, factor) => sets.map((index, i) => ({ date: market[index].date, priorCloseDate: market[index - 1].date,
    nav: 100 * factor ** i, netCapacityCents: 400, minOrderCents: 100 }));
  const train = from(Array.from({ length: 365 * 3 }, (_, i) => i + 365), 0.999);
  const testDays = from(Array.from({ length: 70 }, (_, i) => i + 1461), 1.001);
  const report = replayExtendedPayoff({ training: train, evaluation: { next: testDays }, market, protocol });
  const result = report.evaluation.next;
  assert.equal(report.markDealingDays, 44);
  assert.equal(report.trainingLots, train.length - 44);
  assert.equal(result.lots, 26);
  assert.equal(result.shortOnly.zeroMargin.lagCounts[5], 26);
  assert.equal(result.longerChoices.zeroMargin.lagCounts[22], 26);
  assert.ok(result.incrementalPoints.zeroMargin < 0);
  assert.deepEqual(result.historicalCeilingPercent, { shortOnly: 0, longerChoices: 0 });
});

test("daily models train backwards, never read an unreached snapshot, and release at the cap", () => {
  const train = [2030, 2031, 2032].map((year) => ({
    date: `${year}-01-02`, snapshots: Array.from({ length: 5 }, () => [0]), y: [0, 1, 2, 3, 4, 5]
  }));
  const rising = fitCheckpointPayoff(train, 0);
  assert.equal(checkpointRelease(rising, train[0].snapshots, 0), 5);
  const falling = fitCheckpointPayoff(train.map((row) => ({ ...row, y: row.y.map((x) => -x) })), 0);
  const neverReached = [[0]];
  Object.defineProperty(neverReached, 1, { get: () => { throw new Error("future accessed"); } });
  assert.equal(checkpointRelease(falling, neverReached, 0), 0);
  assert.throws(() => replayCheckpointPayoff({ training: train, evaluation: { overlap: train } }), /after completed training/);
});

test("year-held labels cannot borrow a favorable year to justify that same year's continuation", () => {
  const snapshots = Array.from({ length: 5 }, () => [0]);
  const rows = [4, -1, -1, -1].map((value, i) => ({
    date: `${2030 + i}-01-01`, markDate: `${2030 + i}-02-01`, snapshots, y: [0, 0, 0, 0, 0, value]
  }));
  const crossing = { date: "2030-12-30", markDate: "2031-01-15", snapshots, y: [0, 0, 0, 0, 0, 99] };
  const result = fitYearHeldCheckpoint([...rows, crossing], 0);
  assert.equal(result.trainingLots, 4);
  assert.equal(result.removedCrossYearLots, 1);
  assert.deepEqual(result.folds[2030], { trainingYears: ["2031", "2032", "2033"], trainingLots: 3 });
  assert.deepEqual(result.original[4], result.crossFitted[4]);
  assert.equal(checkpointRelease(result.original, snapshots, 0), 5);
  assert.equal(checkpointRelease(result.crossFitted, snapshots, 0), 0);
  assert.equal(fitYearHeldCheckpoint(rows.slice(0, 3), 0).status, "insufficient_complete_years");
});

test("FX matching admits signed moves but excludes a date missing either publication buffer", () => {
  const moves = new Map();
  const row = (year, i, values, edge) => {
    const day = date(year, i);
    moves.set(day, values);
    return { date: day, i, x: [0], y: [0, -0.5, edge, -0.5] };
  };
  const train = [2030, 2031, 2032].flatMap((year) =>
    [row(year, 0, [-0.5, 0], -0.4), row(year, 1, [0.5, 0], 0.4), row(year, 2, [-0.5, null], 99)]);
  const later = [row(2033, 0, [-0.5, 0], -0.4), row(2033, 1, [0.5, 0], 0.3), row(2033, 2, [0.5, null], -99)];
  const result = compareFxPayoffs(train, { later }, moves);
  assert.equal(result.trainingBeforeFxFilter, 9);
  assert.equal(result.matchedTrainingLots, 6);
  const matched = result.evaluation.later;
  assert.equal(matched.matchedLots, 2);
  close(matched.buffer14.zeroMargin.deltaVsPricePoints, 0.15);
  close(matched.buffer21.zeroMargin.deltaVsPricePoints, 0);
});
