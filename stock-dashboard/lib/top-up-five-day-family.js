const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { fxAdjustedLag } = require("./top-up-five-day-fx");

const POLICIES = ["earliest", "fixed1", "fixed3", "fixed5", "normalized1", "vxn1", "vxn3", "vxn5", "regime", "regimeFx14"];
const EPS = 1e-8;

function scoreShortFamily({ plan, direction, fx, fxFit, normalized, vxn, protocol }) {
  if (!plan?.length) return { status: "missing_block" };
  if (fxFit.status !== "trained") return { status: "unavailable_training" };
  if (plan[0].date <= fxFit.parent.trainMark) throw new Error("Family training must end before the first scored deposit");
  const matrix = releaseMatrix(plan, plan.filter(({ deposit }) => deposit), protocol, 5);
  if (matrix.failure) return matrix.failure;
  const decisions = matrix.lots.map(({ active: row }) => {
    const state = direction(row);
    const ranks = vxn.get(row.date);
    if (!normalized.has(row.date) || !ranks) throw new Error("Family comparison requires prior-date signal annotations");
    const elevated = ranks.every((x) => x !== null) && ranks[0] >= 90;
    return { earliest: 0, fixed1: 1, fixed3: 3, fixed5: 5, normalized1: Number(normalized.get(row.date)),
      vxn1: elevated ? 1 : 0, vxn3: elevated ? 3 : 0, vxn5: elevated ? 5 : 0,
      regime: fxFit.parent.fit[state].lag, regimeFx14: fxAdjustedLag(fxFit, { direction: state, fx: fx(row) }) };
  });
  return { status: "priced", mark: matrix.mark, lots: matrix.lots.length, principalCents: matrix.principalCents,
    policies: Object.fromEntries(POLICIES.map((key) => [key, matrix.score(decisions.map((row) => row[key]))])) };
}

function selectShortFamily(full, early, late) {
  if ([full, early, late].some((block) => block.status !== "priced")) return { status: "unpriced_selection_blocks" };
  const edge = (block, key) => block.policies[key].edgeVsEarliestPercent;
  const choose = (predicate) => POLICIES.reduce((best, key) =>
    predicate(key) && edge(full, key) > edge(full, best) + EPS ? key : best, "earliest");
  return { status: "selected", bestPositive: choose(() => true),
    positiveInBoth: choose((key) => edge(early, key) > EPS && edge(late, key) > EPS) };
}

module.exports = { POLICIES, scoreShortFamily, selectShortFamily };
