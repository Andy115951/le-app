const LOOKBACK = 252;
const VXN_LOOKBACK = 504;
const VXN_MIN_OBSERVATIONS = Math.ceil(VXN_LOOKBACK * 0.9);
const HORIZONS = [22, 126, 252];

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function validate(options) {
  const { sessions, evaluationStart, evaluationEnd, drawdownPercent, vxnThreshold, vxnHighPercentile = 90 } = options;
  if (!isDate(evaluationStart) || !isDate(evaluationEnd) || evaluationStart > evaluationEnd) {
    throw new Error("Provide an ordered evaluationStart and evaluationEnd (YYYY-MM-DD)");
  }
  if (!Number.isFinite(vxnHighPercentile) || vxnHighPercentile <= 0 || vxnHighPercentile >= 100) {
    throw new Error("Provide a vxnHighPercentile between 0 and 100");
  }
  if (!Number.isFinite(drawdownPercent) || drawdownPercent <= 0 || drawdownPercent >= 100) {
    throw new Error("Provide a drawdownPercent between 0 and 100");
  }
  if (vxnThreshold !== undefined && (!Number.isFinite(vxnThreshold) || vxnThreshold <= 0)) {
    throw new Error("Provide a positive vxnThreshold for the optional fixed-point comparison");
  }
  if (!Array.isArray(sessions) || !sessions.length) throw new Error("Provide QQQ sessions");
  sessions.forEach(function (row, i) {
    const prev = sessions[i - 1];
    if (!isDate(row?.date) || (prev && prev.date >= row.date) ||
        !Number.isFinite(row.adjustedClose) || row.adjustedClose <= 0) {
      throw new Error("Expected strictly ordered sessions with valid dates and positive adjusted closes at row " + (i + 1));
    }
    const vxn = row.vxn;
    if (vxn != null && (!Number.isFinite(vxn.value) || vxn.value <= 0 ||
        !isDate(vxn.observedOn) || !isDate(vxn.availableOn) ||
        vxn.observedOn > vxn.availableOn || vxn.availableOn > row.date ||
        (vxn.observedOn !== row.date && vxn.observedOn !== prev?.date))) {
      throw new Error("Expected a VXN value known by signal time and observed this or the previous session at row " + (i + 1));
    }
  });
}

function percent(value, base) {
  return (value - base) / base * 100;
}

function rounded(value) {
  return Number(value.toFixed(4));
}

function quantile(sorted, fraction) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * fraction;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  return rounded(sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo));
}

function selectNonoverlapping(events) {
  let lastExit = -1;
  return events.filter(function (event) {
    if (event.entryIndex <= lastExit) return false;
    lastExit = event.exitIndex;
    return true;
  });
}

function summarize(events) {
  const nonoverlapping = selectNonoverlapping(events);
  const up = events.filter(function (event) { return event.returnPercent > 0; }).length;
  const nonoverlappingUp = nonoverlapping.filter(function (event) { return event.returnPercent > 0; }).length;
  const returns = events.map(function (event) { return event.returnPercent; }).sort((a, b) => a - b);
  const downside = events.map(function (event) { return event.worstFromEntryPercent; }).sort((a, b) => a - b);
  return {
    samples: events.length,
    up,
    historicalUpRatePercent: events.length ? rounded(up / events.length * 100) : null,
    nonoverlappingSamples: nonoverlapping.length,
    nonoverlappingUpRatePercent: nonoverlapping.length ? rounded(nonoverlappingUp / nonoverlapping.length * 100) : null,
    medianReturnPercent: quantile(returns, 0.5),
    p10ReturnPercent: quantile(returns, 0.1),
    p10WorstFromEntryPercent: quantile(downside, 0.1)
  };
}

function rankVxn(sessions, known, i, vxn) {
  const observationIndex = vxn.observedOn === sessions[i].date ? i : i - 1;
  if (observationIndex < VXN_LOOKBACK) return null;
  let observations = 0;
  let lower = 0;
  for (let j = observationIndex - VXN_LOOKBACK; j < observationIndex; j++) {
    const value = known.get(sessions[j].date);
    if (value === undefined) continue;
    observations++;
    if (value < vxn.value) lower++;
  }
  if (observations < VXN_MIN_OBSERVATIONS) return null;
  return { percentile: lower / observations * 100, observations };
}

function compare(events, isHigh) {
  const high = events.filter(isHigh);
  const low = events.filter((event) => !isHigh(event));
  const disjoint = selectNonoverlapping(events);
  const highStats = summarize(high);
  const lowStats = summarize(low);
  const baseline = summarize(events);
  function delta(a, b) {
    return a === null || b === null ? null : rounded(a - b);
  }
  return {
    upRateDifferenceVsCoveredDrawdownPoints: delta(highStats.historicalUpRatePercent, baseline.historicalUpRatePercent),
    upRateDifferenceHighVsLowPoints: delta(highStats.historicalUpRatePercent, lowStats.historicalUpRatePercent),
    medianReturnDifferenceHighVsLowPoints: delta(highStats.medianReturnPercent, lowStats.medianReturnPercent),
    sharedNonoverlapping: {
      high: summarize(disjoint.filter(isHigh)),
      low: summarize(disjoint.filter((event) => !isHigh(event)))
    }
  };
}

