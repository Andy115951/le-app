const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");
const { receiptSignalCeiling } = require("./top-up-review-stage-receipt-ceiling");

const PERCENTAGES = [0, 10, 25, 50, 75, 90, 100];
const MOVES = PERCENTAGES.flatMap((p15) => PERCENTAGES.map((p20) => ({ id: `${p15}:${p20}`, p15, p20 })));
const BASE = MOVES[0].id;
const EPS = 1e-8;

function auditStageFractionScreen(panels) {
  const training = panels["pre2015/index"];
  if (!training) throw new Error("Fraction screen needs the earlier index panel");
  const before = (cases, id) => exactMissBudget(cases, id, 0);
  const stressed = (cases, id) => exactMissBudget(cases, id, 1);
  const edge = (outcome, guarded) => outcome?.status === "matched"
    ? outcome[guarded ? "oneRoundRestoredPercent" : "percent"] : -Infinity;
  const best = (read) => MOVES.reduce((pick, { id }) => {
    const percent = read(id);
    return percent > pick.percent + EPS ? { id, percent } : pick;
  }, { id: BASE, percent: 0 });
  const byValuation = (key) => Object.fromEntries(Object.entries(panels).filter(([name]) => name !== "pre2015/index")
    .map(([name, cases]) => [name, { timely: before(cases, key), oneMiss: stressed(cases, key) }]));
  const later = Object.entries(panels).filter(([name]) => /^(common|native)\/(?!index$)/.test(name)).map(([, cases]) => cases);
  const commonFunds = Object.fromEntries(Object.entries(panels).filter(([name]) => /^common\/(?!index$)/.test(name)));
  return { fractionsPercent: PERCENTAGES, rules: MOVES.length, trainingRounds: training.length,
    fitted: Object.fromEntries([false, true].map((guarded) => {
      const measure = guarded ? stressed : before;
      const pick = best((id) => edge(measure(training, id), guarded));
      return [guarded ? "guarded" : "timely", { pick: training.length ? pick : null,
        tests: training.length ? byValuation(pick.id) : null }];
    })),
    hindsightLaterFunds: later.length && later.every((rows) => rows.length) ? Object.fromEntries([false, true].map((guarded) => {
      const measure = guarded ? stressed : before;
      return [guarded ? "guarded" : "timely", best((id) => Math.min(...later.map((cases) => edge(measure(cases, id), guarded))))];
    })) : null,
    receiptSignalCeiling: Object.keys(commonFunds).length && Object.values(commonFunds).every((rows) => rows.length)
      ? receiptSignalCeiling(commonFunds) : null };
}

module.exports = { MOVES, auditStageFractionScreen };
