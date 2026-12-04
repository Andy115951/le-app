const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");
const { roundReviewLags } = require("./top-up-review-round-lags");

const RULES = ["dropOne", "releasePrior", "releaseAndBuyDeeper"];
const PREMIUM = 10, EPS = 1e-8;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const mean = (values) => values.length ? sum(values) / values.length : null;

function traceReviewAccess(rows, arrivals, lot, protocol, lags, reservePercents) {
  const first = arrivals[0].index;
  const dailyRelease = new Map();
  const add = (i, amount) => dailyRelease.set(i, (dailyRelease.get(i) ?? 0) + amount);
  for (const [i, { index }] of arrivals.entries()) {
    const lag = lags[i];
    const tail = Math.floor(lot * (reservePercents?.[i] ?? protocol.reservePercent) / 100);
    add(index, lot - (lag ? tail : 0));
    if (lag) add(index + lag, tail);
  }
  let remaining = 0;
  const amounts = rows.map(({ headroom, minOrderCents }, i) => {
    remaining += dailyRelease.get(first + i) ?? 0;
    const fill = Math.min(remaining, headroom);
    if (fill < minOrderCents) return 0;
    remaining -= fill;
    return fill;
  });
  return { amounts, invested: sum(amounts) };
}

function priceRoundAccess(rows, reviews, protocol, lot, mark) {
  const originalDrop = reviews.map(({ index }) => rows[index].bucket === "drop");
  const patterns = reviews.length === 1 ? [[0], [1]] : [[0, 0], [0, 1], [1, 0], [1, 1]];
  const principal = lot * reviews.length;
  const scenarios = patterns.map((offsets) => {
    const arrivals = reviews.map(({ index, level }, i) => ({ level, index: index + offsets[i] }));
    const first = arrivals[0].index, last = arrivals.at(-1).index;
    if (last > mark) return { offsets, status: "unmatched_principal" };
    const span = rows.slice(first, mark + 1);
    const sameDay = arrivals.length > 1 && first === last;
    const trace = (lags) => {
      const actual = traceReviewAccess(span, arrivals, lot, protocol, lags);
      if (!sameDay) {
        const deposits = new Set(arrivals.map(({ index }) => index));
        const plan = span.map((row, i) => ({ ...row, i, deposit: deposits.has(first + i) }));
        const check = fillTrace(plan, lot, protocol, lags);
        if (check.invested !== actual.invested || check.amounts.some((amount, i) => amount !== actual.amounts[i])) {
          throw new Error("Distinct review receipts must reproduce the existing queue");
        }
      }
      return actual;
    };
    const base = trace(reviews.map(() => 0));
    const decisions = [originalDrop, arrivals.map(({ index }) => rows[index].bucket === "drop")];
    const comparison = decisions.map((flags) => Object.fromEntries(RULES.map((rule) => {
      const lags = roundReviewLags(arrivals, flags, rule), actual = trace(lags);
      if (base.invested !== principal || actual.invested !== principal) return [rule, null];
      const { earliestUnits, candidateUnits, movedUnits } = costExposure([span.map(({ date, nav }, i) =>
        ({ date, nav, earliestCents: base.amounts[i], candidateCents: actual.amounts[i] }))]);
      return [rule, { lags, edgePercent: netEdge(100 * (candidateUnits / earliestUnits - 1),
        movedUnits / earliestUnits, 0, PREMIUM, 0) }];
    })));
    return { offsets, sameDay, principalCents: principal, arrivalDates: arrivals.map(({ index }) => rows[index].date),
      status: comparison.every((arm) => Object.values(arm).every(Boolean)) ? "matched" : "unmatched_principal",
      locked: comparison[0], refreshed: comparison[1] };
  });
  return { scenarios, status: scenarios.every(({ status }) => status === "matched") ? "matched" : "incomplete_pair" };
}

function summarizeRoundAccess(cases) {
  const ready = cases.map(({ roundAccess }) => roundAccess).filter(Boolean);
  const matched = ready.filter(({ status }) => status === "matched");
  const summary = (mode, rule) => {
    const picks = matched.map(({ scenarios }) => scenarios.map((scenario) => scenario[mode][rule].edgePercent));
    const weakest = picks.map((values) => Math.min(...values));
    const omissions = weakest.length > 1 ? weakest.map((_, i) => mean(weakest.filter((__, j) => j !== i))) : [];
    return { onTimePercent: mean(picks.map((values) => values[0])), weakestPercent: mean(weakest),
      bestPercent: mean(picks.map((values) => Math.max(...values))), positiveUnderEverySchedule: weakest.filter((v) => v > EPS).length,
      weakestLeaveOneOutPercent: omissions.length ? Math.min(...omissions) : null };
  };
  return { matchedRounds: matched.length, incompleteRounds: ready.length - matched.length,
    roundsWithSameDayScenario: matched.filter(({ scenarios }) => scenarios.some(({ sameDay }) => sameDay)).length,
    outcome: Object.fromEntries(["locked", "refreshed"].map((mode) => [mode,
      Object.fromEntries(RULES.map((rule) => [rule, summary(mode, rule)]))])) };
}

module.exports = { priceRoundAccess, traceReviewAccess, summarizeRoundAccess };
