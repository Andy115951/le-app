const { fillTrace } = require("./top-up-burst-study");

const MAX = 5, EPS = 1e-8;

function possibleOffsets(checks) {
  const result = [];
  for (const [i, pair] of checks.entries()) {
    if (pair.some((keep) => !keep)) result.push(i + 1);
    if (!pair.some(Boolean)) return result;
  }
  return [...result, MAX];
}

function influenceAt(states, valueAt, index) {
  const bit = 1 << index;
  const value = (mask) => {
    const stop = states.findIndex((pair, i) => !pair[(mask >> i) & 1]);
    return valueAt(stop < 0 ? MAX : stop + 1);
  };
  let span = 0;
  for (let mask = 0; mask < 1 << states.length; mask++) {
    if (!(mask & bit)) span = Math.max(span, Math.abs(value(mask) - value(mask | bit)));
  }
  return span;
}

function latencyRange({ rows, deposits, originalLags, end, budgetCents, protocol, known, earliestValue, conservativeValue,
  includeFillRobustness = false, vintageDecision = null }) {
  const terminal = rows[end].nav;
  const totals = { base: 0, slow: 0, fast: 0, low: 0, high: 0 };
  const fills = { requestedWaits: 0, neverMove: 0, sometimesMove: 0, alwaysMove: 0,
    conservativeMoved: 0, leastMoved: 0, mostMoved: 0 };
  const removable = [];
  const vintageTotals = { low: 0, high: 0 }, priorities = [], vintageRemovable = [];
  let ambiguous = 0, previousCheckThrough = -1;
  for (const [i, deposit] of deposits.entries()) {
    const next = deposits[i + 1]?.index ?? end + 1;
    const lag = originalLags[i];
    if (lag && (lag !== MAX || deposit.index + MAX > end || deposit.index + 1 <= previousCheckThrough)) {
      return { status: "overlapping_checkpoint_dates" };
    }
    if (lag) previousCheckThrough = deposit.index + MAX - 1;
    const states = lag ? Array.from({ length: MAX - 1 }, (_, j) => {
      const offset = j + 1, row = rows[deposit.index + offset];
      return [known(row, deposit, offset, false) === true, known(row, deposit, offset, true) === true];
    }) : [];
    const offsets = lag ? possibleOffsets(states) : [0];
    const fixed = (index) => {
      if (!lag) return 0;
      const first = states.findIndex((pair) => !pair[index]);
      return first < 0 ? MAX : first + 1;
    };
    if (offsets.length > 1) ambiguous++;
    // Fully filling every feasible path before the next deposit makes the lot payoffs additive.
    const plan = rows.slice(deposit.index, next).map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
    const priced = new Map([...new Set([0, ...offsets])].map((offset) => {
      const result = fillTrace(plan, budgetCents, protocol, [offset]);
      return [offset, result.invested === budgetCents ?
        { value: result.markedFundCents * terminal / plan.at(-1).nav, amounts: result.amounts } : null];
    }));
    if ([...priced.values()].some((value) => value === null)) return { status: "cannot_separate_all_release_paths" };
    const base = priced.get(0), choices = offsets.map((offset) => priced.get(offset).value);
    const low = Math.min(...choices);
    totals.base += base.value;
    totals.slow += priced.get(fixed(0)).value;
    totals.fast += priced.get(fixed(1)).value;
    totals.low += low;
    totals.high += Math.max(...choices);
    if (vintageDecision) {
      const restricted = states.map((pair, j) => {
        if (pair[0] === pair[1]) return pair;
        const span = influenceAt(states, (offset) => priced.get(offset).value, j);
        if (span < EPS) return pair;
        const day = rows[deposit.index + j + 1];
        const answer = vintageDecision(day, deposit, j + 1);
        const fixed = typeof answer?.keep === "boolean";
        priorities.push({ date: day.date, fundingDate: deposit.date, span, ...(fixed ? {
          observedOn: answer.observedOn, modeledKeep: answer.keep
        } : {}) });
        return fixed ? [answer.keep, answer.keep] : pair;
      });
      const values = (lag ? possibleOffsets(restricted) : [0]).map((offset) => priced.get(offset).value);
      const vintageLow = Math.min(...values);
      vintageTotals.low += vintageLow;
      vintageTotals.high += Math.max(...values);
      if (lag && includeFillRobustness) vintageRemovable.push(Math.max(0, vintageLow - base.value));
    }
    if (lag && includeFillRobustness) {
      const moved = (offset) => priced.get(offset).amounts.reduce((sum, n, j) => sum + Math.max(0, n - base.amounts[j]), 0);
      const possibilities = offsets.map(moved), least = Math.min(...possibilities), most = Math.max(...possibilities);
      fills.requestedWaits++;
      fills[least ? "alwaysMove" : most ? "sometimesMove" : "neverMove"]++;
      fills.conservativeMoved += moved(fixed(0));
      fills.leastMoved += least;
      fills.mostMoved += most;
      // Each reverted lot keeps its principal and uses its own earliest fills in every lag scenario.
      removable.push(Math.max(0, low - base.value));
    }
  }
  if (!(totals.base > 0) || ![earliestValue, conservativeValue].every(Number.isFinite) ||
      Math.max(Math.abs(totals.base - earliestValue), Math.abs(totals.slow - conservativeValue)) > EPS * totals.base) {
    throw new Error("The publication-lag range must reconcile both the earliest and conservative shared replays");
  }
  const edge = (value) => 100 * (value / totals.base - 1);
  const pct = (key) => edge(totals[key]);
  removable.sort((a, b) => b - a);
  vintageRemovable.sort((a, b) => b - a);
  const principal = deposits.length * budgetCents;
  return { status: "exact_per_lane_lag_sensitivity", ambiguousLots: ambiguous,
    allConservativePercent: pct("slow"), allFastPercent: pct("fast"), lowerPercent: pct("low"), upperPercent: pct("high"),
    ...(vintageDecision ? { vintageConditioning: {
      scope: "prior_calendar_versions_not_cutoff_availability",
      lowerPercent: edge(vintageTotals.low), upperPercent: edge(vintageTotals.high),
      ...(includeFillRobustness ? {
        lowerAfterOneReversionPercent: edge(vintageTotals.low - (vintageRemovable[0] ?? 0)),
        lowerAfterTwoReversionsPercent: edge(vintageTotals.low - (vintageRemovable[0] ?? 0) - (vintageRemovable[1] ?? 0))
      } : {}),
      totalCheckpoints: priorities.length, constrainedCheckpoints: priorities.filter((row) => row.observedOn).length,
      checkpoints: priorities.sort((a, b) => b.span - a.span || a.date.localeCompare(b.date))
        .map(({ span, ...row }) => ({ ...row, maxTogglePoints: 100 * span / totals.base }))
    } } : {}),
    ...(includeFillRobustness ? { fillRobustness: {
      requestedWaits: fills.requestedWaits, neverMove: fills.neverMove, sometimesMove: fills.sometimesMove, alwaysMove: fills.alwaysMove,
      conservativeMovedPrincipalPercent: 100 * fills.conservativeMoved / principal,
      leastMovedPrincipalPercent: 100 * fills.leastMoved / principal, mostMovedPrincipalPercent: 100 * fills.mostMoved / principal,
      lowerAfterOneReversionPercent: edge(totals.low - (removable[0] ?? 0)),
      lowerAfterTwoReversionsPercent: edge(totals.low - (removable[0] ?? 0) - (removable[1] ?? 0))
    } } : {}) };
}

module.exports = { latencyRange, possibleOffsets };
