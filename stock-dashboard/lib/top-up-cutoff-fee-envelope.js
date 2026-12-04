const PREMIUMS = [0, 5, 10, 25, 50], EPS = 1e-8;

function auditCutoffFeeEnvelope(panelsAt, keys, { solve, worstWitness, checkWitnessPrice }, atTen) {
  const byPremium = Object.fromEntries(PREMIUMS.map((premium) => {
    const panels = panelsAt(premium);
    const training = panels.filter(({ id }) => id.startsWith("transfer:"));
    const holdout = panels.filter(({ id }) => id.startsWith("southern:"));
    if (training.length === 0 || holdout.length === 0) throw new Error("The fee envelope needs distinct training and validation cohorts");
    const score = (cancelOne) => {
      const key = cancelOne ? "oneSharedSkip" : "allCutoffs";
      const pooledHindsight = premium === 10 && atTen ? atTen[key] : solve(panels, keys, cancelOne);
      const trained = solve(training, keys, cancelOne);
      const southernHindsight = solve(holdout, keys, cancelOne);
      if (pooledHindsight.upperPercent > Math.min(trained.upperPercent, southernHindsight.upperPercent) + EPS) {
        throw new Error("A joint ceiling must not exceed either standalone ceiling");
      }
      const actual = worstWitness(holdout, trained.weights, cancelOne);
      checkWitnessPrice(actual, trained.weights);
      return { pooledHindsight, trained, southernHindsight, southern: { edgePercent: actual.edgePercent, cohort: actual.panel.id,
        missed: actual.missed.map((i) => actual.panel.months[i]),
        cancelled: actual.cancelled === null ? null : actual.panel.months[actual.cancelled] } };
    };
    return [premium, { allCutoffs: score(false), oneSharedSkip: score(true) }];
  }));
  for (const key of ["allCutoffs", "oneSharedSkip"]) {
    for (const [i, premium] of PREMIUMS.entries()) {
      if (!i) continue;
      const before = byPremium[PREMIUMS[i - 1]][key], after = byPremium[premium][key];
      if (["pooledHindsight", "trained", "southernHindsight"].some((name) =>
        after[name].upperPercent > before[name].upperPercent + EPS)) {
        throw new Error("A higher moved-fill premium cannot raise the fitted maximin ceiling");
      }
    }
  }
  return { scope: "fixed_signals_reoptimized_historical_whole_rule_weights_by_hypothetical_cost", byPremium };
}

module.exports = { auditCutoffFeeEnvelope };
