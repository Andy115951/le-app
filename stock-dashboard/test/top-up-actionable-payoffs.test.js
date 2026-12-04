const test = require("node:test");
const assert = require("node:assert/strict");
const { firstActionableDay, postponeFromChoice, buildActionLabels,
  assertIsolatedActionableFills, actionableAnnualBounds, actionableBlockBounds,
  matchingActionCap, ACTION_SPLITS, acceptsReserveSplit } = require("../lib/top-up-actionable-payoffs");
const { fitMonthlyConsensus } = require("../lib/top-up-day28-sparse-consensus");
const { fillTrace } = require("../lib/top-up-burst-study");

const protocol = { reservePercent: 50, purchaseFeeBps: 0, waitSessions: 22 };
const lot = 80000;
const nav = Array.from({ length: 13 }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, "0")}`,
  i, minOrderCents: 100, headroom: 20000, nav: i + 1, deposit: i === 0 }));

test("the first actionable day uses no later cap or NAV; releasing at that point preserves earlier fills", () => {
  const days = [...nav.slice(0, 3), { get headroom() { throw new Error("Future headroom accessed"); } }];
  assert.equal(firstActionableDay(days, lot, protocol), 2);
  assert.equal(postponeFromChoice(2, 0), 0);
  assert.equal(postponeFromChoice(2, 1), 3);
  assert.equal(firstActionableDay(nav, 4000, protocol), 0);
});

test("reserve splits shift the first possible fill difference without changing total invested", () => {
  const earliest = fillTrace(nav, lot, protocol, [0]);
  for (const [reservePercent, expectedChoice] of ACTION_SPLITS.map((split, i) => [split, 3 - i])) {
    const split = { ...protocol, reservePercent };
    const choice = firstActionableDay(nav, lot, split);
    assert.equal(choice, expectedChoice);
    assert.deepEqual(fillTrace(nav, lot, split, [choice]), earliest);
    const delayed = fillTrace(nav, lot, split, [postponeFromChoice(choice, 1)]);
    assert.deepEqual(delayed.amounts.slice(0, choice), earliest.amounts.slice(0, choice));
    assert.equal(delayed.amounts[choice], 0);
    assert.equal(delayed.invested, earliest.invested);
    assert.ok(delayed.markedFundCents < earliest.markedFundCents);
    assert.equal(acceptsReserveSplit(split, false), reservePercent === 50);
    assert.equal(acceptsReserveSplit(split, true), true);
  }
  assert.equal(acceptsReserveSplit({ ...protocol, reservePercent: 100 }, true), false);
});

test("the frozen and updated models use different causal snapshots for identical executable targets", () => {
  const labels = buildActionLabels({ navs: [nav], indices: [0], featureAt: ({ i }) => [i], lot, protocol, markDelay: 12 });
  assert.deepEqual(labels.frozen[0].x, [0]);
  assert.deepEqual(labels.updated[0].x, [2]);
  assert.deepEqual(labels.frozen[0].y, labels.updated[0].y);
  assert.equal(labels.arrival[0].y[1], 0);
  assert.ok(labels.updated[0].y[1] < 0);
  assert.doesNotThrow(() => assertIsolatedActionableFills(nav, lot, protocol, [3]));
  const overlap = nav.map((row, i) => ({ ...row, deposit: i === 0 || i === 3 }));
  assert.throws(() => assertIsolatedActionableFills(overlap, lot, protocol, [3, 0]), /another extra lot overlaps/);
});

test("annual boundaries use prior years only, reject a missing month, and stop before the next test year", () => {
  const days = Array.from({ length: 73 }, (_, i) => new Date(Date.UTC(2013, i, 5)).toISOString().slice(0, 10));
  assert.deepEqual(actionableAnnualBounds(days, 2018, 5), {
    train: { from: "2013-01-01", through: "2017-12-05" }, test: { from: "2018-01-01", through: "2018-12-05" }
  });
  assert.throws(() => actionableAnnualBounds(days.filter((d) => d !== "2018-03-05"), 2018, 5), /complete chronological/);
  assert.throws(() => actionableAnnualBounds(days.filter((d) => d !== "2017-03-05"), 2018, 5), /complete chronological/);
});

test("net labels charge only the quarter-lot whose fill moves and nothing for a quota-equivalent wait", () => {
  const prices = nav.map((day) => ({ ...day, nav: 1 }));
  const options = { navs: [prices], indices: [0], featureAt: ({ i }) => [i], lot, protocol, markDelay: 12 };
  const gross = buildActionLabels(options), net = buildActionLabels({ ...options, netTraining: true });
  assert.equal(gross.frozen[0].y[1], 0);
  assert.equal(net.arrival[0].y[1], 0);
  assert.equal(net.frozen[0].y[0], 0);
  assert.ok(Math.abs(net.frozen[0].y[1] + 100 * 0.25 * 10 / 10010) < 1e-12);
  assert.deepEqual(net.frozen[0].y, net.updated[0].y);
});

test("quota routing uses only known modeled levels or a headroom-sufficient upper match", () => {
  assert.equal(matchingActionCap(20000, 80000, 16000), 20000);
  assert.equal(matchingActionCap(40000, 80000, 16000), 40000);
  assert.equal(matchingActionCap(100000, 80000, 16000), 100000);
  assert.equal(matchingActionCap(500000, 80000, 16000), 100000);
  assert.equal(matchingActionCap(30000, 80000, 16000), null);
  assert.equal(matchingActionCap(undefined, 80000, 16000), null);
  assert.equal(matchingActionCap(500000, 100000, 16000), null);
});

test("net unit targets weight the same percentage by acquired units without mixing fund share denominations", () => {
  const calendar = Array.from({ length: 26 }, (_, i) => ({ ...nav[i % 13],
    date: `2024-01-${String(i + 1).padStart(2, "0")}`, nav: i < 13 ? 1 : 2 }));
  const options = { navs: [calendar], indices: [0, 13], featureAt: ({ i }) => [i], lot, protocol,
    markDelay: 12, netTraining: true };
  const relative = buildActionLabels(options), units = buildActionLabels({ ...options, unitTraining: true });
  for (const [i, factor] of [4 / 3, 2 / 3].entries()) {
    assert.ok(Math.abs(units.frozen[i].y[1] - relative.frozen[i].y[1] * factor) < 1e-12);
    assert.equal(units.arrival[i].y[1], 0);
  }
  const secondPooledFund = calendar.map((row) => ({ ...row, nav: 4 * row.nav }));
  assert.deepEqual(buildActionLabels({ ...options, navs: [calendar, secondPooledFund], unitTraining: true }), units);
  assert.throws(() => buildActionLabels({ ...options, netTraining: false, unitTraining: true }), /net execution cost basis/);
});

test("multi-year test blocks require a complete calendar and never inherit the next block's mark", () => {
  const days = Array.from({ length: 121 }, (_, i) => new Date(Date.UTC(1987, i, 27)).toISOString().slice(0, 10));
  assert.deepEqual(actionableBlockBounds(days, 1992, 5, 5), {
    train: { from: "1987-01-01", through: "1991-12-27" }, test: { from: "1992-01-01", through: "1996-12-27" }
  });
  assert.throws(() => actionableBlockBounds(days.filter((date) => date !== "1994-07-27"), 1992, 5, 5), /complete chronological/);
});

test("action labels expose the actual settlement mark so year omission can purge across-year outcomes", () => {
  const windows = [2019, 2020, 2021, 2022].flatMap((year) => [0, 11].map((month) =>
    nav.map((row, i) => ({ ...row, date: new Date(Date.UTC(year, month, 24 + i)).toISOString().slice(0, 10) }))));
  const { updated } = buildActionLabels({ navs: [windows.flat()], indices: windows.map((_, i) => i * nav.length),
    featureAt: ({ i }) => [i], lot, protocol, markDelay: 12, netTraining: true });
  assert.equal(updated[1].date, "2019-12-24");
  assert.equal(updated[1].mark, "2020-01-05");
  const fit = fitMonthlyConsensus(updated, [0, 1, 3, 5]);
  assert.equal(fit.settledLots, 4);
  assert.equal(fit.removedCrossYearLots, 4);
  assert.ok(fit.folds.every(({ trainingLots }) => trainingLots === 3));
});
