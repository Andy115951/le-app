const EPS = 1e-8;
const MAX_EXACT_DATES = 8;

function effectiveAvailabilityDates(windows, checkpoints) {
  const dates = new Set();
  for (const { index, payoffs } of windows) {
    for (let i = 0; i < checkpoints; i++) {
      const bit = 2 ** (checkpoints - 1 - i);
      if (payoffs.some((value, mask) => !(mask & bit) && Math.abs(value - payoffs[mask | bit]) > EPS)) dates.add(index + i);
    }
  }
  return [...dates].sort((a, b) => a - b);
}

function prioritizeVxnEvidence(windows, checkpoints, describeDate) {
  if (!windows.length) return null;
  const effective = effectiveAvailabilityDates(windows, checkpoints);
  const scope = "historical_timestamp_checklist_not_evidence_or_trade_signal";
  if (effective.length > MAX_EXACT_DATES) return { scope, status: "too_many_effective_dates", effectiveDates: effective.length };
  const dates = effective.map(describeDate);
  const bits = new Map(effective.map((day, i) => [day, 2 ** i]));
  const paths = windows.map(({ index, payoffs }) => ({ payoffs, flags: Array.from({ length: checkpoints }, (_, i) => bits.get(index + i) ?? 0) }));
  const edges = Array.from({ length: 2 ** effective.length }, (_, world) => paths.reduce((sum, { flags, payoffs }) => {
    const mask = flags.reduce((value, bit) => 2 * value + Number(Boolean(world & bit)), 0);
    return sum + payoffs[mask];
  }, 0) / windows.length);
  const signs = edges.map((edge) => edge > EPS ? "positive" : edge < -EPS ? "negative" : "tie");
  const memo = new Map();
  const solve = (asked, answers) => {
    const code = `${asked}/${answers}`, saved = memo.get(code);
    if (saved) return saved;
    const worlds = edges.flatMap((_, world) => (world & asked) === answers ? [world] : []);
    const outcomes = [...new Set(worlds.map((world) => signs[world]))].sort();
    const subset = worlds.map((world) => edges[world]);
    const result = { historicalEdgeRangePercent: [Math.min(...subset), Math.max(...subset)], outcomes, worstAdditionalChecks: 0, next: [] };
    if (outcomes.length > 1) {
      result.worstAdditionalChecks = Infinity;
      for (const [i, day] of effective.entries()) {
        const bit = bits.get(day);
        if (asked & bit) continue;
        const lag1 = solve(asked | bit, answers), lag0 = solve(asked | bit, answers | bit);
        const worstChecks = 1 + Math.max(lag1.worstAdditionalChecks, lag0.worstAdditionalChecks);
        const summarize = ({ next, ...range }) => ({ ...range, nextDates: next.map(({ decisionDay }) => decisionDay) });
        const choice = { ...dates[i], lag1: summarize(lag1), lag0: summarize(lag0) };
        if (worstChecks < result.worstAdditionalChecks) { result.worstAdditionalChecks = worstChecks; result.next = [choice]; }
        else if (worstChecks === result.worstAdditionalChecks) result.next.push(choice);
      }
    }
    memo.set(code, result);
    return result;
  };
  return { scope, status: "priced", effectiveDates: effective.length, dates, ...solve(0, 0) };
}

module.exports = { effectiveAvailabilityDates, prioritizeVxnEvidence };
