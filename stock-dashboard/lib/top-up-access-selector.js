const EPS = 1e-8, OFFSETS = [0, 1], FUNDS = ["cathay", "guangfa"];
const equals = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function selectAccessRule(candidates, perYear, stable) {
  let best = { rule: "earliest", meanPercent: 0, yearsPositive: 0, yearsNegative: 0 };
  for (const rule of candidates) {
    const scores = perYear.map((one) => one[rule]);
    if (scores.some((score) => !Number.isFinite(score))) throw new Error("Only matched training scores can select a rule");
    const yearsPositive = scores.filter((score) => score > EPS).length;
    const yearsNegative = scores.filter((score) => score < -EPS).length;
    if (stable && (yearsPositive < 2 || yearsNegative)) continue;
    const meanPercent = mean(scores);
    if (meanPercent > best.meanPercent + EPS) best = { rule, meanPercent, yearsPositive, yearsNegative };
  }
  return best;
}

function readLanes(report) {
  const expectedCandidates = ["earliest", ...["gross", "net", "units"].flatMap((label) =>
    ["arrival", "frozen", "updated"].map((policy) => `${label}_${policy}`)), "capacity_matched"];
  if (!Array.isArray(report?.candidates) || !equals(report.candidates, expectedCandidates) || report.lotCents !== 80000 ||
      !Array.isArray(report.cases) || report.cases.length !== 30) throw new Error("Use the complete actionable-rule bound report");
  const byId = new Map(report.cases.map((row) => [row.id, row]));
  if (byId.size !== report.cases.length) throw new Error("Access selector requires unique historical scenarios");
  const get = (id) => {
    const row = byId.get(id);
    if (!row || !row.mark || expectedCandidates.some((rule) =>
      !Number.isFinite(row.edges?.[rule]) || !Number.isFinite(row.cancelOne?.[rule])) ||
      row.edges.earliest !== 0 || row.cancelOne.earliest !== 0) throw new Error("Access selector needs matched finite rule scores");
    return row;
  };
  return { get, candidates: expectedCandidates.filter((rule) => rule !== "capacity_matched") };
}

function auditAccessSelector(report) {
  const { get, candidates } = readLanes(report);
  const annualLane = (year, fund, offset) => get(`annual:${year}:${fund}:${offset}`);
  const review = (trainingYears, before) => {
    if (trainingYears.length !== 3 || trainingYears.some((year, i) => i && year !== trainingYears[i - 1] + 1)) {
      throw new Error("Review needs three preceding consecutive years");
    }
    const historical = trainingYears.map((year) => OFFSETS.flatMap((offset) => FUNDS.map((fund) => annualLane(year, fund, offset))));
    if (historical.flat().some(({ mark }) => mark >= before)) throw new Error("Calibration marks must precede the test period");
    const choose = (offsets, stable) => selectAccessRule(candidates, historical.map((cases) => {
      const lanes = cases.filter(({ id }) => offsets.includes(Number(id.at(-1))));
      return Object.fromEntries(candidates.map((rule) => [rule, Math.min(...lanes.map((row) => row.edges[rule]))]));
    }), stable);
    const shared = choose(OFFSETS, false);
    return { trainingYears, latestTrainingMark: historical.flat().map(({ mark }) => mark).sort().at(-1),
      choices: { sharedMean: [shared, shared],
        separateMean: OFFSETS.map((offset) => choose([offset], false)),
        separateStable: OFFSETS.map((offset) => choose([offset], true)) } };
  };
  const score = (selection, lanes) => Object.fromEntries(Object.entries(selection.choices).map(([key, choices]) =>
    [key, lanes.map((row) => {
      const { rule } = choices[Number(row.id.at(-1))];
      return { id: row.id, rule, edgePercent: row.edges[rule], afterCancelOnePercent: row.cancelOne[rule] };
    })]));
  const annual = [2021, 2022].map((year) => {
    const selection = review([year - 3, year - 2, year - 1], `${year}-01-01`);
    const tested = FUNDS.flatMap((fund) => OFFSETS.map((offset) => annualLane(year, fund, offset)));
    return { year, ...selection, results: score(selection, tested) };
  });
  const southernSelection = review([2020, 2021, 2022], "2024-04-01");
  const southernLanes = ["2013-01-01", "2015-01-01"].flatMap((vintage) => OFFSETS.map((offset) =>
    get(`southern:${vintage}:${offset}`)));
  return { scope: "chronological_whole_policy_selection_on_uniform_access_lanes_not_live_execution", candidates, annual,
    southern: { ...southernSelection, results: score(southernSelection, southernLanes) } };
}

module.exports = { auditAccessSelector, selectAccessRule };
