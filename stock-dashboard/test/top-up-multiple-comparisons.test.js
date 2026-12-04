const test = require("node:test");
const assert = require("node:assert/strict");
const { auditPolicyRanking, calendarActions, chooseAfterTrainingOmissions,
  auditOmissionCosts } = require("../lib/top-up-multiple-comparisons");
const { terminalEdges } = require("../lib/top-up-joint-terminal");

test("ranking keeps funds separate and fits the expanded menu only on already settled years", () => {
  const keys = ["earliest", "fixed1", "novel"], paydays = [1, 14];
  const annual = Array.from({ length: 8 }, (_, i) => ({
    year: 2000 + i, from: `${2000 + i}-01-01`, mark: `${2001 + i}-01-03`, months: 12,
    earliestUnits: [100, 100, 100, 100],
    rules: { earliest: [0, 0, 0, 0], fixed1: [-0.01, -0.02, -0.01, -0.02],
      novel: Array(4).fill(i < 6 ? 0.25 : -0.5) }
  }));
  const { historical, rolling } = auditPolicyRanking(annual, keys, paydays);
  assert.equal(historical.comparisons, 8);
  assert.equal(historical.maxObserved.rule, "novel");
  assert.deepEqual(rolling.original.weakest.choices, { 2006: "earliest", 2007: "earliest" });
  assert.deepEqual(rolling.expanded.weakest.choices, { 2006: "novel", 2007: "novel" });
  assert.equal(rolling.expanded.weakest.meanTerminalPercent, -0.5);
  assert.equal(rolling.expanded.weakest.jointlyPositivePaydays, 0);
  assert.throws(() => auditPolicyRanking(annual.filter(({ year }) => year !== 2003), keys, paydays), /consecutive/);
});

test("the additional rules use the original gap signals and complementary turn-of-month labels", () => {
  const dates = ["2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04", "2024-01-05", "2024-01-08"];
  const market = dates.map((date, i) => ({ date, adjustedClose: 100 + i }));
  const calendar = [dates[1], dates[4], dates[5]];
  const rules = calendarActions(market, calendar, calendar);
  assert.equal(rules.gapAny(1), 1);
  assert.equal(rules.gapUp(1), 1);
  assert.equal(rules.gapDown(1), 0);
  assert.equal(rules.monthTurnInside(0), 1);
  assert.equal(rules.monthTurnOutside(1), 1);
});

test("a selected winner stays fixed through the held window, with settlement purging and matched units", () => {
  const keys = ["earliest", "fixed1", "novel"], paydays = [1];
  const annual = Array.from({ length: 13 }, (_, i) => ({
    year: 2000 + i, from: `${2000 + i}-01-01`, mark: `${2001 + i}-01-03`, months: 12,
    earliestUnits: Array(2).fill(i === 7 ? 300 : 100),
    rules: { earliest: [0, 0], fixed1: Array(2).fill(i === 5 ? 10 : 0),
      novel: Array(2).fill(i < 6 ? 0.25 : i === 7 ? 0.2 : -1) }
  }));
  const { lockedRankStability: stability } = auditPolicyRanking(annual, keys, paydays).rolling.expanded;
  const [two] = stability[2].folds, [three] = stability[3].folds;
  assert.deepEqual(two.trainedYears, [2000, 2001, 2002, 2003, 2004]);
  assert.equal(two.latestTrainingMark, "2005-01-03");
  assert.deepEqual(two.testFundingYears, [2006, 2007]);
  assert.deepEqual(three.testFundingYears, [2006, 2007, 2008]);
  assert.equal(two.scores.weakest.chosen, "novel");
  assert.ok(Math.abs(two.scores.weakest.heldEdgePercent + 0.1) < 1e-12);
  assert.deepEqual(three.scores.weakest.heldRank, [3, 3]);
  assert.deepEqual(stability[2].disjointStarts, ["2006-01-01", "2009-01-01"]);
  assert.deepEqual(stability[3].disjointStarts, ["2006-01-01", "2010-01-01"]);
  assert.ok(stability[2].summary.weakest.rolling.inLowerHalf > 0);
  const [decision] = auditPolicyRanking(annual, keys, paydays).rolling.omission.unanimous.trainingSensitivity;
  assert.equal(decision.year, 2006);
  assert.deepEqual(decision.trainedYears, [2000, 2001, 2002, 2003, 2004]);
  assert.equal(decision.weakest.rule, "novel");
});

