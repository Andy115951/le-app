const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");

const LIMIT = 20000, EPS = 1e-8;

function* uniqueSchedules(lags, groups, limit = LIMIT) {
  const active = [...lags];
  const counts = groups.map((group) => {
    const counts = new Map();
    for (const i of group) counts.set(lags[i], (counts.get(lags[i]) ?? 0) + 1);
    return counts;
  });
  let emitted = 0;
  function* assign(groupIndex, position) {
    if (groupIndex === groups.length) {
      if (++emitted > limit) throw new Error("Too many duration assignments for exact enumeration");
      yield [...active];
      return;
    }
    const group = groups[groupIndex];
    if (position === group.length) return yield* assign(groupIndex + 1, 0);
    for (const [value, count] of counts[groupIndex]) {
      if (!count) continue;
      active[group[position]] = value;
      counts[groupIndex].set(value, count - 1);
      yield* assign(groupIndex, position + 1);
      counts[groupIndex].set(value, count);
    }
  }
  yield* assign(0, 0);
}

function rankWaitDurations({ lags, lot, plan, protocol }) {
  const dates = plan.filter(({ deposit }) => deposit).map(({ date }) => date);
  if (dates.length !== lags.length || lags.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > protocol.waitSessions)) {
    throw new Error("Rank durations only on the same dated, mature funding schedule");
  }
  const waited = lags.flatMap((lag, i) => lag ? [i] : []);
  const byYear = new Map();
  for (const i of waited) {
    const year = dates[i].slice(0, 4);
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(i);
  }
  const price = (schedule) => priceSparseFriction(plan, lot, protocol, schedule, false)?.netAt10BpsPercent ?? null;
  const observed = price(lags);
  if (observed === null) return { status: "unmatched_observed_principal", waited: waited.length };
  const summarize = (groups) => {
    let schedules = 0, unpriced = 0, beatObserved = 0, tiedObserved = 0, total = 0;
    let smallest = Infinity, largest = -Infinity;
    for (const schedule of uniqueSchedules(lags, groups)) {
      schedules++;
      const score = price(schedule);
      if (score === null) { unpriced++; continue; }
      if (score > observed + EPS) beatObserved++;
      else if (Math.abs(score - observed) <= EPS) tiedObserved++;
      smallest = Math.min(smallest, score);
      largest = Math.max(largest, score);
      total += score;
    }
    const complete = !unpriced;
    return { schedules, unpriced, beatObserved, tiedObserved,
      meanEdgePercent: complete ? total / schedules : null,
      minEdgePercent: complete ? smallest : null, maxEdgePercent: complete ? largest : null };
  };
  return { waited: waited.length, observedEdgePercent: observed,
    allWaitedDates: summarize([waited]), withinYear: summarize([...byYear.values()]) };
}

module.exports = { rankWaitDurations, uniqueSchedules };
