const { fillTrace } = require("./top-up-burst-study");
const { firstActionableDay, LAGS } = require("./top-up-actionable-payoffs");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");

const DAY_MS = 86_400_000, EPS = 1e-8;

function summarizeAssignments(choices, required) {
  const memo = new Map();
  const visit = (i, remaining) => {
    if (remaining.every((count) => count === 0)) return { count: 1, sum: 0, min: 0, max: 0 };
    if (remaining.reduce((sum, count) => sum + count, 0) > choices.length - i) return null;
    const key = `${i}:${remaining.join(",")}`;
    if (memo.has(key)) return memo.get(key);
    let count = 0, sum = 0, min = Infinity, max = -Infinity;
    const add = (tail, value) => {
      if (!tail) return;
      count += tail.count;
      sum += tail.sum + value * tail.count;
      min = Math.min(min, tail.min + value);
      max = Math.max(max, tail.max + value);
    };
    add(visit(i + 1, remaining), 0);
    for (const [type, edge] of choices[i].entries()) {
      if (!remaining[type] || edge === null) continue;
      const after = [...remaining];
      after[type]--;
      add(visit(i + 1, after), edge);
    }
    const result = count ? { count, sum, min, max } : null;
    memo.set(key, result);
    return result;
  };
  return visit(0, required);
}

function waitAlternative(days, lot, protocol, base, choice, lag) {
  if (choice === null) return null;
  const release = choice + lag;
  if (release >= days.length) return null;
  const moved = fillTrace(days, lot, protocol, [release]);
  if (moved.invested !== lot) return null;
  const dealing = [lag], calendar = [lag], first = Date.parse(days[choice].date);
  for (const [i, cents] of moved.amounts.entries()) {
    const delta = cents - base.amounts[i];
    if (delta === 0) continue;
    dealing.push(i - choice, delta);
    calendar.push((Date.parse(days[i].date) - first) / DAY_MS, delta);
  }
  if (dealing.length === 1) return null;
  return { dealing: dealing.join(","), calendar: `${dealing.join(",")}|${calendar.join(",")}`,
    localEdge: priceSparseFriction(days, lot, protocol, [release], false).netAt10BpsPercent };
}

function auditMatchedWaitDates({ plan, lot, protocol, lags, observedEdgePercent }) {
  const starts = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  if (!starts.length || starts.length !== lags.length || !Number.isFinite(observedEdgePercent)) {
    throw new Error("Matched wait dates need equal, mature extra principal");
  }
  const fullBase = fillTrace(plan, lot, protocol, [0]);
  if (fullBase.invested !== lot * starts.length) throw new Error("The full baseline must settle every lot");
  const fullUnits = fullBase.markedFundCents / plan.at(-1).nav;
  const months = starts.map((start, i) => {
    const days = plan.slice(start, starts[i + 1]).map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
    if (days.length < LAGS.at(-1)) throw new Error("Need a complete window for each matched wait date");
    const base = fillTrace(days, lot, protocol, [0]);
    if (base.invested !== lot) throw new Error("Matched wait dates need an isolated baseline for each lot");
    const choice = firstActionableDay(days, lot, protocol);
    // Local net percentages add in baseline-unit weights, not in equal month weights.
    const weight = (base.markedFundCents / days.at(-1).nav) / fullUnits;
    const alternatives = new Map(LAGS.slice(1).map((lag) => {
      const value = waitAlternative(days, lot, protocol, base, choice, lag);
      return [lag, value && { ...value, edge: value.localEdge * weight }];
    }));
    const actual = lags[i] > 0 && choice !== null ? alternatives.get(lags[i] - choice) : null;
    if (lags[i] > 0 && !actual) throw new Error("A matched wait must move fills from the first actionable date");
    return { year: days[0].date.slice(0, 4), actual, alternatives };
  });
  const rebuilt = months.reduce((sum, { actual }) => sum + (actual?.edge ?? 0), 0);
  if (Math.abs(rebuilt - observedEdgePercent) > EPS) throw new Error("Isolated wait payoffs must reconcile to the full replay");
  const years = [...new Set(months.map(({ year }) => year))];
  const summarize = (basis) => {
    let rearrangements = 1n, mean = 0, min = 0, max = 0, swappableYears = 0;
    for (const year of years) {
      const sample = months.filter((month) => month.year === year);
      const counts = new Map();
      for (const { actual } of sample) {
        if (actual) counts.set(actual[basis], (counts.get(actual[basis]) ?? 0) + 1);
      }
      if (!counts.size) continue;
      const signatures = [...counts.keys()];
      const choices = sample.map(({ alternatives }) => {
        const bySignature = new Map([...alternatives.values()].flatMap((value) => value ? [[value[basis], value.edge]] : []));
        return signatures.map((key) => bySignature.get(key) ?? null);
      });
      const matched = summarizeAssignments(choices, [...counts.values()]);
      if (!matched) throw new Error("The observed monthly schedule must be part of its own matched controls");
      if (matched.count > 1) swappableYears++;
      rearrangements *= BigInt(matched.count);
      mean += matched.sum / matched.count;
      min += matched.min;
      max += matched.max;
    }
    if (rebuilt < min - EPS || rebuilt > max + EPS) throw new Error("The reconstructed wait payoff must be in the matched range");
    return { rearrangements: rearrangements.toString(), swappableYears,
      meanEdgePercent: mean, observedMinusMeanPoints: observedEdgePercent - mean, minEdgePercent: min, maxEdgePercent: max };
  };
  return { scope: "within_year_cash_flow_matched_date_control_not_a_significance_test",
    waits: lags.filter((lag) => lag > 0).length, observedEdgePercent,
    dealing: summarize("dealing"), calendar: summarize("calendar") };
}

module.exports = { auditMatchedWaitDates, summarizeAssignments };
