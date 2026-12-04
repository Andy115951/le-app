const { remainderGuardOrder } = require("./qdii-minimum-queue");
const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { isDate } = require("./drawdown-vxn-study");

const DAY = 86400000;
const PAYDAYS = [1, 14, 28];
const LOTS = [4000, 20050, 80000, 80050];
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;

function buildNoticeBook(periods, protocol) {
  const closed = new Set(periods.flatMap(({ nasdaqCalendar, precedingClosures = [] }) =>
    [...nasdaqCalendar.closedDates, ...precedingClosures.map(({ date }) => date)]));
  // Constant fixtures pass through the existing calendar verifier; no price is read or scored.
  const market = [];
  for (let t = Date.parse(periods[0].from) - 7 * DAY; t <= Date.parse(periods.at(-1).through); t += DAY) {
    const day = new Date(t), date = day.toISOString().slice(0, 10);
    if (![0, 6].includes(day.getUTCDay()) && !closed.has(date)) market.push({ date, adjustedClose: 1 });
  }
  const { rows } = continuousReplayRows(periods, protocol, market, market.map(({ date }) => ({ date, nav: 1 })));
  return configureCapacity(rows, protocol, "announced").map(({ date, headroom, minOrderCents }) =>
    ({ date, headroom, minOrderCents }));
}

function monthlyFunding(rows, payday) {
  const dates = [];
  let nominal = new Date(`${rows[0].date.slice(0, 7)}-${String(payday).padStart(2, "0")}T00:00:00Z`), index = 0;
  const end = Date.parse(rows.at(-1).date);
  while (nominal.getTime() <= end) {
    const date = nominal.toISOString().slice(0, 10);
    while (rows[index].date < date) index++;
    dates.push(index);
    nominal.setUTCMonth(nominal.getUTCMonth() + 1);
  }
  return dates;
}

function compareRecurringCarry(rows, funding, size, skip = -1) {
  const walk = (guard) => {
    let next = 0, pending = 0, invested = 0, filledLots = 0, cashDays = 0, orderCount = 0, maxIdle = 0;
    const delay = [];
    for (const [i, { headroom, minOrderCents }] of rows.entries()) {
      while (funding[next] === i) { pending += size; next++; }
      const cap = i === skip ? 0 : headroom;
      const amount = guard ? remainderGuardOrder(pending, cap, minOrderCents) : Math.min(pending, cap);
      if (amount >= minOrderCents) {
        pending -= amount;
        invested += amount;
        orderCount++;
        while ((filledLots + 1) * size <= invested) delay.push(i - funding[filledLots++]);
      }
      if (i + 1 < rows.length) cashDays += pending;
      maxIdle = Math.max(maxIdle, pending);
    }
    if (pending + invested !== funding.length * size) throw new Error("Simulated principal must reconcile exactly");
    return { filledLots, investedCents: invested, remainingCents: pending, orderCount, maxIdleCents: maxIdle,
      cashDaysCents: cashDays, meanCompletedDelayOpenDays: mean(delay) };
  };
  return { greedy: walk(false), guard: walk(true) };
}

function studyRecurringCarry({ rows, lots = LOTS, paydays = PAYDAYS }) {
  if (!rows.length || rows.length > 1000 || Date.parse(rows.at(-1).date) - Date.parse(rows[0].date) > 3650 * DAY ||
      !rows.every(({ date, headroom, minOrderCents }, i) => isDate(date) &&
      (!i || date > rows[i - 1].date) && Number.isSafeInteger(headroom) && headroom >= 0 &&
      Number.isSafeInteger(minOrderCents) && minOrderCents > 0) ||
      !lots.every((n) => Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(n * 121 * rows.length)) ||
      !paydays.every((n) => Number.isInteger(n) && n >= 1 && n <= 28)) throw new Error("Use bounded, dated capacity scenarios");
  const skippable = rows.flatMap(({ headroom, minOrderCents }, i) => headroom >= minOrderCents ? [i] : []);
  return { scope: "modeled_recurring_principal_deployment_not_returns_or_orders", modeledOpenings: rows.length,
    from: rows[0].date, through: rows.at(-1).date, cases: lots.flatMap((size) => paydays.map((payday) => {
      const funded = monthlyFunding(rows, payday);
      const nominal = compareRecurringCarry(rows, funded, size);
      const stress = skippable.map((i) => compareRecurringCarry(rows, funded, size, i));
      const delta = (key, score) => score.guard[key] - score.greedy[key];
      const range = (key) => stress.length ? { min: Math.min(...stress.map((x) => delta(key, x))),
        max: Math.max(...stress.map((x) => delta(key, x))) } : null;
      return { budgetCentsPerReceipt: size, payday, fundedMonths: funded.length, nominal,
        oneExtraAccessMiss: { scenarios: stress.length, investedCentsDelta: range("investedCents"),
          cashDaysCentsDelta: range("cashDaysCents"), casesGuardDeploysLess: stress.filter((x) => delta("investedCents", x) < 0).length } };
    })) };
}

module.exports = { buildNoticeBook, compareRecurringCarry, studyRecurringCarry };
