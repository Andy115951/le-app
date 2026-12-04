const EPS = 1e-8, BASE = "fixed:0:0";
const LOSS_BUDGETS = [0, 0.1, 0.25];
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function markFundedRound(rows, arrivals, lot, purchaseFeeBps, fills, baselineFills, premiumBps) {
  const funds = new Map();
  const first = arrivals[0].index;
  for (const { index } of arrivals) funds.set(index - first, lot + (funds.get(index - first) ?? 0));
  const fee = 1 + purchaseFeeBps / 10000, premium = premiumBps / (10000 + premiumBps);
  let principal = 0, cash = 0, units = 0, earlyWorst = 0, fullWorst = 0, lastReceipt = -Infinity, value = 0;
  rows.forEach(({ nav }, i) => {
    const contribution = funds.get(i) ?? 0;
    if (contribution) lastReceipt = i;
    principal += contribution;
    cash += contribution - fills[i];
    if (cash < 0) throw new Error("A risk trace cannot spend future principal");
    const shifted = Math.max(0, fills[i] - baselineFills[i]);
    units += (fills[i] - shifted * premium) / fee / nav;
    value = cash + units * nav;
    const edge = 100 * (value / principal - 1);
    if (i - lastReceipt <= 5) earlyWorst = Math.min(earlyWorst, edge);
    fullWorst = Math.min(fullWorst, edge);
  });
  if (cash) throw new Error("Risk scoring requires full principal at the shared mark");
  return { earlyWorst, fullWorst, value };
}

function metrics(cases, key) {
  if (!cases.length) return null;
  const paired = cases.map((round) => round.risk[key]);
  const early = paired.map(({ earlyLoss }) => earlyLoss);
  const omitted = early.length > 1 ? early.map((_, i) => mean(early.filter((__, j) => i !== j))) : [];
  return { episodes: paired.length, terminalPercent: mean(cases.map(({ choices }) => choices[key].weakest)),
    earlyLossImprovementPoints: mean(early),
    fullLossImprovementPoints: mean(paired.map(({ fullLoss }) => fullLoss)),
    weakestEarlyLossImprovementAfterOmissionPoints: omitted.length ? Math.min(...omitted) : null,
    roundsWithEarlyImprovement: paired.filter(({ earlyLoss }) => earlyLoss > EPS).length };
}

function selectStageRisk(casesByCohort, keys, lossLimit) {
  if (!casesByCohort.length || casesByCohort.some((sample) => !sample.length)) return null;
  let best = { policy: BASE, earlyLossImprovementPoints: 0, terminalPercent: 0, fullLossImprovementPoints: 0 };
  for (const key of keys) {
    const groups = casesByCohort.map((sample) => metrics(sample, key));
    const terminalPercent = Math.min(...groups.map((group) => group.terminalPercent));
    const earlyLossImprovementPoints = Math.min(...groups.map((group) => group.earlyLossImprovementPoints));
    const fullLossImprovementPoints = Math.min(...groups.map((group) => group.fullLossImprovementPoints));
    if (terminalPercent < -lossLimit - EPS || fullLossImprovementPoints < -EPS) continue;
    if (earlyLossImprovementPoints > best.earlyLossImprovementPoints + EPS ||
        (earlyLossImprovementPoints > EPS && Math.abs(earlyLossImprovementPoints - best.earlyLossImprovementPoints) <= EPS &&
          terminalPercent > best.terminalPercent + EPS)) {
      best = { policy: key, earlyLossImprovementPoints, terminalPercent, fullLossImprovementPoints };
    }
  }
  return best;
}

function auditStageRisk(eligible, cohorts, keys) {
  const matched = Object.entries(cohorts).map(([id, rows]) => [id, rows.filter(({ status }) => status === "matched")]);
  const beforeSouth = matched.filter(([id]) => id !== "southern");
  return LOSS_BUDGETS.map((lossLimit) => {
    const calibration = selectStageRisk([eligible], keys, lossLimit);
    const policy = calibration?.policy ?? BASE;
    const withoutSingleRoundSouth = selectStageRisk(beforeSouth.map(([, rows]) => rows), keys, lossLimit);
    return { lossLimit, calibration,
      frozenHoldouts: Object.fromEntries(matched.map(([id, cases]) => [id, metrics(cases, policy)])),
      pooledHindsight: selectStageRisk(matched.map(([, rows]) => rows), keys, lossLimit),
      withoutSingleRoundSouth, withoutSingleRoundSouthDetail: withoutSingleRoundSouth ?
        Object.fromEntries(beforeSouth.map(([id, cases]) => [id, metrics(cases, withoutSingleRoundSouth.policy)])) : null };
  });
}

module.exports = { auditStageRisk, markFundedRound, selectStageRisk };