test("a tie with earliest is not a paid switching opportunity or a bottom-half result", () => {
  const keys = ["earliest", "fixed1", "novel"], paydays = [1];
  const annual = Array.from({ length: 9 }, (_, i) => ({ year: 2010 + i, from: `${2010 + i}-01-01`,
    mark: `${2011 + i}-01-03`, months: 12, earliestUnits: [100, 100], rules: {
      earliest: [0, 0], fixed1: [-1, -1], novel: i < 6 ? [1, -2] : [0, 0]
    } }));
  const result = auditPolicyRanking(annual, keys, paydays).rolling.expanded.lockedRankStability[3];
  const [fold] = result.folds;
  assert.equal(fold.scores.mean.chosen, "earliest");
  assert.deepEqual(fold.scores.mean.heldRank, [1, 2]);
  assert.equal(result.summary.mean.rolling.switches, 0);
  assert.equal(result.summary.mean.rolling.inLowerHalf, 0);
});

test("a single favorable training year can make a false winner; a conservative ranking need not abstain", () => {
  const years = Array.from({ length: 5 }, (_, i) => ({
    year: 2010 + i, months: 12, earliestUnits: [i === 0 ? 300 : 100],
    rules: { earliest: [0], outlier: [i === 0 ? 1 : -0.1], stable: [0.03] }
  }));
  const menu = ["earliest", "outlier", "stable"];
  const unanimous = chooseAfterTrainingOmissions(years, "mean", menu, 1, "unanimous");
  assert.equal(unanimous.fullTrainingWinner, "outlier");
  assert.equal(unanimous.omittedYearWinners[2010], "stable");
  assert.equal(unanimous.unanimous, false);
  assert.equal(unanimous.rule, "earliest");
  const protectedChoice = chooseAfterTrainingOmissions(years, "mean", menu, 1, "maximin");
  assert.equal(protectedChoice.rule, "stable");
  assert.ok(Math.abs(protectedChoice.score - 0.03) < 1e-12);
  const gap = years.filter(({ year }) => year !== 2011);
  assert.throws(() => terminalEdges(gap, () => "stable", 1), /consecutive/);
  assert.throws(() => terminalEdges([...gap, gap.at(-1)], () => "stable", 1, { allowYearGaps: true }), /consecutive/);
  assert.ok(Math.abs(terminalEdges(gap, () => "outlier", 1, { allowYearGaps: true })[0] - 0.45) < 1e-12);
});

test("merge fills across adjacent funding years before charging moved principal, and restore without reducing capital", () => {
  const fill = (date, nav, earliestCents, candidateCents) => ({ date, nav, earliestCents, candidateCents });
  const a = "2020-12-01", b = "2021-01-02", c = "2021-02-02";
  const ledgerA = [fill(a, 1, 100, 0), fill(b, 2, 0, 100)];
  const ledgerB = [fill(b, 2, 100, 0), fill(c, 1, 0, 100)];
  const year = (year, earliest, edge, ledger) => {
    const base = ledger.filter((row) => row.earliestCents).map((row) => ({ ...row, candidateCents: row.earliestCents }));
    return { year, months: 12, mark: "2022-01-15", earliestUnits: [earliest, earliest],
      rules: { earliest: [0, 0], wait: [edge, edge] }, costs: { earliest: [base, base], wait: [ledger, ledger] } };
  };
  const annual = [year(2020, 100, -50, ledgerA), year(2021, 50, 100, ledgerB)];
  const selected = { choices: { 2020: "wait", 2021: "wait" }, meanTerminalPercent: 0, worstTerminalPercent: 0 };
  const baseline = { ...selected, choices: { 2020: "earliest", 2021: "earliest" } };
  const rolling = { expanded: { mean: selected }, omission: { unanimous: { mean: baseline }, maximin: { mean: selected } } };
  const report = auditOmissionCosts({ annual, paydays: [28], rolling });
  assert.equal(report.fundingMonths, 24);
  const { maximin, unanimous } = report.policies;
  assert.equal(maximin.commonPositivePremiumLimitBps, null);
  assert.deepEqual(maximin.additionalDates, [1, 1]);
  const premium = -100 * (100 / 150) * 10 / 10010;
  assert.ok(Math.abs(maximin.pricePremiumOnly[10].meanPercent - premium) < 1e-10);
  assert.equal(unanimous.pricePremiumOnly[10].meanPercent, 0);
  assert.ok(Math.abs(maximin.restoreOneYear[0].pricePremiumOnly[0].meanPercent - 100 / 3) < 1e-10);
  assert.ok(Math.abs(maximin.restoreOneYear[1].pricePremiumOnly[0].meanPercent + 100 / 3) < 1e-10);
});
