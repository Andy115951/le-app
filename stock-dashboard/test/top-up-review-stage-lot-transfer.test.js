const assert = require("node:assert/strict");
const { test } = require("node:test");
const { LOCKED, FRACTIONS, fillFractions, withFractionHeadroom, fractionExecution, freezeTransferFractions, compareLockedLotTransfer } =
  require("../lib/top-up-review-stage-lot-transfer");
const { FX_MENU } = require("../lib/top-up-review-stage-fx");
const { simulateFillSignal } = require("../lib/top-up-review-stage-fill-signal");

const ZERO = "fixed:0:0:0:0";
const round = (episode, edge, weight = 1, amount = 29) => ({
  status: "matched", episode, reviewIdentity: `15:${episode}`, mark: `${episode}-mark`, entries: [episode],
  stages: [15], fundedPrincipalCents: 100, laneBaselineUnits: [weight, weight], lanes: [{ [ZERO]: 0 }, { [ZERO]: 0 }],
  fillSignalPaths: [{ earliest: { amounts: [100, 0], unsettledCents: 0, edgePercent: 0 },
    delay: { amounts: [amount, 100 - amount], unsettledCents: 0, edgePercent: edge } }]
});

test("common-orders transfer compares fund-specific accumulated units and doesn't pool across instruments", () => {
  const index = [round("A", 4), round("B", 0)];
  const cathay = [round("A", 2, 3), round("B", -2)];
  const another = [round("A", 1, 2), round("B", 0)];
  const result = compareLockedLotTransfer({ index, cathay, another }, { index, cathay }, ["delay"]);
  assert.equal(result.rules.delay.common.allFundsPositive, true);
  assert.equal(result.rules.delay.common.allFundsPositiveRestored, false);
  assert.equal(result.rules.delay.common.valuations.cathay.normal.weakestPercent, 1);
  assert.equal(result.rules.delay.common.valuations.cathay.oneRoundRestored.weakestPercent, -0.5);
  assert.equal(result.matchedRounds.common.another.rounds, 2);
});

test("common-orders transfer rejects a moved fill, even if its amount and principal both agree", () => {
  const row = round("A", 4);
  assert.throws(() => compareLockedLotTransfer({ index: [row], fund: [round("A", 4, 1, 28)] }, {}, ["delay"]),
    /dated purchase/);
  assert.throws(() => compareLockedLotTransfer({ index: [row], fund: [{ ...row, mark: "moved" }] }, {}, ["delay"]),
    /dated purchase/);
});

test("changing the delayed fraction keeps signal definitions and can change minimum-order settlement", () => {
  const original = LOCKED.map((id) => FX_MENU.find((rule) => rule.id === id));
  const all = fillFractions(original);
  assert.equal(new Set(all.map(({ id }) => id)).size, FRACTIONS.length * 2);
  assert.deepEqual(all.filter(({ percent }) => percent === 50), original);
  assert.equal(all.find(({ id }) => id === "all:rise2:5:usdUp:21").parent, "all:rise2:5");
  const dates = ["2029-01-01", "2029-01-02"].map((date) =>
    ({ date, nav: 1, priorCloseDate: "2028-12-30", previousReturnPercent: 3, headroom: 1000, minOrderCents: 900 }));
  const score = (percent) => simulateFillSignal(dates, [1000, 0], new Set([0]),
    all.find(({ id }) => id === `all:rise2:${percent}`), 10);
  assert.deepEqual(score(50).amounts, [1000, 0]);
  assert.equal(score(5).unsettledCents, 50);
  assert.equal(score(5).edgePercent, null);
});

test("fraction selection does not change the training pick when fund results disagree", () => {
  const rows = { one: [round("A", 3)] };
  const pass = { allFundsPositive: true, allFundsPositiveRestored: false };
  const fail = { allFundsPositive: false };
  const result = freezeTransferFractions(rows, { one: { rules: { delay: { common: pass, native: fail } } } }, ["delay"]);
  assert.equal(result.unguarded.perLot.one.pick.rule15, "delay");
  assert.equal(result.unguarded.perLot.one.test, "no_joint_gain");
  assert.equal(result.guarded.perLot.one.test, "earliest");
});

test("headroom gates reject a subminimum remainder and can clip a larger delay without losing its timing signal", () => {
  const [plain] = FX_MENU.filter(({ id }) => id === "all:rise2:50");
  const parent = { ...plain, id: "small", percent: 5 };
  const rules = [parent, plain, ...withFractionHeadroom([parent, plain])];
  const rows = ["2029-01-01", "2029-01-02"].map((date, i) =>
    ({ date, nav: 1, priorCloseDate: "2028-12-30", previousReturnPercent: 3,
      headroom: i ? 200 : 1000, minOrderCents: 100, nextCapacityFloor: { room: 200, minOrderCents: 100 } }));
  const score = Object.fromEntries(rules.map((rule) => [rule.id,
    simulateFillSignal(rows, [1000, 0], new Set([0]), rule, 10)]));
  assert.equal(score.small.unsettledCents, 50);
  assert.deepEqual(score["small:strict"].amounts, [1000, 0]);
  assert.deepEqual(score["all:rise2:50:strict"].amounts, [1000, 0]);
  assert.deepEqual(score["all:rise2:50:clip"].amounts, [800, 200]);
  assert.equal(score["all:rise2:50:clip"].unsettledCents, 0);
  const diagnostics = fractionExecution({ fund: [{ fillSignalPaths: [score] }] }, rules.map(({ id }) => id));
  assert.equal(diagnostics.small.fund.pathsUnsettled, 1);
  assert.equal(diagnostics["all:rise2:50:clip"].fund.pathsWithDelays, 1);
  assert.equal(diagnostics["small:strict"].fund.pathsWithLowerCapacityAllowance, 1);
});
