const { fillTrace } = require("./top-up-burst-study");
const { matureQueuePlans } = require("./top-up-payoff-queue");
const { latestPriorCloses } = require("./top-up-arrival-anchor");

const PHASES = [1, 14, 28], EPS = 1e-9, BUFFER = 27;
const WEEKLY = [0, 5, 10, 15, 20];
const SCHEDULES = {
  earliest: () => [0], daily: () => [0, 1, 2, 3, 4], weekly: () => WEEKLY,
  weeklyAccelerated: (closes, index) => {
    const anchor = closes[index];
    if (!(anchor > 0)) throw new Error("Use a prior close as the staged funding anchor");
    for (let lag = 1; lag < WEEKLY.at(-1); lag++) {
      if (!(closes[index + lag] > 0)) throw new Error("A staged decision needs a prior close");
      if (closes[index + lag] / anchor <= 0.98 + 1e-12) return WEEKLY.map((offset) => Math.min(offset, lag));
    }
    return WEEKLY;
  }
};
const ARMS = Object.keys(SCHEDULES).slice(1);
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function stagedTrace(rows, arrivals, markIndex, lot, offsetsAt) {
  const start = arrivals[0];
  if (!rows[markIndex] || !Number.isSafeInteger(lot) || lot < 1 || !rows[start] ||
      arrivals.some((index, j) => !Number.isInteger(index) || index < 0 || index > markIndex || j && index <= arrivals[j - 1])) {
    throw new Error("Staged orders require distinct funded dates and a common settlement mark");
  }
  const release = new Map(), deposits = new Set(arrivals);
  for (const index of arrivals) {
    const offsets = offsetsAt(index);
    if (!offsets.length || offsets[0] !== 0 || offsets.some((lag, i) =>
      !Number.isSafeInteger(lag) || lag < 0 || index + lag > markIndex || i && lag < offsets[i - 1])) {
      throw new Error("Every staged amount must be scheduled at or after funding and by settlement");
    }
    offsets.forEach((lag, i) => {
      const amount = Math.floor(lot * (i + 1) / offsets.length) - Math.floor(lot * i / offsets.length);
      release.set(index + lag, (release.get(index + lag) ?? 0) + amount);
    });
  }
  let cash = 0, ready = 0, invested = 0, units = 0, cashDays = 0;
  const fills = [];
  for (let i = start; i <= markIndex; i++) {
    const { nav, headroom, minOrderCents } = rows[i];
    if (deposits.has(i)) cash += lot;
    ready += release.get(i) ?? 0;
    const available = Math.min(headroom, ready);
    const buy = available >= minOrderCents ? available : 0;
    ready -= buy;
    cash -= buy;
    invested += buy;
    units += buy / nav;
    if (i < markIndex) cashDays += cash;
    if (ready > cash || cash < 0) throw new Error("No staged arm can use unarrived cash");
    fills.push(buy);
  }
  const principal = lot * arrivals.length;
  if (cash !== principal - invested || cash !== ready) throw new Error("Staged principal and final released cash must reconcile");
  return { fills, invested, markValue: units * rows[markIndex].nav, meanCashDays: cashDays / principal };
}

function priceLane(rows, closes, arrivals, markIndex, lot) {
  const replay = (policy) => stagedTrace(rows, arrivals, markIndex, lot, (index) => SCHEDULES[policy](closes, index));
  const early = replay("earliest"), deposits = new Set(arrivals), first = arrivals[0];
  const reference = fillTrace(rows.slice(first, markIndex + 1).map((row, i) => ({ ...row, i, deposit: deposits.has(first + i) })),
    lot, { reservePercent: 0, purchaseFeeBps: 0 });
  if (early.invested !== reference.invested || early.fills.some((amount, i) => amount !== reference.amounts[i]) ||
      Math.abs(early.markValue - reference.markedFundCents) > EPS * Math.max(1, early.markValue)) {
    throw new Error("Staging's earliest arm must agree with the existing shared queue");
  }
  const principal = lot * arrivals.length;
  return { earliestPendingCents: principal - early.invested, arms: Object.fromEntries(ARMS.map((name) => {
    const arm = replay(name), paired = early.invested === principal && arm.invested === principal;
    return [name, { pendingCents: principal - arm.invested, meanExtraCashDays: arm.meanCashDays - early.meanCashDays,
      edgePercent: paired ? 100 * (arm.markValue / early.markValue - 1) : null }];
  })) };
}

function summarize(windows) {
  return Object.fromEntries(ARMS.map((arm) => {
    const lanes = windows.map(({ paydays }) => PHASES.map((day) => paydays[day].arms[arm]));
    const values = lanes.filter((rows) => rows.every(({ edgePercent }) => edgePercent !== null));
    const means = values.map((rows) => mean(rows.map(({ edgePercent }) => edgePercent)));
    const worst = values.map((rows) => Math.min(...rows.map(({ edgePercent }) => edgePercent)));
    return [arm, { scored: values.length, unmatched: lanes.length - values.length, meanEdgePercent: mean(means),
      winsEveryPhase: worst.filter((edge) => edge > EPS).length,
      bestWeakestPhasePercent: worst.length ? Math.max(...worst) : null,
      meanExtraCashDays: mean(values.map((rows) => mean(rows.map(({ meanExtraCashDays }) => meanExtraCashDays)))) }];
  }));
}

function auditStagedWaits({ rows, market, from, lot = 4000, horizons = [60] }) {
  if (rows.some(({ nav, headroom, minOrderCents }) => !(Number.isFinite(nav) && nav > 0) ||
      !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
      !Number.isSafeInteger(minOrderCents) || minOrderCents < 1)) throw new Error("Use valid historical marks and capacity");
  const plans = matureQueuePlans(rows.map((row, index) => ({ ...row, index })), from, BUFFER);
  const closes = latestPriorCloses(rows, market);
  return { scope: "historical_fixed_staging_equal_principal_no_new_signals_or_orders", horizonReports: horizons.map((months) => {
    const windows = plans.flatMap(({ start }, i) => {
      const block = plans.slice(i, i + months);
      if (block.length !== months) return [];
      const last = block.at(-1), markIndex = Math.max(...last.deposits.map(({ index }) => index)) + BUFFER;
      const paydays = Object.fromEntries(PHASES.map((day, phase) =>
        [day, priceLane(rows, closes, block.map(({ deposits }) => deposits[phase].index), markIndex, lot)]));
      return [{ from: start, mark: rows[markIndex].date, paydays }];
    });
    let stop = "";
    const disjoint = windows.filter(({ from: start, mark }) => {
      if (start <= stop) return false;
      stop = mark;
      return true;
    });
    return { months, rolling: summarize(windows), disjoint: summarize(disjoint), windows };
  }) };
}

module.exports = { auditStagedWaits, stagedTrace, SCHEDULES };
