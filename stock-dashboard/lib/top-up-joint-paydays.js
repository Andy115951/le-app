const { buildJointRulePanel } = require("./top-up-joint-rule-screen");
const { auditJointTerminal, terminalEdges } = require("./top-up-joint-terminal");

const PAYDAYS = Array.from({ length: 28 }, (_, i) => i + 1), EPS = 1e-8;
const mean = (values) => values.reduce((sum, x) => sum + x, 0) / values.length;

function summarizePaydays(edges, days = PAYDAYS) {
  if (edges.length !== days.length * 2 || edges.some((edge) => !Number.isFinite(edge))) throw new Error("Both funds need complete payday scores");
  const byDay = days.map((day, i) => ({ day, cathay: edges[i], guangfa: edges[days.length + i] }));
  return { meanPercent: mean(edges), worstPercent: Math.min(...edges), bestPercent: Math.max(...edges),
    winDaysBothFunds: byDay.filter(({ cathay, guangfa }) => cathay > EPS && guangfa > EPS).map(({ day }) => day), byDay };
}

function auditJointPaydays(options) {
  const narrow = auditJointTerminal(options);
  const panel = buildJointRulePanel({ ...options, paydays: PAYDAYS });
  const origin = [0, 13, 27];
  const indices = [...origin, ...origin.map((index) => index + PAYDAYS.length)];
  const rules = { fixedShallow1: () => "shallow1", ...Object.fromEntries(Object.entries(narrow.choices).map(([mode, years]) =>
    [mode, (year) => years[year]])) };
  const run = (period) => {
    const rows = panel.annual.filter(({ year }) => year >= period.start && year <= period.end);
    if (rows.at(-1)?.mark !== period.mark || rows.reduce((sum, row) => sum + row.months, 0) !== period.fundingMonths) {
      throw new Error("The expanded payday panel must preserve funding and settlement dates");
    }
    const policies = Object.fromEntries(Object.entries(rules).map(([key, pick]) => {
      const values = terminalEdges(rows, pick, 2 * PAYDAYS.length);
      const original = (key === "fixedShallow1" ? period.fixedShallow1 : period.policies[key]).phasesPercent;
      if (indices.some((index, i) => Math.abs(values[index] - original[i]) > EPS)) {
        throw new Error("The original three paydays must reprice unchanged");
      }
      return [key, summarizePaydays(values)];
    }));
    return { start: period.start, end: period.end, mark: period.mark, fundingMonths: period.fundingMonths, policies };
  };
  const full = run(narrow.full), fiveYears = narrow.fiveYears.map(run);
  const fullRows = panel.annual.filter(({ year }) => year >= full.start && year <= full.end);
  const shallowSingleYearRevert = fullRows.map(({ year }) => {
    const edges = terminalEdges(fullRows, (other) => other === year ? "earliest" : "shallow1", 2 * PAYDAYS.length);
    const { meanPercent, worstPercent, winDaysBothFunds } = summarizePaydays(edges);
    return { year, meanPercent, worstPercent, winDaysBothFunds: winDaysBothFunds.length };
  });
  const everyFiveYearWindow = Object.fromEntries(Object.keys(rules).map((rule) => [rule,
    PAYDAYS.filter((day) => fiveYears.every(({ policies }) => policies[rule].winDaysBothFunds.includes(day)))]));
  return { scope: "historical_payday_exposure_on_common_calendar_no_reselection", through: panel.through,
    paydays: PAYDAYS, choices: narrow.choices, full, fiveYears, everyFiveYearWindow, shallowSingleYearRevert };
}

module.exports = { auditJointPaydays, summarizePaydays };
