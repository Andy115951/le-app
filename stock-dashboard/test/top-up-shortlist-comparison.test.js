const test = require("node:test");
const assert = require("node:assert/strict");
const { compareExecutionShortlist, historicalChoice, evaluateShortlistTransfers, KNOWN } = require("../lib/top-up-shortlist-comparison");

function yearScore(year, change = {}, mark = `${year + 1}-02-02`) {
  const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  const days = [1, 14, 28];
  const policies = Object.fromEntries(KNOWN.map((key) => {
    const scores = change[key] ?? [0, 0, 0];
    return [key, { meanEdgePercent: average(scores), phaseEdges: Object.fromEntries(days.map((d, i) => [d, scores[i]])) }];
  }));
  return { year, from: `${year}-01-01`, mark, policies };
}

test("guarded selection cannot use one favorable funding phase or one anomalous year", () => {
  const training = Array.from({ length: 5 }, (_, i) => yearScore(2030 + i, {
    afterDrop: [2, 2, -1],
    normalizedDrop: Array(3).fill(i === 2 ? 3 : -0.2),
    shallow1: Array(3).fill(0.1)
  }));
  assert.equal(historicalChoice(training, false).policy, "afterDrop");
  assert.equal(historicalChoice(training, true).policy, "shallow1");
});

test("annual selection excludes unsettled prior December and never fills a missing training year", () => {
  const rows = Array.from({ length: 7 }, (_, i) => yearScore(2030 + i, {
    shallow1: Array(3).fill(i < 5 ? 0.1 : -0.5),
    pullback10: Array(3).fill(i === 5 ? 500 : -0.1)
  }));
  const [transfer] = evaluateShortlistTransfers(rows);
  assert.deepEqual(transfer.trainingYears, [2030, 2031, 2032, 2033, 2034]);
  assert.equal(transfer.lastTrainingMark, "2035-02-02");
  assert.equal(transfer.testYear, 2036);
  assert.equal(transfer.decisions.guarded.policy, "shallow1");
  assert.equal(transfer.decisions.guarded.testMeanEdgePercent, -0.5);
  assert.deepEqual(evaluateShortlistTransfers(rows.filter(({ year }) => year !== 2032)), []);
});

test("on level valuations every priced strategy ties while retaining all funding years and phases", () => {
  const start = Date.parse("2018-01-01");
  const market = Array.from({ length: 1095 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10), adjustedClose: 100 - i % 25
  }));
  const from = "2019-01-01";
  const rows = market.filter(({ date }) => date >= from).map((row) =>
    ({ ...row, nav: 1, headroom: Infinity, minOrderCents: 100 }));
  const report = compareExecutionShortlist({ market, rows, from });
  assert.equal(report.complete.length, 1);
  assert.deepEqual(Object.keys(report.complete[0].policies), KNOWN);
  assert.ok(KNOWN.every((key) => report.summary[key].meanTerminalEdgePercent === 0));
});
