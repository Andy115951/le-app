const { priceTouchPaths, summarizeTouchPaths } = require("./top-up-month-end-touch-cost");
const { fillTrace } = require("./top-up-burst-study");
const { startSlackAudit } = require("./top-up-month-end-slack");

const POLICY_KEYS = ["original", "oneSession", "queueGatedOriginal", "queueGatedOneSession", "queueGatedBlindOneSession"];

function earliestReceiptHeadroom(plan, lot) {
  let pending = 0;
  const arrivals = [];
  for (const { deposit, headroom, grossCents, minOrderCents = 100 } of plan) {
    if (deposit) {
      arrivals.push({ available: Math.max(0, headroom - pending), minimum: minOrderCents, pendingBefore: pending, gross: grossCents });
      pending += lot;
    }
    const fill = Math.min(pending, headroom);
    if (fill >= minOrderCents) pending -= fill;
  }
  return arrivals;
}

function queueGatedLags(plan, lot, protocol, lags, arrivals = earliestReceiptHeadroom(plan, lot)) {
  if (arrivals.length !== lags.length) throw new Error("Need a gate for every original receipt");
  const gate = ({ available, minimum }) => available >= minimum && available < lot;
  const immediate = lot - Math.floor(lot * protocol.reservePercent / 100);
  const canAffectOneDay = (row) => gate(row) && (row.available > immediate || immediate < row.minimum);
  return {
    original: lags.slice(),
    oneSession: lags.map((lag) => Math.min(lag, 1)),
    queueGatedOriginal: lags.map((lag, i) => gate(arrivals[i]) ? lag : 0),
    queueGatedOneSession: lags.map((lag, i) => canAffectOneDay(arrivals[i]) ? Math.min(lag, 1) : 0),
    queueGatedBlindOneSession: arrivals.map((row) => Number(canAffectOneDay(row)))
  };
}

function startQueueGateAudit(monthCount) {
  const paths = Object.fromEntries(POLICY_KEYS.map((key) => [key, []]));
  const slack = startSlackAudit(monthCount);
  return {
    add(mask, plan, lot, protocol, lags) {
      const arrivals = earliestReceiptHeadroom(plan, lot);
      const policies = queueGatedLags(plan, lot, protocol, lags, arrivals);
      slack.add(mask, plan, lot, protocol, lags, arrivals);
      const baseline = fillTrace(plan, lot, protocol).amounts;
      for (const [key, schedule] of Object.entries(policies)) {
        const reused = POLICY_KEYS.find((other) => paths[other].at(-1)?.mask === mask &&
          policies[other].every((lag, i) => lag === schedule[i]));
        const price = reused ? paths[reused].at(-1) : priceTouchPaths(plan, lot, protocol, schedule, true);
        const changedFillDates = reused ? price.changedFillDates : fillTrace(plan, lot, protocol, schedule)
          .amounts.filter((amount, i) => amount !== baseline[i]).length;
        paths[key].push({ ...price, mask, waits: schedule.filter(Boolean).length, changedFillDates });
      }
    },
    report() {
      return { ...Object.fromEntries(POLICY_KEYS.map((key) => {
        const data = paths[key], count = data.map(({ waits }) => waits), changed = data.map(({ changedFillDates }) => changedFillDates);
        return [key, { plannedWaitRange: [Math.min(...count), Math.max(...count)],
          noWaitPaths: count.filter((n) => n === 0).length, changedFillDateRange: [Math.min(...changed), Math.max(...changed)],
          pathsWithChangedFills: changed.filter(Boolean).length, ...summarizeTouchPaths(data, monthCount) }];
      })), sameVisitSlack: slack.report() };
    }
  };
}

module.exports = { earliestReceiptHeadroom, queueGatedLags, startQueueGateAudit };
