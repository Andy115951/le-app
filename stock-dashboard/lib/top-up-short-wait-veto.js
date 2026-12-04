const { replaySingleRelease } = require("./qdii-southern-entry-attribution");

const EPS = 1e-8, MIN_DATES = 12, MIN_YEARS = 3, MAX_LAG = 5;
const STATES = ["down:shallow", "down:deep", "notDown:shallow", "notDown:deep"];
const mean = (xs) => xs.length ? xs.reduce((total, v) => total + v, 0) / xs.length : null;

function vetoSamples({ days, direction, depthAt, decide, protocol, excludeYearCrossings = false }) {
  if (!days.length || protocol.waitSessions !== 22 || protocol.reservePercent !== 50) throw new Error("Veto replay needs the half-lot day-22 plan");
  return days.slice(0, -protocol.waitSessions).flatMap((row, i) => {
    const window = days.slice(i, i + protocol.waitSessions + 1);
    const mark = window.at(-1).date;
    if (excludeYearCrossings && row.date.slice(0, 4) !== mark.slice(0, 4)) return [];
    const lag = decide(window.slice(0, MAX_LAG));
    if (!Number.isInteger(lag) || lag < 0 || lag > MAX_LAG) throw new Error("Parent must choose a lag between zero and five");
    const early = replaySingleRelease(window, 0, protocol);
    const parent = lag ? replaySingleRelease(window, lag, protocol) : early;
    if (early.investedCents !== protocol.budgetCents || parent.investedCents !== protocol.budgetCents) return [];
    const { band, episode } = depthAt(row);
    const state = `${direction(row)}:${band === "under10" ? "shallow" : "deep"}`;
    if (!STATES.includes(state)) throw new Error("Need a known prior-close state");
    return [{ date: row.date, mark, i, lag, episode, state, edge: (parent.valueCents / early.valueCents - 1) * 100 }];
  });
}

function fitWaitVeto(samples) {
  return Object.fromEntries(STATES.map((state) => {
    const subset = samples.filter((row) => row.state === state && row.lag > 0);
    const years = new Map();
    for (const row of subset) {
      const key = row.date.slice(0, 4);
      if (!years.has(key)) years.set(key, []);
      years.get(key).push(row.edge);
    }
    const yearMeans = [...years.values()].map(mean);
    const meaningfulYears = [...years.values()].filter((group) => group.length >= MIN_DATES).length;
    const episodes = new Set(subset.map(({ episode }) => episode).filter(Boolean)).size;
    const edge = mean(subset.map((row) => row.edge));
    const equalYear = mean(yearMeans);
    const worstLeaveYearOut = yearMeans.length > 1 ? Math.min(...yearMeans.map((_, i) => mean(yearMeans.filter((__, j) => j !== i)))) : null;
    const pooledAllow = subset.length >= MIN_DATES && edge > EPS;
    const yearAllow = meaningfulYears >= MIN_YEARS && (!state.endsWith(":deep") || episodes >= 3) && equalYear > EPS;
    return [state, { dates: subset.length, meaningfulYears, episodes, meanParentEdgePercent: edge,
      equalYearParentEdgePercent: equalYear, worstLeaveYearOutPercent: worstLeaveYearOut,
      pooledAllow, yearAllow, allow: yearAllow && worstLeaveYearOut !== null && worstLeaveYearOut > EPS }];
  }));
}

function evaluateWaitVeto(samples, rules) {
  const summarize = (rows) => {
    const edge = (key, row) => rules[row.state][key] ? row.edge : 0;
    const policies = Object.fromEntries(["pooledAllow", "yearAllow", "allow"].map((key) => {
      const waits = rows.filter((row) => row.lag && rules[row.state][key]);
      const phases = new Map();
      for (const row of rows) {
        const phase = row.i % 23;
        if (!phases.has(phase)) phases.set(phase, []);
        phases.get(phase).push(edge(key, row));
      }
      const alternatives = [...phases.values()].map(mean);
      const net = rows.reduce((sum, row) => sum + edge(key, row), 0);
      return [key, { waits: waits.length, meanEdgeVsEarliestPercent: mean(rows.map((row) => edge(key, row))),
        meanImprovementVsParentPoints: mean(rows.map((row) => edge(key, row) - row.edge)),
        positivePhaseCount: alternatives.filter((v) => v > EPS).length, phases: alternatives.length,
        worstCancelOneWaitPercent: waits.length ? (net - Math.max(...waits.map((row) => row.edge))) / rows.length : null }];
    }));
    return { lots: rows.length, parentWaits: rows.filter(({ lag }) => lag).length,
      parentMeanEdgeVsEarliestPercent: mean(rows.map((row) => row.edge)), policies };
  };
  return { all: summarize(samples), atLeast10: summarize(samples.filter(({ state }) => state.endsWith(":deep"))) };
}

function replayWaitVeto({ parentTrainMark, calibration, evaluation, direction, depthAt, decide, protocol }) {
  if (!calibration.length || !parentTrainMark || parentTrainMark >= calibration[0].date ||
      Object.values(evaluation).some((days) => !days.length || days[0].date <= calibration.at(-1).date)) {
    throw new Error("Veto testing requires disjoint parent training, calibration and evaluation");
  }
  const input = { direction, depthAt, decide, protocol };
  const samples = vetoSamples({ ...input, days: calibration, excludeYearCrossings: true });
  const rules = fitWaitVeto(samples);
  return { parentTrainMark, calibrationFrom: calibration[0].date, calibrationThrough: calibration.at(-1).date, rules,
    evaluation: Object.fromEntries(Object.entries(evaluation).map(([key, days]) => [
      key, evaluateWaitVeto(vetoSamples({ ...input, days }), rules)
    ])) };
}

module.exports = { vetoSamples, fitWaitVeto, evaluateWaitVeto, replayWaitVeto };
