const { fundingSchedule } = require("./top-up-local-reset-review");
const { buildFundedDepthMenus } = require("./qdii-funded-depth-whole");
const { scoreDeepRule } = require("./qdii-funded-depth-transfer");

const EPS = 1e-8;
const DAYS = Array.from({ length: 28 }, (_, index) => index + 1);
const MODES = ["onTime", "atMostOneMiss", "atMostOneMissAndOneRoundRevert"];

function phaseInputs(inputs) {
  const names = Object.keys(inputs);
  if (!names.length || names.some((name) => !inputs[name]?.rows?.length)) return null;
  const calendars = names.map((name) => new Set(inputs[name].rows.map(({ date }) => date)));
  const mark = inputs[names[0]].rows.findLast(({ date }) => calendars.every((days) => days.has(date)))?.date;
  if (!mark) return null;
  const lanes = Object.fromEntries(names.map((name) => [name, { ...inputs[name], rows: inputs[name].rows.filter(({ date }) => date <= mark) }]));
  const months = Object.values(lanes).flatMap(({ rows, from }) => DAYS.map((day) => new Set(
    fundingSchedule(rows, from, mark, String(day).padStart(2, "0")).map(({ nominal }) => nominal.slice(0, 7)))));
  const common = [...months[0]].filter((month) => months.every((set) => set.has(month)));
  return common.length ? { lanes, common, mark } : null;
}

function studyFundedDepthPhases(inputs, rule) {
  const scope = { rule, authorizesChange: false };
  const panel = phaseInputs(inputs);
  if (!panel || !rule) return { ...scope, status: "no_matched_inputs" };
  const { lanes, common, mark } = panel, months = new Set(common);
  const lags = [...new Set([0, rule.whenTrue, rule.whenFalse])].sort((a, b) => a - b);
  const phaseScores = DAYS.map((payday) => {
    const built = Object.fromEntries(Object.entries(lanes).map(([name, options]) => [name, buildFundedDepthMenus({
      ...options, payday, fundingMonths: months, markAtEnd: true
    }, lags)]));
    if (Object.values(built).some((lane) => !lane || lane.menus.length !== common.length || lane.mark !== mark)) return { payday };
    const byValuation = Object.fromEntries(Object.entries(built).map(([name, lane]) => {
      const score = scoreDeepRule(lane, rule, true);
      const eligible = lane.menus.filter(({ episode }) => episode);
      return [name, { ...score, qualifyingReceipts: eligible.length, rounds: [...new Set(eligible.map(({ episode }) => episode))] }];
    }));
    const worst = Object.fromEntries(MODES.map((mode) => [mode, Object.entries(byValuation).map(([valuation, result]) => ({
      valuation, ...result[mode]
    })).reduce((a, b) => b.edgePercent < a.edgePercent ? b : a)]));
    return { payday, byValuation, worst };
  });
  if (phaseScores.some((row) => !row.worst)) return { ...scope, status: "unverified_phase_principal",
    incompletePaydays: phaseScores.filter((row) => !row.worst).map(({ payday }) => payday) };
  const summary = Object.fromEntries(MODES.map((mode) => {
    const rows = phaseScores.map(({ payday, worst }) => ({ payday, ...worst[mode] }));
    const best = rows.reduce((a, b) => b.edgePercent > a.edgePercent ? b : a);
    const weakest = rows.reduce((a, b) => b.edgePercent < a.edgePercent ? b : a);
    return [mode, { daysAheadInEveryValuation: rows.filter(({ edgePercent }) => edgePercent > EPS).length,
      daysBehindInAnyValuation: rows.filter(({ edgePercent }) => edgePercent < -EPS).length, best, weakest }];
  }));
  return { ...scope, status: "matched_funding_phase_sensitivity_not_independent_tests", mark,
    fundingMonths: common.length, firstMonth: common[0], lastMonth: common.at(-1), phaseScores, summary };
}

module.exports = { studyFundedDepthPhases, phaseInputs, fundedPhaseDays: DAYS };
