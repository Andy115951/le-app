const test = require("node:test");
const assert = require("node:assert/strict");
const { buildNearHighPanel, compareNearHighPanels, selectLag } = require("../lib/top-up-day28-near-high");

test("the gate only defers near-high lots, and removing a wait keeps its funded principal", () => {
  const market = Array.from({ length: 500 }, (_, i) => {
    const date = new Date(Date.UTC(2019, 0, i + 1)).toISOString().slice(0, 10);
    return { date, adjustedClose: date === "2020-02-27" ? 98 : 100 };
  });
  const nav = market.filter(({ date }) => date >= "2020-01-01" && date <= "2020-03-27")
    .map(({ date }) => ({ date, nav: date === "2020-01-29" ? 0.5 : 1 }));
  const panel = buildNearHighPanel({ market, navs: [nav], from: "2020-01-01", through: "2020-03-27",
    payday: 28, thresholdBps: 100 });
  assert.deepEqual(panel.fundingMonths, ["2020-01", "2020-02"]);
  assert.equal(panel.nearHighLots, 1);
  assert.equal(panel.alwaysFixed[1].delayedLots, 2);
  assert.equal(panel.nearHighFixed[1].delayedLots, 1);
  const score = panel.nearHighFixed[1].valuations[0];
  assert.equal(score.grossPercent, 25);
  assert.ok(score.netAt10BpsPercent < 25);
  assert.equal(score.grossAfterBestWaitCancelledPercent, 0);
  assert.ok(Math.abs(score.netAfterBestWaitCancelledPercent) < 1e-9);
});

test("maximin lag selection does not look at the evaluation and keeps earliest for an unsafe tie", () => {
  const menu = (edges) => Object.fromEntries([0, 1, 2, 3, 5, 10, 22].map((lag) => [lag, {
    delayedLots: lag ? 1 : 0, valuations: (edges[lag] ?? [0, 0]).map((grossPercent) => ({ grossPercent }))
  }]));
  const nearHighFixed = menu({ 1: [1, -1], 3: [0.3, 0.2], 5: [0.2, 0.6] });
  const alwaysFixed = menu({ 1: [-1, 1] });
  assert.equal(selectLag(nearHighFixed).lag, 3);
  assert.equal(selectLag(alwaysFixed).lag, 0);
  const train = { from: "2020-01-01", mark: "2020-12-01", fundingMonths: ["2020-03"], nearHighFixed, alwaysFixed };
  const evaluation = { from: "2021-01-01", mark: "2021-12-01", fundingMonths: ["2021-03"],
    nearHighFixed: menu({ 1: [4, 4], 3: [-1, -2] }), alwaysFixed, pullback: alwaysFixed[0] };
  const report = compareNearHighPanels(train, evaluation, ["a", "b"]);
  assert.equal(report.training.gated.lag, 3);
  assert.equal(report.evaluation.gated.funds.b.grossPercent, -2);
  assert.throws(() => compareNearHighPanels(train, { ...evaluation, from: train.mark }, ["a", "b"]), /settle/);
});