function buildDrawdownVxnStudy(options) {
  validate(options);
  const { sessions, evaluationStart, evaluationEnd, drawdownPercent, vxnThreshold, vxnHighPercentile = 90 } = options;
  const useFixedThreshold = vxnThreshold !== undefined;
  const prices = sessions.map(function (row) { return row.adjustedClose; });
  const known = new Map();
  const triggers = {
    allCoveredSessions: [], drawdownOnly: [], drawdownPercentileCovered: [],
    percentileHigh: [], percentileLow: [], percentileMissing: [],
    ...(useFixedThreshold ? { drawdownVxnCovered: [], fixedHigh: [], fixedLow: [] } : {})
  };
  let armed = false;
  let eligibleSessions = 0;
  let coveredSessions = 0;

  for (let i = 0; i < sessions.length && sessions[i].date <= evaluationEnd; i++) {
    const row = sessions[i];
    if (row.vxn) known.set(row.vxn.observedOn, row.vxn.value);
    if (i < LOOKBACK - 1) continue;
    const peak = Math.max(...prices.slice(i - LOOKBACK + 1, i + 1));
    const drawdown = -percent(row.adjustedClose, peak);
    const inEvaluation = row.date >= evaluationStart;
    const covered = row.vxn != null;
    const trigger = { index: i, drawdown, vxn: row.vxn ?? null };
    if (inEvaluation) {
      eligibleSessions++;
      if (covered) {
        coveredSessions++;
        triggers.allCoveredSessions.push(trigger);
      }
    }
    if (row.adjustedClose > peak * (1 - drawdownPercent / 100)) {
      armed = true;
    } else if (armed) {
      armed = false;
      if (!inEvaluation) continue;
      const rank = covered ? rankVxn(sessions, known, i, row.vxn) : null;
      trigger.vxnRank = rank;
      trigger.percentileHigh = rank ? rank.percentile >= vxnHighPercentile : null;
      triggers.drawdownOnly.push(trigger);
      if (rank) {
        triggers.drawdownPercentileCovered.push(trigger);
        triggers[trigger.percentileHigh ? "percentileHigh" : "percentileLow"].push(trigger);
      } else {
        triggers.percentileMissing.push(trigger);
      }
      if (useFixedThreshold) {
        trigger.fixedHigh = covered ? row.vxn.value >= vxnThreshold : null;
        if (covered) {
          triggers.drawdownVxnCovered.push(trigger);
          triggers[trigger.fixedHigh ? "fixedHigh" : "fixedLow"].push(trigger);
        }
      }
    }
  }

  const horizons = HORIZONS.map(function (holdingSessions) {
    const outcomeGroups = Object.fromEntries(Object.entries(triggers).map(function ([key, signals]) {
      const events = [];
      for (const { index, drawdown, vxn, vxnRank, percentileHigh, fixedHigh } of signals) {
        const entryIndex = index + 1;
        const exitIndex = entryIndex + holdingSessions;
        if (!sessions[exitIndex] || sessions[exitIndex].date > evaluationEnd) continue;
        events.push({
          signalDate: sessions[index].date,
          entryDate: sessions[entryIndex].date,
          exitDate: sessions[exitIndex].date,
          entryIndex,
          exitIndex,
          signalDrawdownPercent: rounded(drawdown),
          vxn,
          vxnRank,
          percentileHigh,
          ...(useFixedThreshold ? { fixedHigh } : {}),
          returnPercent: percent(prices[exitIndex], prices[entryIndex]),
          worstFromEntryPercent: percent(Math.min(...prices.slice(entryIndex, exitIndex + 1)), prices[entryIndex])
        });
      }
      return [key, events];
    }));
    const groups = Object.fromEntries(Object.entries(outcomeGroups).map(function ([key, events]) {
      return [key, {
        ...summarize(events),
        matureSignalYears: new Set(events.map((event) => event.signalDate.slice(0, 4))).size,
        signalsWithoutMatureOutcome: triggers[key].length - events.length,
        ...(key !== "drawdownOnly" ? {} : { events: events.map(function ({ entryIndex, exitIndex, ...event }) {
          return {
            ...event,
            vxnRank: event.vxnRank ? { ...event.vxnRank, percentile: rounded(event.vxnRank.percentile) } : null,
            returnPercent: rounded(event.returnPercent),
            worstFromEntryPercent: rounded(event.worstFromEntryPercent)
          };
        }) })
      }];
    }));
    return {
      holdingSessions,
      groups,
      percentileComparison: compare(outcomeGroups.drawdownPercentileCovered, (event) => event.percentileHigh),
      ...(useFixedThreshold ? { fixedComparison: compare(outcomeGroups.drawdownVxnCovered, (event) => event.fixedHigh) } : {})
    };
  });

  return {
    version: "qqq-drawdown-vxn-study-v3",
    evaluationStart,
    evaluationEnd,
    rule: {
      drawdownPercent,
      lookbackSessions: LOOKBACK,
      vxnHighPercentile,
      vxnLookbackSessions: VXN_LOOKBACK,
      vxnMinimumObservations: VXN_MIN_OBSERVATIONS,
      ...(useFixedThreshold ? { vxnThreshold } : {})
    },
    coverage: { eligibleSessions, coveredSessions },
    horizons
  };
}

module.exports = { buildDrawdownVxnStudy, isDate, rankVxn, validateDrawdownVxnInput: validate };
