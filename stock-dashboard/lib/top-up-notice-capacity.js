const { isDate } = require("./drawdown-vxn-study");
const { priorDrawdowns, WAIT } = require("./top-up-pullback-ladder");
const { fillTrace } = require("./top-up-burst-study");

const LOT = 4000, ORDINARY = 16000, MIN = 100;
const PAYDAYS = [1, 14, 28], LEVELS = [1, 7.5, 10];
const MODES = ["valuationDays", "knownPauses", "noticeLimits"];
const FUNDING_MONTHS = ["2026-08", "2026-09", "2026-10"];

function noticeDays(rows, { from, through, limits }) {
  if (!isDate(from) || !isDate(through) || from > through || !Array.isArray(limits) || limits[0]?.effective !== from ||
      limits.some(({ effective, published, limitCents }, i) => !isDate(effective) || !isDate(published) ||
        published > effective || effective > through || (i && effective <= limits[i - 1].effective) ||
        !Number.isSafeInteger(limitCents) || limitCents < 0)) throw new Error("Require bounded dated subscription notices");
  let regime = 0;
  const scoped = rows.filter(({ date }) => date >= from && date <= through);
  if (scoped[0]?.date !== from || scoped.at(-1)?.date !== through || scoped.some(({ date, nav }, i) =>
    !isDate(date) || !Number.isFinite(nav) || nav <= 0 || (i > 0 && date <= scoped[i - 1].date))) {
    throw new Error("Require ordered positive NAVs through the notice snapshot endpoint");
  }
  return scoped.map((row, i) => {
    while (limits[regime + 1]?.effective <= row.date) regime++;
    return { ...row, i, noticeCap: limits[regime].limitCents };
  });
}

function waitLag(plan, start, level) {
  let openSeen = 0;
  for (let i = start; i < plan.length; i++) {
    if (!plan[i].canApply) continue;
    if (openSeen++ >= WAIT || plan[i].depth >= level - 1e-9) return i - start;
  }
  return plan.length - start;
}

function lane({ days, funding, ordinary, mode }) {
  let pendingOrdinary = 0, investedOrdinary = 0;
  const dates = new Set(funding.map(({ index }) => index));
  const plan = days.map((row, i) => {
    const canApply = mode === "valuationDays" || row.noticeCap > 0;
    const available = !canApply ? 0 : mode === "noticeLimits" ? row.noticeCap : Infinity;
    const month = row.date.slice(0, 7);
    if (FUNDING_MONTHS.includes(month) && month !== days[i - 1]?.date.slice(0, 7)) pendingOrdinary += ordinary;
    const request = Math.min(available, pendingOrdinary);
    const core = request >= MIN ? request : 0;
    pendingOrdinary -= core;
    investedOrdinary += core;
    return { ...row, canApply, minOrderCents: MIN, headroom: available - core, deposit: dates.has(i) };
  });
  const principalCents = funding.length * LOT;
  const replay = (lags) => fillTrace(plan, LOT, { reservePercent: 50, purchaseFeeBps: 0 }, lags);
  const base = replay();
  const strategies = Object.fromEntries([0, ...LEVELS].map((level) => {
    const policy = level === 0 ? base : replay(funding.map(({ index }) => waitLag(plan, index, level)));
    if (policy.amounts.some((amount, i) => amount > plan[i].headroom || (!plan[i].canApply && amount > 0))) {
      throw new Error("Simulated orders cannot exceed the notice capacity");
    }
    const priced = policy.invested === principalCents && base.invested === principalCents;
    return [level, { investedCents: policy.invested, pendingCents: principalCents - policy.invested,
      sameFillsAsEarliest: policy.amounts.every((amount, i) => amount === base.amounts[i]),
      edgeVsOwnEarliestPercent: priced ? (policy.markedFundCents / base.markedFundCents - 1) * 100 : null,
      fills: plan.flatMap(({ date }, i) => policy.amounts[i] ? [{ date, cents: policy.amounts[i] }] : []) }];
  }));
  return { principalCents, ordinaryInvestedCents: investedOrdinary, ordinaryPendingCents: pendingOrdinary,
    openProxyDays: plan.filter(({ canApply }) => canApply).length, strategies };
}

function auditNoticeCapacity({ rows, market, terms }) {
  const scoped = noticeDays(rows, terms), depths = priorDrawdowns(scoped, market);
  if (!depths.every(Number.isFinite)) throw new Error("Need 252 prior Nasdaq closes for every modeled day");
  const days = scoped.map((row, i) => ({ ...row, depth: depths[i] }));
  const paydays = Object.fromEntries(PAYDAYS.map((day) => {
    const funding = FUNDING_MONTHS.map((month) => {
      const nominal = month + "-" + String(day).padStart(2, "0");
      const index = days.findIndex(({ date }) => date >= nominal);
      if (index < 0) throw new Error("Require all fixed nominal funding months");
      return { nominal, index };
    });
    if (new Set(funding.map(({ index }) => index)).size !== funding.length) throw new Error("Funding dates must be distinct");
    return [day, { funding: funding.map(({ nominal, index }) => ({ nominal, arrived: days[index].date })),
      capacityOnly: Object.fromEntries(MODES.map((mode) => [mode, lane({ days, funding, ordinary: 0, mode })])),
      ordinaryPriority: Object.fromEntries(MODES.map((mode) => [mode, lane({ days, funding, ordinary: ORDINARY, mode })])) }];
  }));
  return { scope: "public_notice_capacity_scenario_not_historical_account_confirmation",
    from: terms.from, through: terms.through, modeledValuationDays: days.length, extraCentsPerMonth: LOT,
    ordinaryCentsPerMonth: ORDINARY, assumedMinOrderCents: MIN, paydays };
}

module.exports = { auditNoticeCapacity, noticeDays, waitLag };
