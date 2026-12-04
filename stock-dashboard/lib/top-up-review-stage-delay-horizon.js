const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");

const DELAY_HORIZONS = [1, 2, 5];
const EPS = 1e-8;

function summarizeDelayHorizon(panels) {
  const training = panels["pre2015/index"];
  const measures = (rows, id) => Object.fromEntries([0, 1, 2].map((budget) => [budget, exactMissBudget(rows, id, budget)]));
  const reports = Object.fromEntries(Object.entries(panels).map(([name, rows]) => [name, { rounds: rows.length,
    results: Object.fromEntries(DELAY_HORIZONS.map((days) => [days, {
      releaseRule: measures(rows, `wait:${days}`),
      cappedHindsight: name.startsWith("common/") ? measures(rows, `oracle:${days}`) : null,
      releasePathsBeyondHorizon: rows.flatMap(({ lanes }) => lanes).filter((lane) => lane[`fifo:${days}`] > days).length
    }])) }]));
  const choose = (guarded) => {
    const pick = { waitDays: 0, percent: 0 };
    if (!training?.length) return null;
    for (const days of DELAY_HORIZONS) {
      const { releaseRule } = reports["pre2015/index"].results[days];
      const result = releaseRule[guarded ? 1 : 0];
      if (result?.status !== "matched") continue;
      const edge = result[guarded ? "oneRoundRestoredPercent" : "percent"];
      if (edge > pick.percent + EPS) Object.assign(pick, { waitDays: days, percent: edge });
    }
    return { ...pick, fixedTransfers: pick.waitDays ? Object.fromEntries(Object.entries(reports)
      .filter(([name]) => name !== "pre2015/index").map(([name, report]) => [name, report.results[pick.waitDays].releaseRule])) : null };
  };
  return { horizons: DELAY_HORIZONS, trainedOnIndexOnly: { timely: choose(false), guarded: choose(true) }, reports };
}

module.exports = { DELAY_HORIZONS, summarizeDelayHorizon };
