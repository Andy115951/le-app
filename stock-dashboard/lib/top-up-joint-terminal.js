const { buildJointRulePanel, walkPanel, NAMES } = require("./top-up-joint-rule-screen");

const EPS = 1e-9, MODES = ["mean", "weakest"];
const mean = (values) => values.reduce((sum, x) => sum + x, 0) / values.length;

function terminalEdges(rows, ruleAt, laneCount = 6, { allowYearGaps = false } = {}) {
  if (!Number.isInteger(laneCount) || laneCount < 1 || !rows.length || rows.some((row, i) =>
      !Number.isSafeInteger(row.year) || row.months !== 12 || !Array.isArray(row.earliestUnits) || row.earliestUnits.length !== laneCount ||
      row.earliestUnits.some((units) => !Number.isFinite(units) || units <= 0) ||
      (i && (row.year <= rows[i - 1].year || (!allowYearGaps && row.year !== rows[i - 1].year + 1))))) {
    throw new Error("Terminal replay requires complete consecutive years and valid baseline units");
  }
  const rules = rows.map(({ rules, year }) => rules[ruleAt(year)]);
  if (rules.some((edges) => edges?.length !== laneCount || edges.some((edge) => !Number.isFinite(edge) || edge <= -100))) {
    throw new Error("Each strategy-year needs known fully funded edges for all modeled lanes");
  }
  return Array.from({ length: laneCount }, (_, lane) => {
    let baselineUnits = 0, excessUnits = 0;
    for (const [i, row] of rows.entries()) {
      baselineUnits += row.earliestUnits[lane];
      excessUnits += row.earliestUnits[lane] * rules[i][lane] / 100;
    }
    // Both buy-and-hold arms have the same terminal NAV, so it cancels in the ratio.
    return 100 * excessUnits / baselineUnits;
  });
}

function selectByTerminal(rows, objective, keys = NAMES, laneCount = 6) {
  return keys.reduce((best, rule) => {
    const edges = terminalEdges(rows, () => rule, laneCount);
    const score = objective === "weakest" ? Math.min(...edges) : mean(edges);
    return score > best.score + EPS ? { rule, score } : best;
  }, { rule: "earliest", score: 0 });
}

function auditJointTerminal(options) {
  const { through, annual } = buildJointRulePanel(options);
  const fitted = { annual: walkPanel(annual), terminal: walkPanel(annual, selectByTerminal) };
  if (fitted.annual.length < 5 || JSON.stringify(fitted.annual.map(({ year }) => year)) !==
      JSON.stringify(fitted.terminal.map(({ year }) => year))) throw new Error("The selectors must use the same decision years");
  const years = fitted.annual.map(({ year }) => year);
  const decisions = Object.fromEntries(Object.entries(fitted).flatMap(([key, rows]) => MODES.map((mode) =>
    [`${key}:${mode}`, new Map(rows.map((row) => [row.year, row[mode].rule]))])));
  const score = (edges) => ({ phasesPercent: edges, averagePercent: mean(edges), weakestPercent: Math.min(...edges),
    bothFundsMeanPercent: [mean(edges.slice(0, 3)), mean(edges.slice(3))] });
  const run = (start, count) => {
    const rows = annual.filter(({ year }) => year >= start && year < start + count);
    if (rows.length !== count) throw new Error("The comparison omits a funded year");
    const policies = Object.fromEntries(Object.entries(decisions).map(([mode, chosen]) =>
      [mode, score(terminalEdges(rows, (year) => chosen.get(year)))]));
    const period = { start, end: start + count - 1, mark: rows.at(-1).mark, fundingMonths: rows.reduce((sum, row) => sum + row.months, 0) };
    return { ...period, policies, fixedShallow1: score(terminalEdges(rows, () => "shallow1")) };
  };
  return { scope: "historical_terminal_units_same_cash_and_common_fund_calendars_no_cap", through,
    choices: Object.fromEntries(Object.entries(decisions).map(([key, byYear]) => [key, Object.fromEntries(byYear)])),
    full: run(years[0], years.length), fiveYears: years.slice(0, years.length - 4).map((year) => run(year, 5)) };
}

module.exports = { auditJointTerminal, selectByTerminal, terminalEdges };
