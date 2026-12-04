const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const PAYDAYS = ["01", "14", "28"];
const LOTS = [4000, 80000];
const PREMIUM_BPS = 10;
const RULES = {
  fixed: () => true,
  receiptDrop: (_, receiptBucket) => receiptBucket === "drop",
  closingDrop: (bucket) => bucket === "drop",
  closingRise: (bucket) => bucket === "rise"
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const monthOf = ({ nominal }) => nominal.slice(0, 7);

function closingFillTrace(plan, lot, shouldWait, skip = null) {
  if (!Number.isSafeInteger(lot) || lot <= 0) throw new Error("Need a positive whole-cent extra lot");
  let pending = 0, receiptBucket = null, armed = false, protectedCash = 0;
  const waits = [];
  const amounts = plan.map(({ date, bucket, headroom, minOrderCents, deposit }) => {
    if (deposit) {
      pending += lot;
      armed = true;
      receiptBucket = bucket;
    }
    let fill = Math.min(pending, headroom);
    if (fill < minOrderCents) return 0;
    let held = 0;
    // Only postpone part of a buy that could empty the queue today.
    if (armed && protectedCash === 0 && date !== skip && fill === pending &&
        Math.floor(fill / 2) >= minOrderCents && shouldWait(bucket, receiptBucket, date)) {
      held = Math.floor(fill / 2);
      waits.push({ date, cents: held });
      fill -= held;
      armed = false;
    }
    protectedCash = Math.max(0, protectedCash - fill) + held;
    pending -= fill;
    return fill;
  });
  return { amounts, waits, pending };
}

function auditClosingFill({ rows, protocol }) {
  const from = rows[0]?.date, through = rows.at(-1)?.date;
  if (!from || rows.some(({ date, headroom, minOrderCents, nav, bucket }, i) =>
    (i > 0 && date <= rows[i - 1].date) || !Number.isFinite(nav) || nav <= 0 ||
    !Number.isSafeInteger(headroom) || headroom < 0 || !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0 ||
    !["drop", "rise", "neither"].includes(bucket))) throw new Error("Use the dated residual subscription queue");
  const matched = actionablePaydaySchedule(rows, from, through, { accessOffset: 1, matchAllPaydays: true }).map(monthOf);
  if (!matched.length) throw new Error("Need settled matched months to score closing fills");
  const common = new Set(matched);
  const lots = LOTS.map((lot) => {
    const principal = lot * matched.length;
    const scenarios = PAYDAYS.flatMap((payday) => {
      const receipts = actionablePaydaySchedule(rows, from, through, { payday, accessOffset: 1 })
        .filter((row) => common.has(monthOf(row)));
      if (receipts.map(monthOf).join() !== matched.join()) throw new Error("Every closing-fill test must use the same months");
      return [0, 1].map((offset) => {
        const starts = new Set(receipts.map(({ index }) => index + offset));
        const plan = rows.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
        const earliest = fillTrace(plan, lot, protocol);
        const baselineCheck = closingFillTrace(plan, lot, () => false);
        if (baselineCheck.pending !== principal - earliest.invested ||
            baselineCheck.amounts.some((cents, i) => cents !== earliest.amounts[i])) {
          throw new Error("The closing-fill queue must reproduce every earliest fill with waiting disabled");
        }
        const score = (outcome) => {
          if (sum(outcome.amounts) + outcome.pending !== principal) throw new Error("Extra principal does not reconcile");
          if (earliest.invested !== principal || outcome.pending) return null;
          const costs = costExposure([plan.map(({ date, nav }, i) =>
            ({ date, nav, earliestCents: earliest.amounts[i], candidateCents: outcome.amounts[i] }))]);
          return netEdge(100 * (costs.candidateUnits / costs.earliestUnits - 1),
            costs.movedUnits / costs.earliestUnits, 0, PREMIUM_BPS, 0);
        };
        return { payday, offset, earliestPendingCents: principal - earliest.invested,
          rules: Object.fromEntries(Object.entries(RULES).map(([key, predicate]) => {
            const actual = closingFillTrace(plan, lot, predicate);
            const edgePercent = score(actual);
            const cancelled = actual.waits.map(({ date }) => score(closingFillTrace(plan, lot, predicate, date)));
            return [key, { waits: actual.waits, pendingCents: actual.pending, edgePercent,
              changedFillDays: actual.amounts.filter((cents, i) => cents !== earliest.amounts[i]).length,
              worstWithOneSkippedWait: [edgePercent, ...cancelled].every(Number.isFinite) ?
                Math.min(edgePercent, ...cancelled) : null }];
          })) };
      });
    });
    return { lotCents: lot, principalCents: principal, scenarios };
  });
  return { scope: "partial_delay_only_when_extra_queue_could_close",
    movedFillPremiumBps: PREMIUM_BPS, fundingMonths: matched, mark: through, lots };
}

module.exports = { auditClosingFill, closingFillTrace };
