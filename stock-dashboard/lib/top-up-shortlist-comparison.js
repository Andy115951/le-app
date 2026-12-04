const { attachNormalizedDrop } = require("./top-up-normalized-signal");
const { annualFundingBlocks } = require("./top-up-threshold-family");
const { prepareBlock } = require("./top-up-threshold-search");

const DAYS = [1, 14, 28], EPS = 1e-8;
const KNOWN = ["earliest", "fixedOne", "fixedTwo", "afterDrop", "normalizedDrop", "shallow1", "pullback75", "pullback10"];
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;

function historicalChoice(training, guarded, candidates = KNOWN.slice(1)) {
  let winner = { policy: "earliest", trainingScorePercent: 0 };
  for (const key of candidates) {
    const averages = training.map(({ policies }) => policies[key].meanEdgePercent);
    const average = mean(averages);
    const checks = guarded ? [
      ...DAYS.map((day) => mean(training.map(({ policies }) => policies[key].phaseEdges[day]))),
      ...averages.map((_, i) => mean(averages.filter((__, j) => j !== i)))
    ] : [];
    const score = Math.min(average, ...checks);
    if (score > winner.trainingScorePercent + EPS) winner = { policy: key, trainingScorePercent: score };
  }
  return winner;
}

function evaluateShortlistTransfers(annual, candidates) {
  return annual.flatMap((test) => {
    const train = annual.filter((row) => row.year >= test.year - 6 && row.year < test.year && row.mark < test.from).slice(-5);
    // A December lot can settle after the next January arrival; that year is not known yet.
    if (train.length !== 5 || train.some((row, i) => row.year !== train.at(-1).year - 4 + i)) return [];
    const decisions = Object.fromEntries([["average", false], ["guarded", true]].map(([name, robust]) => {
      const choice = historicalChoice(train, robust, candidates);
      return [name, { ...choice, testMeanEdgePercent: test.policies[choice.policy].meanEdgePercent,
        testWorstPaydayPercent: Math.min(...DAYS.map((day) => test.policies[choice.policy].phaseEdges[day])) }];
    }));
    return [{ testYear: test.year, trainingYears: train.map(({ year }) => year), lastTrainingMark: train.at(-1).mark, decisions }];
  });
}

function transferSummary(transfers) {
  return Object.fromEntries(["average", "guarded"].map((key) => {
    const rows = transfers.map(({ decisions }) => decisions[key]);
    return [key, { testedYears: rows.length, yearsChanged: rows.filter(({ policy }) => policy !== "earliest").length,
      positiveYears: rows.filter(({ testMeanEdgePercent }) => testMeanEdgePercent > EPS).length,
      negativeYears: rows.filter(({ testMeanEdgePercent }) => testMeanEdgePercent < -EPS).length,
      meanEdgePercent: mean(rows.map(({ testMeanEdgePercent }) => testMeanEdgePercent)),
      meanWorstPaydayPercent: mean(rows.map(({ testWorstPaydayPercent }) => testWorstPaydayPercent)),
      yearsAllPaydaysAhead: rows.filter(({ testWorstPaydayPercent }) => testWorstPaydayPercent > EPS).length }];
  }));
}

function scoreBlock(block, labels) {
  return { months: block.months, mark: block.mark, policies: block.months ? {
    earliest: block.price(0),
    fixedOne: block.scoreArrivalPolicy(() => 1),
    fixedTwo: block.scoreArrivalPolicy(() => 2),
    afterDrop: block.scoreArrivalPolicy((i) => Number(labels[i].bucket === "drop")),
    normalizedDrop: block.scoreArrivalPolicy((i) => Number(labels[i].normalizedDrop)),
    shallow1: block.price(100),
    pullback75: block.price(750),
    pullback10: block.price(1000)
  } : null };
}

function compareExecutionShortlist({ market, rows, from }) {
  const labels = attachNormalizedDrop(rows, market);
  const { groups, depths } = annualFundingBlocks({ market, rows, from });
  const replayed = groups.map(({ year, block }) => ({ year, from: block.from, ...scoreBlock(block, labels) }));
  const complete = replayed.filter(({ months, policies }) => months === 12 && Object.values(policies).every(Boolean));
  const summary = Object.fromEntries(KNOWN.map((key) => {
    const values = complete.map(({ policies }) => policies[key]);
    return [key, { meanTerminalEdgePercent: mean(values.map((r) => r.meanEdgePercent)),
      yearsPositive: values.filter((r) => r.meanEdgePercent > EPS).length,
      yearsAllPaydaysAhead: values.filter((r) => DAYS.every((day) => r.phaseEdges[day] > EPS)).length }];
  }));
  const latestStart = "2025-01-01", through = rows.at(-1).date;
  const recent = through >= latestStart && from <= latestStart
    ? scoreBlock(prepareBlock(rows, depths, latestStart, through, 4000), labels) : null;
  const transfers = evaluateShortlistTransfers(complete);
  const withoutShallow = evaluateShortlistTransfers(complete, KNOWN.slice(1).filter((key) => key !== "shallow1"));
  return { scope: "historical_comparison_of_fixed_shortlist_not_prospective", complete, summary, recent,
    excluded: replayed.filter((row) => !complete.includes(row)).map(({ year, months }) => ({ year, months })),
    transfers, transferSummary: transferSummary(transfers), withoutShallow: transferSummary(withoutShallow),
    hindsightAnnualWinnerAveragePercent: mean(complete.map(({ policies }) =>
      Math.max(...Object.values(policies).map((row) => row.meanEdgePercent)))) };
}

module.exports = { compareExecutionShortlist, historicalChoice, evaluateShortlistTransfers, KNOWN };
