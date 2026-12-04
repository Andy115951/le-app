const assert = require("node:assert/strict");
const { test } = require("node:test");
const { chooseLotRisk, scoreLotRisk, auditLotRisk } = require("../lib/top-up-review-stage-lot-risk");
const { stageFillSignalPaths } = require("../lib/top-up-review-stage-fill-signal");

const lane = (edge, early, full = 0, weight = 1) => ({ edge, early, full, weight });

test("risk policy respects the terminal floor and rejects improvements limited to a single round", () => {
  const rows = [
    [{ oneRound: lane(0, 2), consistent: lane(-0.04, 0.3), harm: lane(0, 3, -0.1), unsettled: null }],
    [{ oneRound: lane(0, 0), consistent: lane(-0.04, 0.3), harm: lane(0, 3, -0.1), unsettled: lane(0, 0) }]
  ];
  const keys = ["oneRound", "consistent", "harm", "unsettled"];
  assert.equal(chooseLotRisk([rows], keys, 0, false).id, "oneRound");
  assert.equal(chooseLotRisk([rows], keys, 0, true).id, "earliest");
  assert.equal(chooseLotRisk([rows], keys, 0.05, true).id, "consistent");
  assert.equal(scoreLotRisk(rows, "consistent", true).earlyLossImprovementPoints, 0.15);
  assert.equal(scoreLotRisk(rows, "consistent", true).terminalPercent, -0.04);
});

test("risk uses identical dated orders and scores the worst common cutoff before freezing a rule", () => {
  const rows = [2, 2, 1, 2, 2].map((nav, i) =>
    ({ date: `2029-01-0${i + 1}`, nav, headroom: 100, minOrderCents: 1 }));
  const reviews = [{ index: 1, level: 15 }];
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const fills = stageFillSignalPaths(rows, reviews, 4, 100, protocol, 10, [
    { id: "earliest", percent: 0, keepTrace: true },
    { id: "wait", percent: 50, signal: "blind", scope: "all", keepTrace: true }
  ]);
  const input = { rows, cases: [{ status: "matched", entries: [rows[1].date], stages: [15], mark: rows[4].date,
    fillSignalPaths: fills }] };
  const result = auditLotRisk(input, { fund: input }, ["wait"], 100, protocol, 10);
  assert.equal(result.limits[0].normal.pick.id, "earliest");
  assert.equal(result.limits[0].normal.frozen.fund.terminalPercent, 0);
  assert.throws(() => auditLotRisk(input, {}, ["wait"], 90, protocol, 10), /original earliest fills/);
});

test("risk also measures the original unguarded selection under reversion without refitting", () => {
  const rows = [2, 2, 1.5, 1, 0.8, 2].map((nav, i) =>
    ({ date: `2029-02-0${i + 1}`, nav, headroom: 100, minOrderCents: 1 }));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const fillSignalPaths = stageFillSignalPaths(rows, [{ index: 1, level: 15 }], 5, 100, protocol, 10, [
    { id: "earliest", percent: 0, keepTrace: true },
    { id: "wait", percent: 50, signal: "blind", scope: "all", keepTrace: true }
  ]);
  const input = { rows, cases: [{ status: "matched", entries: [rows[1].date], stages: [15], mark: rows[5].date, fillSignalPaths }] };
  const { normal, oneRoundRestored } = auditLotRisk(input, { fund: input }, ["wait"], 100, protocol, 10).limits[0];
  assert.equal(normal.pick.id, "wait");
  assert.ok(normal.frozen.fund.earlyLossImprovementPoints > 0);
  assert.deepEqual(normal.frozenWithReversion.fund, {
    status: "matched", terminalPercent: 0, earlyLossImprovementPoints: 0, fullLossImprovementPoints: 0
  });
  assert.equal(oneRoundRestored.pick.id, "earliest");
});
