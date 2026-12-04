const LIMITS = [0, 1, 2, 4, 8], EPS = 1e-8;

function auditCutoffMissEnvelope(panels, keys, { solve, worstWitness, checkWitnessPrice }) {
  const training = panels.filter(({ id }) => id.startsWith("transfer:"));
  const holdout = panels.filter(({ id }) => id.startsWith("southern:"));
  if (!training.length || !holdout.length) throw new Error("The missed-cutoff audit needs distinct training and validation cohorts");
  const evaluate = (weights, cancelOne, maxMissed) => {
    const actual = worstWitness(holdout, weights, cancelOne, maxMissed);
    checkWitnessPrice(actual, weights);
    return { edgePercent: actual.edgePercent, cohort: actual.panel.id, missed: actual.missed.map((i) => actual.panel.months[i]),
      cancelled: actual.cancelled === null ? null : actual.panel.months[actual.cancelled] };
  };
  const fit = (sample, label, cancelOne, maxMissed) => {
    try {
      return solve(sample, keys, cancelOne, maxMissed);
    } catch (error) {
      throw new Error(`Miss limit ${maxMissed}, ${label}, skip=${cancelOne}: ${error.message}`, { cause: error });
    }
  };
  const byLimit = {};
  for (const maxMissed of LIMITS) {
    byLimit[maxMissed] = Object.fromEntries([false, true].map((cancelOne) => {
      const key = cancelOne ? "oneSharedSkip" : "noSkip";
      const pooledHindsight = fit(panels, "pooled", cancelOne, maxMissed);
      const earlier = fit(training, "earlier", cancelOne, maxMissed);
      const frozenOnTimeWeights = byLimit[0]?.[key].earlier.weights ?? earlier.weights;
      return [key, { pooledHindsight, earlier, fittedSouthern: evaluate(earlier.weights, cancelOne, maxMissed),
        onTimeFitSouthern: evaluate(frozenOnTimeWeights, cancelOne, maxMissed) }];
    }));
  }
  for (const key of ["noSkip", "oneSharedSkip"]) {
    for (const [i, limit] of LIMITS.entries()) {
      if (!i) continue;
      const before = byLimit[LIMITS[i - 1]][key], after = byLimit[limit][key];
      if (["pooledHindsight", "earlier"].some((k) => after[k].upperPercent > before[k].upperPercent + EPS) ||
          after.onTimeFitSouthern.edgePercent > before.onTimeFitSouthern.edgePercent + EPS) {
        throw new Error("Allowing more missed cutoffs cannot raise a worst-case bound or a frozen worst outcome");
      }
    }
  }
  return { scope: "historical_fixed_whole_rule_weights_with_bounded_first_cutoff_misses_not_probability", byLimit };
}

module.exports = { auditCutoffMissEnvelope };
