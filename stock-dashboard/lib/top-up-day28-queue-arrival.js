const { fillTrace } = require("./top-up-burst-study");
const { priorDrawdowns, firstPullbackLag, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const SHIFTS = [-2, -1, 1, 2], EPS = 1e-8;
const SURCHARGE_BPS = 10;

function breakEvenSurcharge(grossEdge, movedEdge) {
  if (grossEdge === null) return { status: "unmatched_principal", bps: null };
  if (grossEdge < -EPS) return { status: "already_behind", bps: null };
  if (movedEdge <= 0 || grossEdge >= movedEdge) return { status: "no_finite_limit", bps: null };
  return { status: "finite", bps: 10_000 * Math.max(0, grossEdge) / (movedEdge - Math.max(0, grossEdge)) };
}

function compareArrivalPlan({ rows, arrivals, lags, markIndex, lot, protocol }) {
  const indices = arrivals.map(({ index }) => index);
  if (indices.some((index, i) => index < 0 || (i && indices[i - 1] >= index) || index + lags[i] > markIndex)) {
    throw new Error("Require distinct chronological arrivals with complete release windows");
  }
  const funded = arrivals.length * lot;
  const starts = new Set(indices);
  const plan = rows.slice(indices[0], markIndex + 1).map((row, i) => ({ ...row, i, deposit: starts.has(row.index) }));
  const first = fillTrace(plan, lot, protocol), challenger = fillTrace(plan, lot, protocol, lags);
  const matched = first.invested === funded && challenger.invested === funded;
  let changedFillDays = 0, reallocatedCents = 0, movedValue = 0;
  for (const [i, amount] of challenger.amounts.entries()) {
    const delta = amount - first.amounts[i];
    if (delta !== 0) changedFillDays++;
    if (delta > 0) {
      reallocatedCents += delta;
      movedValue += delta / (1 + protocol.purchaseFeeBps / 10_000) * plan.at(-1).nav / plan[i].nav;
    }
  }
  const edge = (value) => matched ? 100 * (value / first.markedFundCents - 1) : null;
  const grossEdgePercent = edge(challenger.markedFundCents);
  const movedEdgePercent = matched ? 100 * movedValue / first.markedFundCents : null;
  const feeAtMark = movedValue * SURCHARGE_BPS / (10_000 + SURCHARGE_BPS);
  return { matched, changedFillDays, reallocatedCents, grossEdgePercent,
    breakEvenSurcharge: breakEvenSurcharge(grossEdgePercent, movedEdgePercent),
    netEdgePercent: edge(challenger.markedFundCents - feeAtMark), earliestUnfilledCents: funded - first.invested,
    candidateUnfilledCents: funded - challenger.invested };
}

function auditQueueArrivalSpread({ market, rows, deposits, lot, protocol }) {
  const base = deposits.filter(({ index }) => index >= 2 && index + 2 + WAIT + SETTLEMENT < rows.length);
  if (!base.length) return { status: "no_common_mature_funding" };
  const markIndex = base.at(-1).index + 2 + WAIT + SETTLEMENT;
  // A shift changes the known close at arrival, not the DCA queue or amount of either arm.
  const depths = priorDrawdowns(rows, market);
  const lagAt = new Map(base.flatMap(({ index }) => [0, ...SHIFTS].map((offset) =>
    [index + offset, firstPullbackLag(depths, index + offset, 1)])));
  const plan = (getOffset, onTimeOnly = false) => {
    const offsets = base.map((_, i) => getOffset(i));
    const arrivals = base.map((row, i) => ({ ...row, index: row.index + offsets[i] }));
    const lags = arrivals.map(({ index }, i) => onTimeOnly && offsets[i] !== 0 ? 0 : lagAt.get(index));
    return compareArrivalPlan({ rows, arrivals, lags, markIndex, lot, protocol });
  };
  const fixed = Object.fromEntries([0, ...SHIFTS].map((offset) => [offset, plan(() => offset)]));
  const guardedFixed = Object.fromEntries([0, ...SHIFTS].map((offset) => [offset, plan(() => offset, true)]));
  const empty = () => ({ scenarios: 0, matched: 0, unchangedFills: 0, grossWorse: 0, netWorse: 0,
    worstGross: null, worstNet: null, lowestFiniteBreakEven: null, commonSurchargeLimit: null });
  const stress = { oneChangedMonth: empty(), twoChangedMonths: empty() };
  const guardedStress = { oneChangedMonth: empty(), twoChangedMonths: empty() };
  const paired = () => ({ pricedInBoth: 0, guardBetter: 0, guardWorse: 0, ties: 0 });
  const guardContrast = { oneChangedMonth: paired(), twoChangedMonths: paired() };
  const record = (entry, changes, result) => {
    entry.scenarios++;
    if (!result.matched) return;
    entry.matched++;
    if (!result.changedFillDays) entry.unchangedFills++;
    const witness = () => ({
      changedFillDays: result.changedFillDays,
      shifts: changes.map(([i, offset]) => ({ fundingMonth: base[i].nominal.slice(0, 7), offset }))
    });
    if (result.breakEvenSurcharge.status === "already_behind") entry.grossWorse++;
    if (!entry.worstGross || result.grossEdgePercent < entry.worstGross.grossEdgePercent) {
      entry.worstGross = { grossEdgePercent: result.grossEdgePercent, ...witness() };
    }
    if (result.breakEvenSurcharge.status === "finite" &&
        (!entry.lowestFiniteBreakEven || result.breakEvenSurcharge.bps < entry.lowestFiniteBreakEven.bps)) {
      entry.lowestFiniteBreakEven = { bps: result.breakEvenSurcharge.bps, ...witness() };
    }
    if (result.netEdgePercent < -EPS) entry.netWorse++;
    if (!entry.worstNet || result.netEdgePercent < entry.worstNet.netEdgePercent) {
      entry.worstNet = { netEdgePercent: result.netEdgePercent, ...witness() };
    }
  };
  const check = (kind, changes) => {
    const changesByIndex = new Map(changes);
    const offset = (i) => changesByIndex.get(i) ?? 0;
    const original = plan(offset), guarded = plan(offset, true);
    record(stress[kind], changes, original);
    record(guardedStress[kind], changes, guarded);
    if (original.matched && guarded.matched) {
      const entry = guardContrast[kind], difference = guarded.netEdgePercent - original.netEdgePercent;
      entry.pricedInBoth++;
      entry[difference > EPS ? "guardBetter" : difference < -EPS ? "guardWorse" : "ties"]++;
    }
  };
  for (let i = 0; i < base.length; i++) for (const offset of SHIFTS) {
    check("oneChangedMonth", [[i, offset]]);
    for (let j = i + 1; j < base.length; j++) for (const second of SHIFTS) {
      check("twoChangedMonths", [[i, offset], [j, second]]);
    }
  }
  for (const entry of [...Object.values(stress), ...Object.values(guardedStress)]) {
    // A positive threshold is only valid across the entire specified scenario family.
    entry.commonSurchargeLimit = !entry.scenarios ? { status: "no_scenarios", bps: null }
      : entry.matched !== entry.scenarios ? { status: "incomplete_principal_match", bps: null }
      : entry.grossWorse ? { status: "already_behind", bps: null }
      : entry.lowestFiniteBreakEven ? { status: "finite", bps: entry.lowestFiniteBreakEven.bps }
      : { status: "no_finite_limit", bps: null };
  }
  return { status: "historical_sensitivity_not_independent_trials", mark: rows[markIndex].date,
    fundingMonths: base.map(({ nominal }) => nominal.slice(0, 7)), surchargeBps: SURCHARGE_BPS, fixed, stress,
    onTimeOnly: { fixed: guardedFixed, stress: guardedStress, paired: guardContrast } };
}

module.exports = { auditQueueArrivalSpread, compareArrivalPlan };
