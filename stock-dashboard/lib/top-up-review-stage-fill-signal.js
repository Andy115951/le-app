const { traceReviewAccess } = require("./top-up-review-round-access");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const EPS = 1e-8;
const EARLIEST = { id: "earliest", scope: "all", signal: "blind", percent: 0 };
const MENU = [EARLIEST, ...["receipt", "all"].flatMap((scope) =>
  ["blind", "drop1", "drop2", "rise1", "rise2"].flatMap((signal) =>
    [25, 50].map((percent) => ({ id: `${scope}:${signal}:${percent}`, scope, signal, percent }))))];
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

function fires(signal, row) {
  if (signal === "blind") return true;
  if (!(row.priorCloseDate < row.date) || !Number.isFinite(row.previousReturnPercent)) {
    throw new Error("A fill signal needs a strictly earlier Nasdaq close");
  }
  const threshold = Number(signal.at(-1));
  return signal.startsWith("drop") ? row.previousReturnPercent <= -threshold + EPS :
    row.previousReturnPercent >= threshold - EPS;
}

function policyTrigger(policy, row) {
  if (!policy.forecastKey) return fires(policy.signal, row);
  const projected = row.nextEntryForecasts?.[policy.forecastKey];
  return Number.isFinite(projected) && projected > policy.forecastMarginBps / 100 + EPS;
}

function simulateFillSignal(rows, baseline, receipts, policy, premiumBps, allowDate = null) {
  let due = 0, signalDays = 0, carriedDays = 0, afterReceiptDays = 0, overdueDays = 0, movedLaterCents = 0;
  let missingFxDays = 0, blockedHeadroomDays = 0, missingVxnDays = 0, missingRealizedDays = 0;
  const amounts = rows.map((row, i) => {
    const { headroom, minOrderCents } = row;
    const wanted = due + baseline[i];
    const capacity = Math.min(wanted, headroom);
    let amount = capacity >= minOrderCents ? capacity : 0;
    // Finish previously held cents first; delay only newly available cents.
    const eligible = Math.max(0, amount - due);
    if (eligible && policy.percent && (policy.scope === "all" || receipts.has(i)) && policyTrigger(policy, row)) {
      const fx = row.fxStates?.[policy.fxBuffer];
      if (policy.fxState && !fx) missingFxDays++;
      const realized = policy.rankSource === "realized";
      const rank = (realized ? row.realizedRanks : row.vxnRanks)?.[policy.vxnLag];
      if (policy.vxnGate && !Number.isFinite(rank)) {
        if (realized) missingRealizedDays++;
        else missingVxnDays++;
      }
      const gated = (!policy.fxState || fx === policy.fxState) && (!policy.vxnGate ||
        Number.isFinite(rank) && (policy.vxnGate === "high" ? rank >= policy.rankThreshold : rank < policy.rankThreshold));
      signalDays++;
      const proposed = Math.floor(eligible * policy.percent / 100);
      let hold = proposed;
      if (policy.headroomGate) {
        const { room = 0, minOrderCents: nextMinimum = Infinity } = row.nextCapacityFloor ?? {};
        // Earlier outstanding cents may already displace part of today's baseline into tomorrow.
        const backlog = wanted - amount;
        const spare = Math.max(0, room - backlog);
        hold = policy.headroomGate === "clip" ? Math.min(proposed, spare) : (proposed <= spare ? proposed : 0);
        if (hold + backlog < nextMinimum) hold = 0;
        if (hold < proposed) blockedHeadroomDays++;
      }
      if (gated && (!allowDate || allowDate(row.date)) && amount - hold >= minOrderCents) {
        amount -= hold;
        if (hold) {
          carriedDays++;
          if (!receipts.has(i)) afterReceiptDays++;
        }
        movedLaterCents += hold;
      }
    }
    if (amount < due) overdueDays++;
    due = wanted - amount;
    return amount;
  });
  const cost = costExposure([rows.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: baseline[i], candidateCents: amounts[i] }))]);
  const gross = 100 * (cost.candidateUnits / cost.earliestUnits - 1), exposure = cost.movedUnits / cost.earliestUnits;
  const edgePercent = !due ? netEdge(gross, exposure, 0, premiumBps, 0) : null;
  return { amounts, edgePercent, unsettledCents: due, signalDays, carriedDays, afterReceiptDays, overdueDays,
    ...(policy.keepCosts && !due ? { cost: [gross, exposure] } : {}),
    movedLaterCents, ...(policy.fxState ? { missingFxDays } : {}),
    ...(policy.headroomGate ? { blockedHeadroomDays } : {}), ...(policy.vxnGate ?
      policy.rankSource === "realized" ? { missingRealizedDays } : { missingVxnDays } : {}) };
}

