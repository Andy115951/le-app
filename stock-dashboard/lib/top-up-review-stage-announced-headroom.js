const { alignTerms, measureFrozen } = require("./top-up-review-stage-quota-grid");
const { FX_MENU, withStageFxStates } = require("./top-up-review-stage-fx");
const { withNextCapacityFloor } = require("./top-up-review-stage-headroom");
const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { LOT_GRID, LOCKED, fillFractions, withFractionHeadroom, fractionExecution } =
  require("./top-up-review-stage-lot-transfer");

const DAY = 86400000, EPS = 1e-8;
const LOTS = [...new Set(LOT_GRID.map(({ lot }) => lot))];

function monthlyExecutionSignals(rows, waitSessions) {
  let lastMark = 0;
  return rows.flatMap(({ date, deposit }, i) => {
    if (!deposit || i <= lastMark || !rows[i + waitSessions]) return [];
    lastMark = i + waitSessions;
    const month = `${date.slice(0, 7)}-01`;
    const prior = new Date(Date.parse(month) - DAY).toISOString().slice(0, 10);
    return [{ date: prior, episode: month, level: 15 }];
  });
}

function summarizeAnnouncedHeadroom(cases, rules) {
  const aligned = alignTerms({ southern: cases }, [], rules).panels.southern;
  const execution = fractionExecution({ southern: cases }, rules);
  return { matchedRounds: aligned.length, rounds: cases.map(({ episode, entries, mark, status }) =>
    ({ episode, entries, mark: mark ?? null, status })),
    rules: Object.fromEntries(rules.map((rule) => {
      const pick = { rule15: rule, rule20: rule };
      return [rule, { execution: execution[rule].southern, normal: measureFrozen(aligned, pick, false),
        oneRoundRestored: measureFrozen(aligned, pick, true) }];
    })) };
}

function auditAnnouncedHeadroom({ market, rows, terms, protocol, fxRates }) {
  if (!rows.length || !fxRates?.length || !terms?.length) throw new Error("Use dated announced terms, NAV and an FX archive");
  const find = (id) => FX_MENU.find((rule) => rule.id === id);
  const base = fillFractions(LOCKED.map(find)), gates = withFractionHeadroom(base);
  const menu = [find("earliest"), ...base, ...gates];
  const keys = menu.slice(1).map(({ id }) => id);
  const fixed = [{ ...MENU[0], id: "fixed:0:0:0:0" }];
  const prepared = withStageFxStates(rows, fxRates);
  const plans = { publishedNotices: withNextCapacityFloor(prepared, protocol, terms),
    currentTermsOnly: withNextCapacityFloor(prepared, protocol) };
  const signals = monthlyExecutionSignals(rows, protocol.waitSessions);
  const replay = (plan, lot, signalOverrides) => summarizeAnnouncedHeadroom(
    stageCases(plan, market, protocol, lot, rows[0].date, false, fixed, false, menu, false, signalOverrides, false, true), keys);
  const grid = Object.fromEntries(LOTS.map((lot) => [lot, Object.fromEntries(Object.entries(plans).map(([id, plan]) => [id, {
    review: replay(plan, lot, null), monthlyExecution: replay(plan, lot, signals)
  }]))]));
  const summary = (cohort, capacity) => Object.fromEntries(["ungated", "strict", "clip"].map((gate) => {
    const outcomes = Object.values(grid).flatMap((entry) => Object.entries(entry[capacity][cohort].rules)
      .filter(([id]) => (id.match(/:(strict|clip)$/)?.[1] ?? "ungated") === gate).map(([, outcome]) => outcome));
    return [gate, { comparisons: outcomes.length,
      changed: outcomes.filter(({ execution }) => execution.pathsWithDelays > 0).length,
      unsettled: outcomes.filter(({ execution }) => execution.pathsUnsettled > 0).length,
      overdue: outcomes.filter(({ execution }) => execution.pathsWithOverdue > 0).length,
      positive: outcomes.filter(({ normal }) => normal?.status === "matched" && normal.weakestPercent > EPS).length,
      positiveRestored: outcomes.filter(({ oneRoundRestored }) =>
        oneRoundRestored?.status === "matched" && oneRoundRestored.weakestPercent > EPS).length }];
  }));
  return { scope: "southern_announced_terms_and_native_nav_no_actual_account_orders", lots: LOTS,
    from: rows[0].date, through: rows.at(-1).date, scheduledMonthlyWindows: signals.length,
    summary: Object.fromEntries(Object.keys(plans).map((key) => [key, {
      review: summary("review", key), monthlyExecution: summary("monthlyExecution", key)
    }])), cases: grid };
}

module.exports = { auditAnnouncedHeadroom, monthlyExecutionSignals };
