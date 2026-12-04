const DAY_MS = 86_400_000;
const MAX_DAYS = 3660;

function parseDate(value, field) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const time = Date.parse(value + "T00:00:00Z");
    if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value) return time;
  }
  throw new Error(`Invalid ${field}: expected a calendar date (YYYY-MM-DD)`);
}

function money(value, field, date, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${date}: ${field} must be an integer in cents, at least ${minimum}`);
  }
  return value;
}

function makePath() {
  return { cash: 0, markedInvestments: 0, orderCount: 0 };
}

function addOrder(path, gross, nav, terminalNav, feeMultiplier) {
  if (gross === 0) return;
  path.cash -= gross;
  path.orderCount++;
  path.markedInvestments += (gross / feeMultiplier) * (terminalNav / nav);
}

function summarize(path, fundedCents) {
  const terminalCents = Math.round(path.markedInvestments + path.cash);
  if (!Number.isSafeInteger(terminalCents)) throw new Error("Terminal value is outside the supported range");
  return {
    orderCount: path.orderCount,
    investedCents: fundedCents - path.cash,
    unspentCashCents: path.cash,
    terminalCents
  };
}

function replayQdiiExtra(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Expected a replay object");
  const { from, through, days, purchaseFeeBps = 0 } = config;
  const fromTime = parseDate(from, "from");
  const length = (parseDate(through, "through") - fromTime) / DAY_MS + 1;
  if (length < 1 || length > MAX_DAYS || !Array.isArray(days) || days.length !== length) {
    throw new Error("Supply every calendar day between the start and valuation dates, in order (1 to 3660 days)");
  }
  if (!Number.isInteger(purchaseFeeBps) || purchaseFeeBps < 0 || purchaseFeeBps > 500) {
    throw new Error("purchaseFeeBps must be an integer between 0 and 500");
  }
  const feeMultiplier = 1 + purchaseFeeBps / 10_000;
  const terminalNav = days.at(-1)?.nav;
  if (days.at(-1)?.state !== "open" || !Number.isFinite(terminalNav) || terminalNav <= 0) {
    throw new Error("The valuation date (through) must be open with a positive NAV");
  }
  const actual = makePath(), earliest = makePath();
  let fundedCents = 0;
  let openDays = 0;

  for (let i = 0; i < length; i++) {
    const date = new Date(fromTime + i * DAY_MS).toISOString().slice(0, 10);
    const day = days[i];
    if (!day || day.date !== date) throw new Error(`${date}: missing or out-of-order calendar entry`);
    if (day.state === "closed") {
      if (["nav", "netCapacityCents", "minOrderCents"].some((field) => Object.hasOwn(day, field)) ||
          (day.readyCents !== undefined && day.readyCents !== 0) ||
          (day.filledCents !== undefined && day.filledCents !== 0)) {
        throw new Error(`${date}: closed days cannot carry NAV, dealing inputs, or nonzero cash movements`);
      }
      continue;
    }
    if (day.state !== "open") throw new Error(`${date}: state must be verified open or closed`);
    if (!Number.isFinite(day.nav) || day.nav <= 0) throw new Error(`${date}: expected a positive NAV`);
    const ready = money(day.readyCents, "readyCents", date);
    const filled = money(day.filledCents, "filledCents", date);
    const cap = money(day.netCapacityCents, "netCapacityCents", date);
    const min = money(day.minOrderCents, "minOrderCents", date, 1);
    fundedCents += ready;
    if (!Number.isSafeInteger(fundedCents)) throw new Error("Total funded cash is outside the supported range");
    actual.cash += ready;
    earliest.cash += ready;
    if (filled > actual.cash || filled > cap || (filled > 0 && filled < min)) {
      throw new Error(`${date}: confirmed fill exceeds ready cash or capacity, or is below the order minimum`);
    }
    const candidate = Math.min(earliest.cash, cap);
    addOrder(actual, filled, day.nav, terminalNav, feeMultiplier);
    addOrder(earliest, candidate >= min ? candidate : 0, day.nav, terminalNav, feeMultiplier);
    openDays++;
  }

  const actualSummary = summarize(actual, fundedCents);
  const earliestSummary = summarize(earliest, fundedCents);
  const delta = actualSummary.terminalCents - earliestSummary.terminalCents;
  return {
    scope: "earmarked_extra_cash_only",
    from, through, openDays, purchaseFeeBps, fundedCents,
    actual: actualSummary,
    earliest: earliestSummary,
    actualMinusEarliestCents: delta,
    actualVsEarliestPercent: earliestSummary.terminalCents > 0 ? 100 * (delta / earliestSummary.terminalCents) : null
  };
}

module.exports = { replayQdiiExtra };
