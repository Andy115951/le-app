const assert = require("node:assert/strict");
const test = require("node:test");
const { attributeShortDrawdowns, lockedDepthAtArrival } = require("../lib/top-up-short-drawdown-attribution");

test("drawdown labels use prior closes and keep the episode open through partial recovery", () => {
  const market = [...Array(252).fill(100), 83, 80, 91, 101].map((adjustedClose, i) =>
    ({ date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose }));
  const get = lockedDepthAtArrival(market);
  const label = (i) => get({ date: market[i + 1]?.date ?? "2030-12-31", priorCloseDate: market[i].date });
  const episode = market[252].date;
  assert.deepEqual(label(252), { band: "15to20", episode });
  assert.deepEqual(label(253), { band: "atLeast20", episode });
  assert.deepEqual(label(254), { band: "under10", episode });
  assert.deepEqual(label(255), { band: "under10", episode: null });
  assert.throws(() => label(251), /warmed-up/);
  assert.throws(() => get({ date: episode, priorCloseDate: episode }), /before the deposit/);
  assert.deepEqual(lockedDepthAtArrival(market.slice(0, 253))({ date: market[253].date, priorCloseDate: episode }), label(252));
});

function syntheticMatrix() {
  const lots = [1, 15, -5, -2, 5].map((diff) => ({ values: [100, 100 + diff] }));
  return { lots, score: (lags) => ({ waits: lags.filter(Boolean).length,
    edgeVsEarliestPercent: lots.reduce((total, lot, i) => total + (lot.values[lags[i]] - lot.values[0]), 0) / 5 }) };
}

test("bands reconcile on the same total capital and episode neutralization never removes principal", () => {
  const matrix = syntheticMatrix();
  const labels = [["under10", null], ["10to15", "episode1"], ["10to15", "episode2"], ["15to20", "episode2"],
    ["atLeast20", "episode1"]].map(([band, episode]) => ({ band, episode }));
  const report = attributeShortDrawdowns(matrix, labels, { wait: [1, 1, 1, 1, 1] });
  const deep = report.atLeast10;
  assert.deepEqual(deep.episodes, ["episode1", "episode2"]);
  assert.equal(deep.lots, 4);
  assert.deepEqual({ ...deep.policies.wait, worstNeutralizeOneEpisodePercent: undefined }, { waits: 4,
    sleeveEdgePercent: 2.6, conditionalEdgePercent: 3.25, meanEpisodeEdgePercent: 3.25,
    worstNeutralizeOneEpisodePercent: undefined });
  assert.ok(Math.abs(deep.policies.wait.worstNeutralizeOneEpisodePercent + 1.75) < 1e-10);
  assert.equal(report.atLeast20.policies.wait.worstNeutralizeOneEpisodePercent, null);
  assert.throws(() => attributeShortDrawdowns(matrix, labels.slice(1), { wait: [1, 1, 1, 1, 1] }), /Each lot/);
});

test("an empty deep band reports no conditional edge rather than an observed tie", () => {
  const matrix = syntheticMatrix();
  const result = attributeShortDrawdowns(matrix, matrix.lots.map(() => ({ band: "under10", episode: null })),
    { wait: [1, 1, 1, 1, 1] });
  assert.equal(result.atLeast10.lots, 0);
  assert.equal(result.atLeast10.policies.wait.sleeveEdgePercent, 0);
  assert.equal(result.atLeast10.policies.wait.conditionalEdgePercent, null);
  assert.equal(result.atLeast10.policies.wait.worstNeutralizeOneEpisodePercent, null);
});
