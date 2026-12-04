const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { isDate } = require("./drawdown-vxn-study");

const PAYDAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const RULES = {
  earliest: () => false,
  fixed1: () => true,
  waitOutsideTurn: (turn) => !turn,
  waitInsideTurn: (turn) => turn,
  waitOutsideExactTurn: (_, realizedTurn) => !realizedTurn
};
const DAY_MS = 86_400_000, EPS = 1e-9;
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function expectedTurnAfter(date) {
  const next = new Date(date);
  do {
    next.setUTCDate(next.getUTCDate() + 1);
  } while (next.getUTCDay() === 0 || next.getUTCDay() === 6);
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  return next.getUTCDate() <= 5 || next.getUTCDate() >= last - 2;
}

function indexTurnLabels(market) {
  let dayInMonth = 0;
  return market.map(({ date }, i) => {
    const month = date.slice(0, 7);
    dayInMonth = market[i - 1]?.date.slice(0, 7) === month ? dayInMonth + 1 : 1;
    return dayInMonth <= 3 || Boolean(market[i + 1] && market[i + 1].date.slice(0, 7) !== month);
  });
}

function actualIndexTurn(market, from, through, labels = indexTurnLabels(market)) {
  const seen = { turn: [], other: [] };
  market.forEach(({ date, adjustedClose }, i) => {
    if (date < from || date > through || !market[i - 1] || !market[i + 1]) return;
    const bucket = labels[i] ? "turn" : "other";
    seen[bucket].push(100 * (adjustedClose / market[i - 1].adjustedClose - 1));
  });
  return Object.fromEntries(Object.entries(seen).map(([key, values]) =>
    [key, { sessions: values.length, meanReturnPercent: mean(values) }]));
}

function scoreLane(calendar, rows, indices, rule, crossedTurns = []) {
  const strata = new Map();
  const total = [0, 0];
  const excess = [0, 0];
  let waits = 0, calendarDays = 0;
  for (const i of indices) {
    const { date } = calendar[i], next = calendar[i + 1].date;
    const duration = (Date.parse(next) - Date.parse(date)) / DAY_MS;
    const delay = RULES[rule](expectedTurnAfter(date), crossedTurns[i]);
    const key = date.slice(0, 4) + ":" + duration;
    if (!strata.has(key)) strata.set(key, { size: 0, waits: 0, excess: [0, 0] });
    const group = strata.get(key);
    group.size++;
    if (delay) {
      group.waits++;
      waits++;
      calendarDays += duration;
    }
    rows.forEach((nav, fund) => {
      const units = 1 / nav[i].nav;
      const edge = 0.5 * (1 / nav[i + 1].nav - units);
      total[fund] += units;
      group.excess[fund] += edge;
      if (delay) excess[fund] += edge;
    });
  }
  const expected = total.map((_, fund) => [...strata.values()].reduce((sum, group) =>
    sum + group.excess[fund] * group.waits / group.size, 0));
  return { waits, calendarDays,
    edgesPercent: total.map((units, fund) => 100 * excess[fund] / units),
    versusMatchedWaitPoints: total.map((units, fund) => 100 * (excess[fund] - expected[fund]) / units) };
}

function auditMonthTurn({ market, reference, other, through, periods }) {
  if (!periods.length || periods.some(({ from, through: last }, i) => !isDate(from) || !isDate(last) ||
      !from.endsWith("-01-01") || !last.endsWith("-12-31") || from >= last || last >= through ||
      (i && periods[i - 1].through >= from))) {
    throw new Error("Supply separate full calendar-year blocks before the checked endpoint");
  }
  const paired = pairedFundCalendars({ reference, other, from: periods[0].from, through });
  if (paired.calendar.at(-1) !== through) throw new Error("A matched historical endpoint is required");
  const calendar = paired.rows[0];
  const labels = indexTurnLabels(market), turnsToDate = new Map();
  let seen = 0;
  market.forEach(({ date }, i) => turnsToDate.set(date, seen += Number(labels[i])));
  if (calendar.some(({ date }) => !turnsToDate.has(date))) throw new Error("Modeled fund days must match index sessions");
  const crossedTurns = calendar.map(({ date }, i) => calendar[i + 1] &&
    turnsToDate.get(calendar[i + 1].date) > turnsToDate.get(date));
  const reports = periods.map(({ from, through: last }) => {
    const frequency = (Number(last.slice(0, 4)) - Number(from.slice(0, 4)) + 1) * 12;
    const dates = PAYDAYS.map((day) => fundingSchedule(calendar, from, through, String(day).padStart(2, "0"))
      .filter(({ nominal }) => nominal <= last).map(({ index }) => index));
    if (dates.some((indices) => indices.length !== frequency || calendar[indices.at(-1) + 1]?.date > last)) {
      throw new Error("A full evaluation block must settle all funding phases before its end");
    }
    const rules = Object.fromEntries(Object.keys(RULES).map((rule) => {
      const phases = dates.map((indices, i) => ({ day: PAYDAYS[i], ...scoreLane(calendar, paired.rows, indices, rule, crossedTurns) }));
      const edges = phases.flatMap(({ edgesPercent }) => edgesPercent);
      const fixedComparison = phases.flatMap(({ versusMatchedWaitPoints }) => versusMatchedWaitPoints);
      return [rule, { meanPercent: mean(edges), weakestPercent: Math.min(...edges),
        daysPositiveOnBothFunds: phases.filter(({ edgesPercent }) => edgesPercent.every((edge) => edge > EPS)).length,
        meanVersusMatchedWaitPoints: mean(fixedComparison), meanWaits: mean(phases.map(({ waits }) => waits)), phases }];
    }));
    return { from, through: last, fundingMonths: frequency, index: actualIndexTurn(market, from, last, labels), rules };
  });
  return { scope: "historical_same_extra_principal_common_modeled_rmb_calendar", through,
    unmatchedDates: paired.unmatchedDates, reports };
}

module.exports = { auditMonthTurn, actualIndexTurn, expectedTurnAfter, scoreLane };
