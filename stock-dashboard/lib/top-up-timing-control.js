const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");

const SIGNALS = ["review15And20", "review10To20", "monthly10"];
const EPSILON = 1e-8;
const gain = (numerator, denominator) => (numerator / denominator - 1) * 100;
const mean = (rows) => rows.length ? rows.reduce((sum, n) => sum + n, 0) / rows.length : null;
const round = (n) => n === null ? null : Number(n.toFixed(4));

function disjoint(cohorts) {
  let priorMark = "";
  return cohorts.filter((cohort) => {
    if (cohort.from <= priorMark) return false;
    priorMark = cohort.markDate;
    return true;
  });
}

function validateSchedule(outcome, months, maxDelay) {
  return outcome.status === "scored" && outcome.releaseLags.length === months && outcome.releaseLags.every((lag) =>
    Number.isInteger(lag) && lag >= 0 && lag <= maxDelay);
}

const rotate = (lags, offset) => [...lags.slice(offset), ...lags.slice(0, offset)];

function compare(signal, controls) {
  if (!controls.length || controls.some((row) => row.status !== "scored")) return null;
  const end = signal.endingValueCents;
  const margins = controls.map((row) => gain(end, row.endingValueCents));
  const meanEndingValueCents = mean(controls.map((row) => row.endingValueCents));
  const meanCashDays = mean(controls.map((row) => row.cashDealingDaysPerFundedUnit));
  return {
    controls: controls.length,
    meanEndingValueCents, meanCashDays,
    endValueDeltaVsMeanPercent: gain(end, meanEndingValueCents),
    drawdownDeltaVsMeanPoints: signal.maxDrawdownPercent - mean(controls.map((row) => row.maxDrawdownPercent)),
    cashDaysDeltaVsMean: signal.cashDealingDaysPerFundedUnit - meanCashDays,
    maxAbsoluteCashDaysDelta: Math.max(...controls.map((row) =>
      Math.abs(row.cashDealingDaysPerFundedUnit - signal.cashDealingDaysPerFundedUnit))),
    rankFraction: mean(margins.map((v) => v > EPSILON ? 1 : v < -EPSILON ? 0 : 0.5))
  };
}

function summarize(cohorts) {
  return {
    cohorts: cohorts.length,
    policies: Object.fromEntries(SIGNALS.map((key) => {
      const candidates = cohorts.map((row) => row.policies[key]);
      const comparison = (which) => {
        const rows = candidates.map((row) => row[which]).filter(Boolean);
        const average = (field) => round(mean(rows.map((row) => row[field])));
        return {
          cohorts: rows.length,
          endValueDeltaPercent: average("endValueDeltaVsMeanPercent"),
          drawdownDeltaPoints: average("drawdownDeltaVsMeanPoints"),
          cashDaysDelta: average("cashDaysDeltaVsMean"),
          maxAbsoluteCashDaysDelta: rows.length ? round(Math.max(...rows.map((row) => row.maxAbsoluteCashDaysDelta))) : null,
          aboveControlMean: rows.filter((row) => row.endValueDeltaVsMeanPercent > EPSILON).length,
          meanRankFraction: average("rankFraction")
        };
      };
      return [key, {
        endValueDeltaVsArrivalPercent: round(mean(candidates.map((row) => row.endValueDeltaVsArrivalPercent))),
        signalCashDays: round(mean(candidates.map((row) => row.signal.cashDealingDaysPerFundedUnit))),
        matchedHistorical: comparison("matchedHistorical"), seasonalHistorical: comparison("seasonalHistorical"),
        frozenPrior: comparison("frozenPrior")
      }];
    }))
  };
}

function buildTopUpTimingControl(options) {
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  const { fromYear, testYear, confirmationYear, through, windowMonths, waitSessions, reservePercent, budgetCents } = rule;
  if (Math.floor(budgetCents * reservePercent / 100) < 1) throw new Error("A timing control requires a nonzero cash reserve");
  const start = (year) => year + "-01-01";
  const settlements = [];
  const skipped = [];
  for (let year = fromYear; start(year + windowMonths / 12) <= through; year++) {
    const from = start(year), until = start(year + windowMonths / 12);
    const first = open.findIndex((day) => day.date >= from);
    const cutoff = open.findIndex((day) => day.date >= until);
    if (first < 0 || cutoff < 0) { skipped.push({ from, reason: "insufficient_open_days" }); continue; }
    const deposits = open.slice(first, cutoff).filter((day) => day.deposit);
    if (deposits.length !== windowMonths) { skipped.push({ from, reason: "missing_dealing_month" }); continue; }
    const end = Math.max(cutoff - 1, deposits.at(-1).i + waitSessions);
    if (!open[end]) { skipped.push({ from, reason: "reserve_release_not_mature" }); continue; }
    const days = open.slice(first, end + 1).map((day) => day.date < until ? day : { ...day, deposit: false });
    const data = { rows: observedPrices, endIndex: open[end].navIndex };
    const run = (key, delayPlan) => simulateExtraAllocation(key, days, data, { ...rule, trackSchedule: true, delayPlan });
    const reference = run("arrival");
    const actual = Object.fromEntries(SIGNALS.map((key) => [key, run(key)]));
    if (reference.status !== "scored" || SIGNALS.some((key) => !validateSchedule(actual[key], windowMonths, waitSessions))) {
      skipped.push({ from, reason: "missing_quota_or_lags" });
      continue;
    }
    const markDate = open[end].date;
    // A donor's entire release schedule must have been observable before the target begins.
    const donors = disjoint(settlements.filter((row) => row.markDate < from));
    const policies = Object.fromEntries(SIGNALS.map((key) => {
      const signal = actual[key];
      const placebo = (lags) => run("calendarReserve", lags);
      const rotations = signal.releaseLags.slice(1).map((_, i) => placebo(rotate(signal.releaseLags, i + 1)));
      const seasonal = rotations.filter((_, i) => (i + 1) % 12 === 0);
      const prior = donors.map((row) => placebo(row.policies[key].signal.releaseLags));
      return [key, { signal,
        endValueDeltaVsArrivalPercent: gain(signal.endingValueCents, reference.endingValueCents),
        matchedHistorical: compare(signal, rotations), seasonalHistorical: compare(signal, seasonal),
        frozenPrior: compare(signal, prior) }];
    }));
    settlements.push({ from, until, markDate, donorCount: donors.length, lastDonorMarkDate: donors.at(-1)?.markDate ?? null, policies });
  }
  const period = (from, before = null) => settlements.filter((row) => row.from >= from && (!before || row.markDate < before));
  const holdout = period(start(testYear));
  return {
    version: "top-up-timing-control-v1", rule, cohorts: settlements, skipped,
    holdout: { rolling: summarize(holdout), disjoint: summarize(disjoint(holdout)) },
    phases: Object.fromEntries([["development", fromYear, testYear], ["test", testYear, confirmationYear],
      ["confirmation", confirmationYear, null]].map(([key, first, last]) => {
      const rows = period(start(first), last ? start(last) : null);
      return [key, { rolling: summarize(rows), disjoint: summarize(disjoint(rows)) }];
    }))
  };
}

module.exports = { buildTopUpTimingControl };
