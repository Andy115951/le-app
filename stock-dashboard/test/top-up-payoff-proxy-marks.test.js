const assert = require("node:assert/strict");
const test = require("node:test");
const { buildPayoffProxyMarks, bufferedMarkCutoff } = require("../lib/top-up-payoff-proxy-marks");
const { replayEntryPayoff, fitProxyNarrowEntry, fitYearGuardedPayoffs, priorCloseFeatures } = require("../lib/top-up-entry-payoff");

test("training marks keep original session positions and never use a future or stale FX mark", () => {
  const days = ["2031-01-03", "2031-01-04", "2031-01-07", "2031-01-08", "2031-01-09", "2031-01-10"];
  const indexRows = days.map((date) => ({ date, nav: 100 }));
  const gross = days.filter((date) => date !== "2031-01-07").map((date) => ({ date, adjustedClose: 130 }));
  const rates = [{ date: "2031-01-04", cnyPerUsd: 6 }, { date: "2031-01-10", cnyPerUsd: 7 }];
  const result = buildPayoffProxyMarks({ indexRows, gross, rates });
  assert.equal(result.firstPossibleDate, "2031-01-04");
  assert.deepEqual(result.rows.map(({ date }) => date), days);
  assert.deepEqual(result.rows.map(({ fxAgeDays }) => fxAgeDays), [null, 0, null, 4, null, 0]);
  assert.deepEqual(result.rows[3].prices, { ndx: 100, xndx: 130, ndxCny: 600, xndxCny: 780 });
  assert.deepEqual(result.rows[5].prices, { ndx: 100, xndx: 130, ndxCny: 700, xndxCny: 910 });
  assert.throws(() => buildPayoffProxyMarks({ indexRows, gross, rates: rates.slice().reverse() }), /ascending/);
});

test("the training mark must precede the first test by a fixed calendar buffer", () => {
  assert.equal(bufferedMarkCutoff("2030-12-31", "2031-01-02"), "2030-12-19");
  assert.equal(bufferedMarkCutoff("2030-11-30", "2031-01-02"), "2030-11-30");
  assert.throws(() => bufferedMarkCutoff("2031-01-02", "2031-01-02"), /precede/);
});

test("missing marks exclude complete label windows from all bases, not days from the execution calendar", () => {
  const asDate = (i) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10);
  const market = Array.from({ length: 2000 }, (_, i) => ({ date: asDate(i), adjustedClose: 100 + i / 20 + Math.sin(i / 8) }));
  const rows = market.slice(300).map(({ date, adjustedClose }, i) => ({
    date, nav: adjustedClose, priorCloseDate: market[i + 299].date, netCapacityCents: 400, minOrderCents: 100
  }));
  const training = rows.filter(({ date }) => date >= "2026-01-01" && date <= "2029-12-31");
  const later = rows.filter(({ date }) => date >= "2030-01-01").slice(0, 40);
  const rates = market.map(({ date }) => ({ date, cnyPerUsd: 1 }));
  const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0, waitSessions: 22 };
  const run = (gross) => replayEntryPayoff({ training, evaluation: { later }, protocol, market,
    trainingProxyMarks: buildPayoffProxyMarks({ indexRows: rows, gross, rates }) }).proxyTraining.windows;
  const base = run(market);
  assert.equal(base["20Years"].status, "proxy_history_starts_late");
  assert.equal(base.short.status, "scored");
  assert.equal(base.short.through, "2029-12-18");
  const missing = run(market.filter(({ date }) => date !== "2028-06-15"));
  assert.equal(missing.short.candidateArrivalDays, base.short.candidateArrivalDays);
  assert.equal(missing.short.matchedTrainingLots, base.short.matchedTrainingLots - 23);
  for (const row of Object.values(missing.short.bases)) {
    assert.deepEqual(row, missing.short.bases.ndx);
    assert.ok(row.trainingLastArrival < missing.short.through);
  }
  const latePrices = market.map((row) => row.date > base.short.through ? { ...row, adjustedClose: row.adjustedClose * 2 } : row);
  assert.deepEqual(run(latePrices), base);
  const fit = fitProxyNarrowEntry({ training, testFrom: later[0].date, featureAt: priorCloseFeatures(market), protocol, includeYearGuard: true,
    proxies: buildPayoffProxyMarks({ indexRows: rows, gross: market, rates }) });
  assert.equal(fit.matchedTrainingLots, base.short.matchedTrainingLots);
  assert.equal(fit.through, base.short.through);
  assert.equal(fit.yearGuardTrainingLots, fit.matchedTrainingLots - 3 * 22);
  assert.throws(() => fit.decide("xndx", training.at(-1)), /not available/);
  assert.throws(() => fit.decideWithYearGuard(training.at(-1)), /not available/);
  const lags = later.slice(0, -22).map((row) => fit.decide("xndx", row));
  assert.deepEqual(Object.fromEntries([0, 1, 3, 5].map((lag) => [lag, lags.filter((value) => value === lag).length])),
    base.short.bases.xndx.evaluation.later.narrow.zeroMargin.lagCounts);
});

test("year guard keeps a stable choice, but cancels support concentrated in an omitted year", () => {
  const make = (payoffs) => payoffs.flatMap((y, i) => Array.from({ length: 12 }, (_, j) => ({
    date: `${2030 + i}-01-01`, i: j * 23, x: [0], y
  })));
  const stable = [[0, 0.3, 0.1, 0], [0, 0.3, 0.1, 0], [0, 0.4, 0.1, 0], [0, 0.4, 0.1, 0]];
  assert.deepEqual(fitYearGuardedPayoffs(make(stable))([0], 0.1), { unguarded: 1, guarded: 1, veto: null });
  const sole = [[0, 1, -1, -1], ...Array(3).fill([0, -0.1, -1, -1])];
  assert.deepEqual(fitYearGuardedPayoffs(make(sole))([0], 0), { unguarded: 1, guarded: 0, veto: "no_positive_choice" });
  const jumps = [[0, 1, 0.1, -1], ...Array(3).fill([0, 0.1, 0.2, -1])];
  assert.deepEqual(fitYearGuardedPayoffs(make(jumps))([0], 0), { unguarded: 1, guarded: 0, veto: "changed_lag" });
  assert.throws(() => fitYearGuardedPayoffs(make(stable.slice(0, 3))), /four completed years/);
});
