const { isDate } = require("./drawdown-vxn-study");
const { fillTrace } = require("./top-up-burst-study");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { priorDrawdowns, firstPullbackLag, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const LEVELS = [7.5, 10];
const PAYDAYS = ["01", "14", "28"];
const MID = "2025-01-01";
const EPS = 1e-8;
const BUFFER = WAIT + SETTLEMENT;

function priceOnGrid(rows, dates, market, size) {
  const rowByDate = new Map(rows.map((row, i) => [row.date, i]));
  const arrivals = dates.map((date) => rowByDate.get(date));
  if (arrivals.some((i, j) => i === undefined || i + BUFFER >= rows.length || (j && i <= arrivals[j - 1]))) {
    throw new Error("Use ordered available funding dates with a full settlement buffer");
  }
  const depths = priorDrawdowns(rows, market);
  const first = arrivals[0], set = new Set(arrivals);
  const book = rows.slice(first).map((row, i) => ({ ...row, i, deposit: set.has(first + i) }));
  const fill = (delays) => fillTrace(book, size, { reservePercent: 50, purchaseFeeBps: 0 }, delays);
  const base = fill();
  const principal = size * arrivals.length;
  const outcomes = Object.fromEntries(LEVELS.map((level) => {
    const lags = arrivals.map((i) => firstPullbackLag(depths, i, level));
    const result = fill(lags);
    return [level, { fundingsWaiting: lags.filter((lag) => lag > 0).length,
      investedCents: result.invested, versusEarliestPercent: base.invested === principal && result.invested === principal
        ? (result.markedFundCents / base.markedFundCents - 1) * 100 : null }];
  }));
  return { earliestInvestedCents: base.invested, outcomes };
}

function compareLane(usd, local, market, from, day, size) {
  if (!usd.length || !local.length) return { status: "no_shared_funding_months", months: 0 };
  const mark = local.at(-1).date;
  if (usd.at(-1).date !== mark) throw new Error("Use a single terminal date for each calendar sensitivity");
  const usdByDate = new Map(usd.map((row, i) => [row.date, i]));
  const usaSchedule = new Map(fundingSchedule(usd, from, mark, day).map(({ nominal, index }) => [nominal, index]));
  const localSchedule = fundingSchedule(local, from, mark, day);
  const matched = localSchedule.flatMap(({ nominal, index: i }) => {
    const n = usaSchedule.get(nominal);
    const s = usdByDate.get(local[i].date);
    if (n === undefined || s === undefined || s + BUFFER >= usd.length || !local[i - 1] || i + 1 + BUFFER >= local.length) return [];
    if (usd[n].date > local[i].date) throw new Error("Fund modeled open dates must be a subset of US sessions");
    return [{ nominal, native: usd[n].date, fund: local[i].date, earlier: local[i - 1].date, later: local[i + 1].date }];
  });
  if (!matched.length) return { status: "no_shared_funding_months", months: 0 };
  const usdOnLocalDates = local.map((row) =>
    ({ ...row, nav: usd[usdByDate.get(row.date)].nav, minOrderCents: 100, headroom: Infinity }));
  const run = (basis, dateKey) => priceOnGrid(basis, matched.map((row) => row[dateKey]), market, size);
  const variants = { nativeUsd: run(usd, "native"), fundArrivalUsdGrid: run(usd, "fund"),
    fundArrivalFundGrid: run(usdOnLocalDates, "fund"), fundOnTime: run(local, "fund"),
    fundEarlierCash: run(local, "earlier"), fundLaterCash: run(local, "later") };
  const summarize = (level) => {
    const edges = Object.fromEntries(Object.entries(variants).map(([key, v]) => [key, v.outcomes[level].versusEarliestPercent]));
    const delta = (a, b) => [edges[a], edges[b]].every(Number.isFinite) ? edges[a] - edges[b] : null;
    const arrival = delta("fundArrivalUsdGrid", "nativeUsd");
    const grid = delta("fundArrivalFundGrid", "fundArrivalUsdGrid");
    const shifts = [edges.fundEarlierCash, edges.fundOnTime, edges.fundLaterCash];
    const worstShift = shifts.every(Number.isFinite) ? Math.min(...shifts) : null;
    return { versusEarliestPercent: edges, arrivalShiftPoints: arrival, remainingGridPoints: grid,
      combinedCalendarPoints: arrival === null || grid === null ? null : arrival + grid,
      worstFundArrivalShiftPercent: worstShift, allFundShiftsPositive: worstShift === null ? null : worstShift > EPS };
  };
  return { status: "shared_funding_months", months: matched.length, mark, principalCents: size * matched.length,
    changedArrivalDates: matched.filter(({ native, fund }) => native !== fund).length,
    changedMonthPairs: matched.filter(({ native, fund }) => native !== fund).map(({ nominal, native, fund }) => ({ nominal, native, fund })),
    policies: Object.fromEntries(LEVELS.map((level) => [level, summarize(level)])) };
}

function auditPullbackCalendar({ market, rows, from, through, size = 4000 }) {
  const checked = (series, field) => Array.isArray(series) && series.length && series.every((row, i) =>
    isDate(row.date) && (!i || row.date > series[i - 1].date) && Number.isFinite(row[field]) && row[field] > 0);
  if (!isDate(from) || !isDate(through) || from >= through || !Number.isSafeInteger(size) || size < 2 ||
      !checked(market, "adjustedClose") || !checked(rows, "nav") || market.filter(({ date }) => date < from).length < 252) {
    throw new Error("Require checked fund and market calendars, enough warmup, and known modeled capacity");
  }
  const quotes = new Set(market.map(({ date }) => date));
  if (rows.some(({ date, headroom, minOrderCents }) => !quotes.has(date) || date < from ||
        !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
        !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0)) {
    throw new Error("Require checked fund and market calendars, enough warmup, and known modeled capacity");
  }
  const panel = (start, end) => {
    const local = rows.filter(({ date }) => date >= start && date <= end);
    const mark = local.at(-1)?.date ?? null;
    const usd = market.filter(({ date }) => date >= start && date <= mark)
      .map(({ date, adjustedClose: nav }) => ({ date, nav, minOrderCents: 100, headroom: Infinity }));
    return { from: start, mark,
      paydays: Object.fromEntries(PAYDAYS.map((day) => [Number(day), compareLane(usd, local, market, start, day, size)])) };
  };
  return { scope: "historical_calendar_path_and_symmetric_counterfactual_cash_arrival_no_new_orders", through, levels: LEVELS,
    earlierBlock: from < MID ? panel(from, through < MID ? through : "2024-12-31") : null,
    recentBlock: through >= MID ? panel(from > MID ? from : MID, through) : null };
}

module.exports = { auditPullbackCalendar };
