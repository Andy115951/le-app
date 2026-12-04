const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");

const EFFECTIVE = "2026-07-21";
const LIMIT = 20000;
const PAYDAYS = [1, 14, 28];

function priorityOutcome(ordinary, extra, cap) {
  if ([ordinary, extra, cap].some((v) => !Number.isSafeInteger(v) || v < 0) || cap === 0 || ordinary > cap || extra > cap) {
    throw new Error("Both modeled requests must fit the cap individually");
  }
  if (ordinary + extra <= cap) return "both_fit";
  if (ordinary === extra) return "unresolved_tie";
  return extra > ordinary ? "ordinary_at_risk" : "extra_at_risk";
}

function auditProtectedTrace(plan, lags, protocol) {
  const budget = protocol.budgetCents;
  const depositIndices = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  if (lags.length !== depositIndices.length || lags.some((lag) => lag !== 0 && lag !== 1)) {
    throw new Error("Use one release decision per funded lot: earliest or half held one session");
  }
  const trace = fillTrace(plan, budget, protocol, lags);
  const releases = new Map();
  const release = (i, amount) => releases.set(i, (releases.get(i) ?? 0) + amount);
  for (const [j, i] of depositIndices.entries()) {
    const tail = lags[j] ? Math.floor(budget * protocol.reservePercent / 100) : 0;
    release(i, budget - tail);
    if (tail) release(i + 1, tail);
  }
  let pending = 0;
  const outcome = { coRequestDays: 0, ordinaryAtRiskDays: 0, extraAtRiskDays: 0, unresolvedTieDays: 0,
    protectedClippedDays: 0, protectedSkippedDays: 0 };
  for (const [i, row] of plan.entries()) {
    const { grossCents: cap, headroom, minOrderCents } = row;
    if (row.i !== i || cap !== LIMIT || !Number.isSafeInteger(headroom) || headroom < 0 || headroom > cap ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0) {
      throw new Error("Use the reviewed Southern I CNY 200 notice window");
    }
    pending += releases.get(i) ?? 0;
    const ordinary = cap - headroom;
    const rawExtra = Math.min(pending, cap);
    const cappedExtra = rawExtra >= minOrderCents ? rawExtra : 0;
    const protectedExtra = trace.amounts[i];
    if (priorityOutcome(ordinary, protectedExtra, cap) !== "both_fit") throw new Error("Protected trace exceeded cap");
    if (ordinary > 0 && cappedExtra > 0) {
      outcome.coRequestDays++;
      switch (priorityOutcome(ordinary, cappedExtra, cap)) {
        case "ordinary_at_risk": outcome.ordinaryAtRiskDays++; break;
        case "extra_at_risk": outcome.extraAtRiskDays++; break;
        case "unresolved_tie": outcome.unresolvedTieDays++; break;
      }
    }
    if (protectedExtra < cappedExtra) outcome[protectedExtra ? "protectedClippedDays" : "protectedSkippedDays"]++;
    pending -= protectedExtra;
  }
  const principalCents = budget * depositIndices.length;
  return { ...outcome, principalCents, fullyDeployed: trace.invested === principalCents,
    protectedTerminalFundCents: trace.invested === principalCents ? trace.markedFundCents : null };
}

function auditSouthernOrderPriority(rows, protocol) {
  const capacity = configureCapacity(rows, protocol, "announced");
  const sizes = [...new Set([protocol.budgetCents, 2 * LIMIT, 4 * LIMIT])];
  const bySchedule = Object.fromEntries(PAYDAYS.map((day) => {
    const lots = fundingDates(capacity, day).filter(({ date, index }) => date >= EFFECTIVE && capacity[index + protocol.waitSessions]);
    if (!lots.length) return [day, { fundedLots: 0, sizes: [] }];
    const dates = new Set(lots.map(({ date }) => date));
    const plan = capacity.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1)
      .map((row, i) => ({ ...row, i, deposit: dates.has(row.date) }));
    const scores = sizes.map((budgetCents) => {
      const model = { ...protocol, budgetCents };
      const summarize = (lag) => auditProtectedTrace(plan, lots.map(() => lag), model);
      const earliest = summarize(0), waitHalfOne = summarize(1);
      const a = earliest.protectedTerminalFundCents, b = waitHalfOne.protectedTerminalFundCents;
      return { budgetCents, earliest, waitHalfOne, protectedWaitEdgePercent: a > 0 && b !== null ? (b / a - 1) * 100 : null };
    });
    return [day, { fundedLots: lots.length, through: plan.at(-1).date, sizes: scores }];
  }));
  return { scope: "independent_request_probes_on_protected_ledger_not_issuer_confirmation_or_orders", effective: EFFECTIVE,
    grossLimitCents: LIMIT, bySchedule };
}

module.exports = { priorityOutcome, auditProtectedTrace, auditSouthernOrderPriority };