function stageFillWindows(rows, reviews, mark, lot, protocol) {
  const offsets = reviews.length === 1 ? [[0], [1]] : [[0, 0], [0, 1], [1, 0], [1, 1]];
  return offsets.map((path) => {
    const shifted = reviews.map((review, i) => ({ ...review, index: review.index + path[i] }));
    const first = shifted[0].index;
    const span = rows.slice(first, mark + 1), receipts = new Set(shifted.map(({ index }) => index - first));
    const baseline = traceReviewAccess(span, shifted, lot, protocol, path.map(() => 0));
    if (baseline.invested !== lot * reviews.length) return null;
    return { span, baseline: baseline.amounts, receipts, receiptIndices: shifted.map(({ index }) => index - first) };
  });
}

function stageFillSignalPaths(rows, reviews, mark, lot, protocol, premiumBps, menu = MENU) {
  return stageFillWindows(rows, reviews, mark, lot, protocol).map((window) => {
    if (!window) return null;
    return Object.fromEntries(menu.map((rule) => {
      const { amounts, ...score } = simulateFillSignal(window.span, window.baseline, window.receipts, rule, premiumBps);
      return [rule.id, rule.keepTrace ? { ...score, amounts } : score];
    }));
  });
}

function scorePolicy(episodes, id) {
  if (!episodes.length) return null;
  const paths = episodes.map(({ fillSignalPaths }) => fillSignalPaths.map((path) => path[id]));
  const incompleteRounds = paths.filter((xs) => xs.some(({ unsettledCents }) => unsettledCents > 0)).length;
  const overdueRounds = paths.filter((xs) => xs.some(({ overdueDays }) => overdueDays > 0)).length;
  const timely = incompleteRounds ? [] : paths.map((xs) => xs[0].edgePercent);
  const weakest = incompleteRounds ? [] : paths.map((xs) => Math.min(...xs.map(({ edgePercent }) => edgePercent)));
  return { rounds: episodes.length, incompleteRounds, overdueRounds, timelyPercent: mean(timely), weakestPercent: mean(weakest),
    weakestWithOneRestoredPercent: weakest.length ?
      mean(weakest) - Math.max(0, ...weakest) / weakest.length : null,
    strongestRoundPercent: weakest.length ? Math.max(...weakest) : null,
    timelyHoldDays: paths.reduce((n, xs) => n + xs[0].carriedDays, 0),
    timelyHoldDaysAfterReceipt: paths.reduce((n, xs) => n + xs[0].afterReceiptDays, 0),
    positiveWorstCaseRounds: weakest.filter((v) => v > EPS).length };
}

function auditStageFillSignal(training, holdouts) {
  const panel = (rows) => {
    const episodes = rows.filter(({ fillSignalPaths }) => fillSignalPaths?.every(Boolean));
    return { matchedBaselineRounds: episodes.length, policies: Object.fromEntries(
      MENU.map(({ id }) => [id, scorePolicy(episodes, id)])) };
  };
  const fit = panel(training), later = Object.fromEntries(Object.entries(holdouts).map(([key, rows]) => [key, panel(rows)]));
  const choose = (scopes) => MENU.reduce((best, rule) => {
    if (!scopes.includes(rule.scope) || fit.matchedBaselineRounds < 4) return best;
    const pick = fit.policies[rule.id];
    if (pick.overdueRounds || pick.incompleteRounds ||
        pick.weakestWithOneRestoredPercent <= best.percent + EPS) return best;
    return { id: rule.id, percent: pick.weakestWithOneRestoredPercent };
  }, { id: EARLIEST.id, percent: 0 });
  return { scope: "causal_fill_day_signals_no_future_quota_or_prices", candidateCount: MENU.length,
    frozenReceiptOnly: choose(["receipt"]), frozenDaily: choose(["all"]),
    training: fit, holdouts: later };
}

module.exports = { simulateFillSignal, stageFillSignalPaths, stageFillWindows, auditStageFillSignal, scorePolicy,
  priceTriggerMatches: fires, FILL_MENU: MENU };
