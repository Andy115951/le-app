const { fitPayoffs, fitYearHeldCheckpoint, checkpointRelease } = require("./top-up-entry-payoff");

function fitDiscreteCheckpoints(samples, lags, margins) {
  // The checkpoint solver operates on ordinal nodes; elapsed dealing-day offsets are separate.
  if (lags.length !== 6 || lags[0] !== 0 || lags.some((lag, i) => !Number.isInteger(lag) || (i && lag <= lags[i - 1])) ||
      samples.some(({ y, snapshots }) => y?.length !== lags.length || snapshots?.length !== lags.length - 1)) {
    throw new Error("Use six ordered release checkpoints with matched training labels");
  }
  const aligned = samples.filter(({ date, markDate }) => date.slice(0, 4) === markDate.slice(0, 4));
  const held = Object.fromEntries(margins.map((margin) => [margin, fitYearHeldCheckpoint(samples, margin)]));
  if (Object.values(held).some((fit) => fit.status !== "trained" || fit.trainingLots !== aligned.length)) {
    throw new Error("Discrete checkpoints need four settled training years with matched samples");
  }
  return { staticFit: fitPayoffs(aligned, lags), rules: Object.fromEntries(Object.entries(held)
    .map(([margin, fit]) => [margin, fit.crossFitted])), completeLots: aligned.length,
    removedCrossYearLots: samples.length - aligned.length };
}

function releaseAtCheckpoint(rules, snapshots, lags, margin = 0, frozen = false) {
  if (lags.length !== rules.length + 1 || snapshots.length !== rules.length) {
    throw new Error("One known-close feature vector is required at each nonterminal checkpoint");
  }
  return lags[checkpointRelease(rules, frozen ? snapshots.map(() => snapshots[0]) : snapshots, margin)];
}

module.exports = { fitDiscreteCheckpoints, releaseAtCheckpoint };
