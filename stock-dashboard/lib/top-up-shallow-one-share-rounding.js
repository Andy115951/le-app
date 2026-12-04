const { auditShallowOneHistory } = require("./top-up-shallow-one-history");
const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { fillTrace } = require("./top-up-burst-study");

const EPS = 1e-8;
const sign = (n) => n > EPS ? 1 : n < -EPS ? -1 : 0;
const edge = (candidate, reference) => 100 * (candidate / reference - 1);

function navTicks(nav) {
  const scaled = nav * 10000, ticks = Math.round(scaled);
  if (!Number.isSafeInteger(ticks) || ticks <= 0 || Math.abs(ticks - scaled) > 1e-7) {
    throw new Error("Share rounding requires published unit NAV at four decimals, not a reinvested proxy");
  }
  return BigInt(ticks);
}

function confirmedHundredths(cents, ticks) {
  if (!Number.isSafeInteger(cents) || cents < 0 || typeof ticks !== "bigint" || ticks <= 0n) {
    throw new Error("Require whole-cent orders and positive NAV ticks");
  }
  // Cents divided by four-decimal NAV give hundredths of a share after scaling.
  return (2n * BigInt(cents) * 10000n + ticks) / (2n * ticks);
}

function priceShareOrders(plan, trace, principal) {
  if (plan.length !== trace.length || !Number.isSafeInteger(principal) || principal <= 0 ||
      trace.reduce((sum, cents) => sum + cents, 0) !== principal) {
    throw new Error("Only fully deployed equal principal can be repriced");
  }
  let continuous = 0, exact = 0n;
  for (let i = 0; i < trace.length; i++) {
    const amount = trace[i];
    if (!amount) continue;
    continuous += amount / plan[i].nav;
    exact += confirmedHundredths(amount, plan[i].ticks);
  }
  const rounded = Number(exact);
  if (!Number.isSafeInteger(rounded) || rounded <= 0) throw new Error("Confirmed share amount is outside the supported range");
  return { trace, continuous, rounded };
}

function compareShareOrders(candidate, reference) {
  const changed = candidate.trace.reduce((sum, amount, i) =>
    sum + (amount === reference.trace[i] ? 0 : Number(amount > 0) + Number(reference.trace[i] > 0)), 0);
  const continuousGap = candidate.continuous - reference.continuous;
  if (Math.abs(candidate.rounded - reference.rounded - continuousGap) > changed / 2 + EPS) {
    throw new Error("Share delta exceeds the rounding bound on orders that actually changed");
  }
  return { continuousEdgePercent: edge(candidate.continuous, reference.continuous),
    roundedEdgePercent: edge(candidate.rounded, reference.rounded),
    roundingDeltaShares: (candidate.rounded - reference.rounded - continuousGap) / 100,
    roundingBoundShares: changed / 200 };
}

function repriceLane({ days, deposits, model, protocol, prior }) {
  const indices = new Set(deposits.map(({ index }) => index));
  if (indices.size !== prior.fundedMonths) throw new Error("Share audit must reuse the original monthly arrivals");
  const plan = days.map((row, i) => ({ ...row, i, deposit: indices.has(i) }));
  const lags = deposits.map(({ index }) => {
    const hit = plan.slice(index, index + protocol.tailWait).findIndex(({ depth }) => depth + EPS >= protocol.drawdownPercent);
    return hit < 0 ? protocol.tailWait : hit;
  });
  const score = (delays) => {
    const fill = fillTrace(plan, model.budgetCents, model, delays);
    return priceShareOrders(plan, fill.amounts, prior.principalCents);
  };
  const signal = score(lags);
  const [earliest, ...fixed] = protocol.fixedControls.map((lag) => compareShareOrders(signal, score(deposits.map(() => lag))));
  const bestFixed = {
    continuousEdgePercent: Math.min(...fixed.map(({ continuousEdgePercent }) => continuousEdgePercent)),
    roundedEdgePercent: Math.min(...fixed.map(({ roundedEdgePercent }) => roundedEdgePercent))
  };
  if (Math.abs(earliest.continuousEdgePercent - prior.versusEarliestPercent) > EPS ||
      Math.abs(bestFixed.continuousEdgePercent - prior.versusBestFixedWaitPercent) > EPS) {
    throw new Error("Continuous share values must reproduce the original matched comparisons");
  }
  return { earliest, bestFixed };
}

function summarize(windows, hurdle) {
  const lanes = windows.flatMap(({ phases }) => phases);
  const pairs = windows.filter(({ phases }) => phases.every(Boolean)).map(({ phases }) => phases);
  const stats = (key) => {
    const worst = pairs.map((group) => Math.min(...group.map(({ earliest }) => earliest[key])));
    return { allPhasesAhead: worst.filter((value) => sign(value) > 0).length,
      allPhasesAboveHurdle: worst.filter((value) => value + EPS >= hurdle).length,
      bestWeakestPhaseEdgePercent: worst.length ? Math.max(...worst) : null,
      allPhasesBeatBestFixed: pairs.filter((group) => group.every(({ bestFixed }) => sign(bestFixed[key]) > 0)).length };
  };
  const complete = lanes.filter(Boolean);
  return { windows: pairs.length, pricedLanes: complete.length,
    changedEarliestSigns: complete.filter(({ earliest }) => sign(earliest.continuousEdgePercent) !== sign(earliest.roundedEdgePercent)).length,
    changedBestFixedSigns: complete.filter(({ bestFixed }) => sign(bestFixed.continuousEdgePercent) !== sign(bestFixed.roundedEdgePercent)).length,
    maxAbsoluteEarliestAdjustmentPoints: complete.length ?
      Math.max(...complete.map(({ earliest: v }) => Math.abs(v.roundedEdgePercent - v.continuousEdgePercent))) : null,
    continuous: stats("continuousEdgePercent"), rounded: stats("roundedEdgePercent") };
}

function auditShallowOneShareRounding({ rows, market, from, model, protocol }) {
  if (model.shareCode !== "021000" || model.purchaseFeeBps !== 0) {
    throw new Error("This audit only prices zero-purchase-fee Southern I unit NAV with no distributions");
  }
  const baseline = auditShallowOneHistory({ rows, market, from, model, protocol, horizons: [12, 60] });
  const depths = priorDrawdowns(rows, market);
  const daily = rows.map((row, i) => ({ ...row, ticks: navTicks(row.nav), depth: depths[i] }));
  return { scope: "southern_i_historical_same_fills_order_share_rounding_not_a_forward_score",
    shareDecimals: 2, unitNavDecimals: 4, through: baseline.through,
    horizons: baseline.horizons.map(({ windows, months, disjointStarts }) => {
      const replay = windows.map(({ from, mark, paydays }) => {
        const days = daily.filter(({ date }) => date >= from && date <= mark);
        const phases = protocol.paydays.map((day) => paydays[day].status === "mature" ? repriceLane({
          days, deposits: fundingSchedule(days, from, mark, String(day).padStart(2, "0")).slice(0, months),
          model, protocol, prior: paydays[day]
        }) : null);
        return { from, mark, phases };
      });
      const disjoint = new Set(disjointStarts);
      return { months, rolling: summarize(replay, protocol.minEdgePercent),
        disjoint: summarize(replay.filter((row) => disjoint.has(row.from)), protocol.minEdgePercent), windows: replay };
    }) };
}

module.exports = { auditShallowOneShareRounding, navTicks, confirmedHundredths, priceShareOrders, compareShareOrders };
