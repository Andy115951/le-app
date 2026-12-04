const { fillTrace } = require("./top-up-burst-study");
const { planHolds, scoreHolds, evaluateFillRules } = require("./nq-southern-fill-forecast");
const { fundingDates } = require("./top-up-short-wait");
const { announcedDates } = require("./top-up-fomc-short");

const EPS = 1e-8;
const PREMIUM = 10;
const PAYDAYS = [1, 14, 28];
const sum = (values) => values.reduce((a, b) => a + b, 0);

function extraSleevePath(plan, protocol, baseline, amounts, premiumBps) {
  if (!plan.length || plan.length !== baseline.length || plan.length !== amounts.length) throw new Error("Need matching dated ledgers");
  let cash = 0, units = 0, value = 0, index = 1, peak = 1, maxDrawdownPercent = 0;
  const returns = [];
  for (const [i, { nav, deposit }] of plan.entries()) {
    const funding = deposit ? protocol.budgetCents : 0;
    const amount = amounts[i];
    cash += funding - amount;
    if (!(Number.isFinite(nav) && nav > 0) || !Number.isSafeInteger(amount) || amount < 0 || cash < 0) {
      throw new Error("Risk replay must have dated NAVs and cannot spend unfunded principal");
    }
    const shifted = Math.max(0, amount - baseline[i]);
    const baseFee = 1 + protocol.purchaseFeeBps / 10000;
    units += (amount - shifted + shifted / (1 + premiumBps / 10000)) / baseFee / nav;
    const start = value + funding;
    value = cash + units * nav;
    const relative = start > 0 ? value / start : 1;
    returns.push((relative - 1) * 100);
    index *= relative;
    peak = Math.max(peak, index);
    maxDrawdownPercent = Math.max(maxDrawdownPercent, 100 * (1 - index / peak));
  }
  return { cash, value, maxDrawdownPercent, returns };
}

function compareFillRisk(plan, protocol, baseline, holds, edgePercent, reference) {
  if (!Number.isFinite(edgePercent)) return null;
  const amounts = baseline.map((amount, i) => amount - holds[i] + (holds[i - 1] ?? 0));
  const path = extraSleevePath(plan, protocol, baseline, amounts, PREMIUM);
  if (reference.cash || path.cash || Math.abs(100 * (path.value / reference.value - 1) - edgePercent) > EPS) {
    throw new Error("Risk path must reconcile to matched terminal value");
  }
  const eventMoves = holds.flatMap((amount, i) => amount ? [path.returns[i] - reference.returns[i]] : []);
  return { maxDrawdownPercent: path.maxDrawdownPercent,
    drawdownImprovementPoints: reference.maxDrawdownPercent - path.maxDrawdownPercent,
    touchedSessionMeanReturnDeltaPoints: eventMoves.length ? sum(eventMoves) / eventMoves.length : null };
}

function amountMatchedRotations(plan, allowed, eventDates) {
  const groups = new Map();
  const selected = allowed.map((amount, i) => eventDates.has(plan[i].date) ? amount : 0);
  for (const [i, amount] of allowed.entries()) {
    if (!amount) continue;
    const key = `${plan[i].date.slice(0, 4)}/${amount}`;
    const group = groups.get(key) ?? [];
    group.push(i);
    groups.set(key, group);
  }
  const active = [...groups.values()].filter((group) => group.some((i) => selected[i] > 0));
  const limit = Math.max(0, ...active.map((group) => group.length));
  const seen = new Set([selected.join(",")]);
  const alternatives = [];
  for (let shift = 1; shift < limit; shift++) {
    const next = selected.map(() => 0);
    for (const group of active) for (const [j, i] of group.entries()) {
      next[group[(j + shift) % group.length]] = selected[i];
    }
    if (next.some((amount, i) => amount > 0 && eventDates.has(plan[i].date))) continue;
    const key = next.join(",");
    if (seen.has(key)) continue;
    if (sum(next) !== sum(selected) || next.filter(Boolean).length !== selected.filter(Boolean).length) {
      throw new Error("Rotation must preserve number and amount held");
    }
    seen.add(key);
    alternatives.push(next);
  }
  return { selected, alternatives };
}

