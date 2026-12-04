const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");
const { MODELED_CAP_CENTS, hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { rankWaitDurations } = require("./top-up-day28-duration-rank");
const { acceptsReserveSplit } = require("./top-up-actionable-payoffs");
const { auditAllCutoffPatterns } = require("./top-up-actionable-all-cutoffs");
const { auditRobustCutoffOracle } = require("./top-up-cutoff-oracle");

const FUNDS = ["cathay", "guangfa", "dacheng"], LOT_CENTS = 80000;

function buildTransferCohort({ cathay, guangfa, dacheng, protocol, from, through,
  grossCapCents = MODELED_CAP_CENTS, payday = "28", matchAllPaydays = false }) {
  const base = pairedFundCalendars({ reference: cathay, other: guangfa, from, through });
  const third = pairedFundCalendars({ reference: cathay, other: dacheng, from, through });
  const inBase = new Set(base.calendar), inThird = new Set(third.calendar);
  const navs = [...base.rows.map((rows) => rows.filter(({ date }) => inThird.has(date))),
    third.rows[1].filter(({ date }) => inBase.has(date))];
  const [calendar] = navs;
  if (calendar.at(-1)?.date !== through) throw new Error("Need the exact common holdout cutoff");
  const schedule = (day) => actionablePaydaySchedule(calendar, from, through, { payday: day, matchAllPaydays, accessOffset: 1 });
  const receipts = schedule(payday);
  if (!receipts.length) throw new Error("Need mature holdout months matched across both access scenarios");
  const last = matchAllPaydays ? schedule("28").at(-1) : receipts.at(-1);
  const end = last.index + 1 + WAIT + SETTLEMENT;
  const capacity = navs.map((rows) => hypotheticalHeadroom(rows.slice(0, end + 1), protocol, grossCapCents));
  return { calendar, receipts, capacity, end };
}

function replayCapacityLabelTransfer({ cathay, guangfa, dacheng, protocol, trainingThrough, from, through, choose,
  includeDurationRank = false, validatePlan, grossCapCents = MODELED_CAP_CENTS, allowReserveSweep = false, auditFills,
  payday = "28", matchAllPaydays = false, includeFullCutoff = false, includeCutoffFriction = false, includeCutoffOracle = false,
  includeCutoffAttribution = false }) {
  if (trainingThrough >= from || protocol.waitSessions !== WAIT || !acceptsReserveSplit(protocol, allowReserveSweep)) {
    throw new Error("Require fully settled training before the transfer and the unchanged half-lot protocol");
  }
  const { calendar, receipts, capacity, end } = buildTransferCohort({ cathay, guangfa, dacheng, protocol,
    from, through, grossCapCents, payday, matchAllPaydays });
  const byMissedCutoff = Object.fromEntries([0, 1].map((offset) => {
    const starts = receipts.map(({ index }) => index + offset);
    const lags = starts.map((index) => choose(calendar[index].date, capacity[0], index, offset));
    if (lags.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > WAIT)) throw new Error("Need a valid holdout wait");
    const depositDates = new Set(starts);
    const plans = capacity.map((rows) => rows.map((row, i) => ({ ...row, i, deposit: depositDates.has(i) })));
    const priced = plans.map((plan) => {
      validatePlan?.(plan, LOT_CENTS, protocol, lags);
      return priceSparseFriction(plan, LOT_CENTS, protocol, lags);
    });
    if (priced.some((row) => !row)) throw new Error("Same principal must settle in both holdout lanes");
    return [offset, { waits: starts.flatMap((index, i) => lags[i] ? [{ date: calendar[index].date, lag: lags[i] }] : []),
      funds: Object.fromEntries(FUNDS.map((name, i) => {
        const result = priced[i], matchedWaitDates = auditFills?.({ plan: plans[i], protocol, lot: LOT_CENTS,
          lags, observedEdgePercent: result.netAt10BpsPercent });
        return [name, matchedWaitDates ? { ...result, matchedWaitDates } : result];
      })),
      ...(includeDurationRank ? { durationRank: Object.fromEntries(FUNDS.map((name, i) => [name,
        rankWaitDurations({ lags, lot: LOT_CENTS, plan: plans[i], protocol })])) } : {}) }];
  }));
  return { scope: "chronological_transfer_under_hypothetical_quota_not_independent_funds", lotCents: LOT_CENTS,
    from, through, mark: calendar[end].date, months: receipts.map(({ nominal }) => nominal.slice(0, 7)), byMissedCutoff,
    ...(includeFullCutoff ? { allCutoffPatterns: Object.fromEntries(FUNDS.map((name, i) => [name,
      auditAllCutoffPatterns({ capacity: capacity[i], receipts, lot: LOT_CENTS, protocol,
        includeFriction: includeCutoffFriction, includeAttribution: includeCutoffAttribution,
        choose: (start, offset) => choose(calendar[start].date, capacity[0], start, offset) })])) } : {}),
    ...(includeCutoffOracle ? { cutoffOracle: Object.fromEntries(FUNDS.map((name, i) => [name,
      auditRobustCutoffOracle({ capacity: capacity[i], receipts, lot: LOT_CENTS, protocol })])) } : {}) };
}

module.exports = { LOT_CENTS, FUNDS, buildTransferCohort, replayCapacityLabelTransfer };
