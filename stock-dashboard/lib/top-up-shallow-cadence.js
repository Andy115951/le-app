const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { prepareBlock } = require("./top-up-threshold-search");

const INTERVALS = [1, 2, 3, 5], LEVELS = [94, 100];
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const range = (values) => [Math.min(...values), Math.max(...values)];

function cadenceInputs(rows, depths, every, offset) {
  const canAct = (i) => i % every === offset;
  return {
    days: rows.map((row, i) => canAct(i) ? row : { ...row, headroom: 0 }),
    // Keep the original dealing-day clock, but a non-check day cannot trigger a positive threshold.
    visibleDepths: depths.map((depth, i) => canAct(i) ? depth : 0)
  };
}

function compareCadence(rows, depths, from, through, lot) {
  const replay = (every, offset) => {
    const { days, visibleDepths } = cadenceInputs(rows, depths, every, offset);
    return prepareBlock(days, visibleDepths, from, through, lot);
  };
  const daily = replay(1, 0);
  if (!daily.months) return { from, through, lot, status: "no_mature_funding_months" };
  const dailyBase = daily.earliestValues();
  const paydays = Object.keys(dailyBase);
  const cadences = INTERVALS.map((every) => {
    const offsets = Array.from({ length: every }, (_, offset) => {
      const block = every === 1 ? daily : replay(every, offset);
      if (block.months !== daily.months || block.mark !== daily.mark) {
        throw new Error("Cadence cannot change funding or terminal valuation");
      }
      const baseline = block.earliestValues();
      const priced = paydays.every((day) => Number.isFinite(dailyBase[day]) && Number.isFinite(baseline[day]));
      const accessByDay = priced ? paydays.map((day) => baseline[day] / dailyBase[day]) : null;
      const access = accessByDay ? mean(accessByDay.map((r) => (r - 1) * 100)) : null;
      const policies = Object.fromEntries(LEVELS.map((bp) => {
        const signal = block.price(bp);
        const timing = signal && accessByDay ? mean(paydays.map((day, i) => signal.phaseEdges[day] * accessByDay[i])) : null;
        return [bp, timing === null ? null : {
          vsOwnEarliestPercent: signal.meanEdgePercent,
          worstPaydayVsOwnEarliestPercent: signal.worstPhaseEdgePercent,
          timingOnDailyBaselinePoints: timing,
          vsDailyEarliestPercent: access + timing,
          meanPlannedWaitDays: signal.meanPlannedTailWaitDays
        }];
      }));
      return { offset, earliestFullyMatchedAcrossPaydays: priced, earliestVsDailyEarliestPercent: access, policies };
    });
    const summary = Object.fromEntries(LEVELS.map((bp) => {
      const all = offsets.map(({ policies }) => policies[bp]);
      return [bp, { pricedOffsets: all.filter(Boolean).length, totalOffsets: offsets.length,
        acrossOffsetMeansVsOwnEarliestPercent: all.every(Boolean) ? mean(all.map((row) => row.vsOwnEarliestPercent)) : null,
        rangeOfOffsetMeansVsOwnEarliestPercent: all.every(Boolean) ? range(all.map((row) => row.vsOwnEarliestPercent)) : null,
        everyOffsetAndPaydayAhead: all.every(Boolean) ? all.every((row) => row.worstPaydayVsOwnEarliestPercent > 1e-9) : null }];
    }));
    return { every, offsets, summary };
  });
  return { from, through, lot, months: daily.months, mark: daily.mark, status: "scored_by_offset", cadences };
}

function auditShallowCadence({ market, rows, lots, from }) {
  const depths = priorDrawdowns(rows, market);
  const through = rows.at(-1).date;
  const ranges = [
    { from: "2020-01-01", through: "2024-12-31" },
    { from: "2025-01-01", through }
  ].filter(({ from: start, through: end }) => start >= from && start <= end);
  return { scope: "historical_recurring_access_sensitivity_no_changes_to_policy",
    intervalsInDealingDays: INTERVALS, thresholdBps: LEVELS,
    comparisons: ranges.flatMap(({ from: start, through: end }) =>
      lots.map((lot) => compareCadence(rows, depths, start, end, lot))) };
}

module.exports = { auditShallowCadence, cadenceInputs, compareCadence };