function auditFomcFillLane(plan, protocol, eventDates) {
  const isEvent = ({ date }) => eventDates.has(date);
  const replay = evaluateFillRules(plan, protocol, { arrivalOnly: (row) => row.deposit && isEvent(row),
    anyEarliestFill: isEvent, blindOne: () => true }, [], PREMIUM);
  if (replay.status !== "shadow_replay_not_an_order") return replay;
  const baseline = fillTrace(plan, protocol.budgetCents, protocol).amounts;
  const allowed = planHolds(plan, baseline, protocol, () => true);
  const { selected, alternatives } = amountMatchedRotations(plan, allowed, eventDates);
  const event = replay.results.anyEarliestFill;
  const reference = extraSleevePath(plan, protocol, baseline, baseline, PREMIUM);
  const risk = compareFillRisk(plan, protocol, baseline, selected, event.edgePercent, reference);
  const reverted = risk ? selected.flatMap((amount, skip) => {
    if (!amount) return [];
    const holds = selected.map((held, i) => i === skip ? 0 : held);
    const { edgePercent } = scoreHolds(plan, baseline, holds, PREMIUM);
    return [compareFillRisk(plan, protocol, baseline, holds, edgePercent, reference)?.drawdownImprovementPoints ?? null];
  }) : [];
  const worstRevertedRisk = risk && reverted.every(Number.isFinite) ? Math.min(risk.drawdownImprovementPoints, ...reverted) : null;
  const rotated = alternatives.flatMap((holds) => {
    const { edgePercent } = scoreHolds(plan, baseline, holds, PREMIUM);
    const pathRisk = compareFillRisk(plan, protocol, baseline, holds, edgePercent, reference);
    return pathRisk ? [{ edgePercent, ...pathRisk }] : [];
  });
  return { funded: replay.funded, mark: replay.mark, principalCents: replay.principalCents, actionableDays: replay.actionableDays,
    triggersAfterArrival: selected.filter((amount, i) => amount > 0 && !plan[i].deposit).length,
    policies: replay.results,
    risk: { scope: "funding_adjusted_extra_sleeve_drawdown_including_cash_not_portfolio_risk",
      earliestMaxDrawdownPercent: reference.maxDrawdownPercent, anyEarliestFill: risk,
      worstCancelOneHoldDrawdownImprovementPoints: worstRevertedRisk },
    rotations: { attempted: alternatives.length, settled: rotated.length,
      atLeastAsGoodAsEvent: risk ? rotated.filter(({ edgePercent }) => edgePercent >= event.edgePercent - EPS).length : null,
      atLeastAsGoodOnBoth: risk ? rotated.filter(({ edgePercent, drawdownImprovementPoints }) =>
        edgePercent >= event.edgePercent - EPS && drawdownImprovementPoints >= risk.drawdownImprovementPoints - EPS).length : null,
      meanEdgePercent: rotated.length ? sum(rotated.map(({ edgePercent }) => edgePercent)) / rotated.length : null } };
}

function auditFomcFillBlock({ rows, from, through, calendar, protocol }) {
  const events = announcedDates(calendar, from, through);
  const budgetSizes = [...new Set([protocol.budgetCents, 2 * 20000, 4 * 20000])];
  const scenarios = budgetSizes.map((budgetCents) => ({
    budgetCents,
    bySchedule: Object.fromEntries(PAYDAYS.map((day) => {
      const lots = fundingDates(rows, day).filter(({ scheduledDate, index }) => scheduledDate >= from && rows[index + protocol.waitSessions]);
      if (!lots.length) return [day, null];
      const dates = new Set(lots.map(({ date }) => date));
      const span = rows.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1)
        .map((row, i) => ({ ...row, i, deposit: dates.has(row.date) }));
      return [day, auditFomcFillLane(span, { ...protocol, budgetCents }, events)];
    }))
  }));
  return { from, through, originalScheduledDates: events.size, scenarios };
}

module.exports = { amountMatchedRotations, auditFomcFillLane, auditFomcFillBlock, extraSleevePath };
