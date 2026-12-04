const { fillTrace } = require("./top-up-burst-study");

const EXTRA_CAPACITY_CENTS = 20000;
const EPS = 1e-8;

function replaySouthernHeadroomImpact({ rows, deposits, budgetCents, protocol }) {
  if (!deposits.length) return { status: "no_funding_arrivals" };
  const first = deposits[0].index;
  const indices = new Set(deposits.map(({ index }) => index));
  if (indices.size !== deposits.length || deposits.some(({ index, date }, i) =>
    rows[index]?.date !== date || (i && index <= deposits[i - 1].index) || index + 1 >= rows.length)) {
    throw new Error("Require sorted distinct funding dates with a next dealing day");
  }
  const principalCents = budgetCents * deposits.length;
  const plan = rows.slice(first).map((row, i) => ({ ...row, i, deposit: indices.has(row.index) }));
  const lateIndices = new Set(deposits.map(({ index }) => index + 1));
  const prepaid = deposits.map(() => 0);
  const last = plan.at(-1);
  const run = ({ headroom, lags = prepaid, late = false } = {}) => {
    const replay = plan.map((day) => ({ ...day, deposit: late ? lateIndices.has(day.index) : day.deposit,
      headroom: headroom?.(day.headroom) ?? day.headroom }));
    const trace = fillTrace(replay, budgetCents, protocol, lags);
    let ready = 0, cashDays = 0, aboveDatedCapacityMarkedCents = 0, daysAboveDatedCapacity = 0;
    for (const [i, day] of plan.entries()) {
      if (day.deposit) ready += budgetCents;
      const fill = trace.amounts[i];
      ready -= fill;
      if (ready < 0 || fill > replay[i].headroom || (fill > 0 && fill < day.minOrderCents)) {
        throw new Error("The queue exceeded capacity, funded money, or the order minimum");
      }
      if (i + 1 < plan.length) cashDays += ready;
      const overflow = Math.max(0, fill - day.headroom);
      if (overflow > 0) {
        daysAboveDatedCapacity++;
        aboveDatedCapacityMarkedCents += overflow / (1 + protocol.purchaseFeeBps / 10000) / day.nav * last.nav;
      }
    }
    if (ready !== principalCents - trace.invested) throw new Error("Funded cash must reconcile to every fill");
    return { investedCents: trace.invested, unspentCents: ready, valueCents: trace.markedFundCents + ready,
      cashWeightedDealingDays: cashDays / principalCents, daysAboveDatedCapacity, aboveDatedCapacityMarkedCents,
      amounts: trace.amounts };
  };
  const arms = {
    datedEarliest: run(),
    nextDealingDay: run({ late: true }),
    postDropWaitOne: run({ lags: deposits.map(({ bucket }) => Number(bucket === "drop")) }),
    additional200: run({ headroom: (cap) => cap + EXTRA_CAPACITY_CENTS }),
    extraOnlyUncapped: run({ headroom: () => Infinity })
  };
  const base = arms.datedEarliest;
  return { status: "replayed", mark: last.date, principalCents, deposits: deposits.map(({ date }) => date),
    triggeredFundingDates: deposits.filter(({ bucket }) => bucket === "drop").map(({ date }) => date),
    addedCapacityCents: EXTRA_CAPACITY_CENTS, arms: Object.fromEntries(Object.entries(arms).map(([key, { amounts, ...arm }]) => {
      const matched = arm.investedCents === principalCents && base.investedCents === principalCents;
      const edge = matched ? (arm.valueCents / base.valueCents - 1) * 100 : null;
      const unchangedValue = arm.valueCents - arm.aboveDatedCapacityMarkedCents;
      const breakEvenBase = base.valueCents - unchangedValue;
      const feeScope = arm.daysAboveDatedCapacity <= 0 || !matched ? "not_applicable" :
        edge <= EPS ? "no_positive_edge" : breakEvenBase <= 0 ? "no_finite_crossing" : "estimated";
      return [key, { ...arm, matched, edgeVsDatedEarliestPercent: edge,
        cashDaysSavedVsDatedEarliest: matched ? base.cashWeightedDealingDays - arm.cashWeightedDealingDays : null,
        changedFillDays: amounts.filter((n, i) => n !== base.amounts[i]).length,
        overflowSurcharge: { status: feeScope, breakEvenBps: feeScope === "estimated" ?
          (arm.aboveDatedCapacityMarkedCents / breakEvenBase - 1) * 10000 : null } }];
    })) };
}

module.exports = { replaySouthernHeadroomImpact };
