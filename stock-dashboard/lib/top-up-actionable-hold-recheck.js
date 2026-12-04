const { fitPayoffs, estimatesForWait } = require("./top-up-entry-payoff");
const { firstActionableDay } = require("./top-up-actionable-payoffs");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");

const HORIZONS = [3, 5], BINARY = [0, 1], EPS = 1e-8;

function buildRecheckLabels({ navs, receipts, protocol, lot, markDelay, featureAt }) {
  const labels = new Map(HORIZONS.flatMap((horizon) =>
    Array.from({ length: horizon - 1 }, (_, i) => [`${horizon}:${i + 1}`, []])));
  for (const { index, nominal } of receipts) for (const offset of [0, 1]) {
    const windows = navs.map((rows) => rows.slice(index + offset, index + offset + markDelay + 1)
      .map((row, i) => ({ ...row, i, deposit: i === 0 })));
    if (windows.some((days) => days.length !== markDelay + 1)) {
      throw new Error("Recheck labels must settle before the historical training cutoff");
    }
    const [days] = windows;
    const choice = firstActionableDay(days, lot, protocol);
    if (choice === null) throw new Error("Training needs an effective choice with the modeled capacity");
    const payoff = (elapsed) => windows.reduce((sum, plan) => {
      const result = priceSparseFriction(plan, lot, protocol, [choice + elapsed], false);
      if (!result) throw new Error("Releasing earlier must use the same fully invested principal");
      return sum + result.netAt10BpsPercent / windows.length;
    }, 0);
    const date = days[0].date, xFrozen = featureAt(days[choice]);
    const release = Array.from({ length: 6 }, (_, elapsed) => elapsed ? payoff(elapsed) : 0);
    for (const horizon of HORIZONS) for (let elapsed = 1; elapsed < horizon; elapsed++) {
      labels.get(`${horizon}:${elapsed}`).push({ date, weightYear: nominal.slice(0, 4),
        frozen: xFrozen, updated: featureAt(days[choice + elapsed]),
        y: [0, release[horizon] - release[elapsed]] });
    }
  }
  return labels;
}

function fitHoldRecheck(options) {
  const labels = buildRecheckLabels(options);
  return Object.fromEntries(["frozen", "updated"].map((mode) => [mode, new Map([...labels].map(([key, rows]) =>
    [key, fitPayoffs(rows.map(({ date, weightYear, y, [mode]: x }) => ({ date, weightYear, x, y })), BINARY)]))]));
}

function shortenActionableWait({ days, lot, protocol, original, mode, featureAt, continueEdge }) {
  if (!original) return 0;
  const choice = firstActionableDay(days, lot, protocol);
  const horizon = original - choice;
  if (choice === null || ![1, ...HORIZONS].includes(horizon)) throw new Error("Only shorten supported effective waits");
  for (let elapsed = 1; elapsed < horizon; elapsed++) {
    const row = days[choice + (mode === "updated" ? elapsed : 0)];
    if (continueEdge(horizon, elapsed, featureAt(row)) <= EPS) return choice + elapsed;
  }
  return original;
}

function decideHoldRecheck(options, fits) {
  return shortenActionableWait({ ...options, continueEdge: (horizon, elapsed, x) =>
    estimatesForWait(fits[options.mode].get(`${horizon}:${elapsed}`), x, false)[1] });
}

module.exports = { buildRecheckLabels, fitHoldRecheck, shortenActionableWait, decideHoldRecheck };
