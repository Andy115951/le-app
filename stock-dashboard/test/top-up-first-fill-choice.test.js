const assert = require("node:assert/strict");
const test = require("node:test");
const { replayFirstFillChoice, matchFirstFillChoices, summarizeFirstFillChoices } = require("../lib/top-up-first-fill-choice");

const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
const days = (patches = []) => Array.from({ length: 23 }, (_, i) => ({
  date: `2030-01-${String(i + 1).padStart(2, "0")}`, nav: 100, headroom: 400,
  minOrderCents: 100, bucket: "neither", ...patches[i]
}));

test("an arrival wait can be masked while waiting at the first changed fill retimes actual principal", () => {
  const rows = days([{ headroom: 100, bucket: "drop" }, { headroom: 100 }, { bucket: "drop" }, { nav: 80 }]);
  const result = replayFirstFillChoice(rows, protocol);
  assert.equal(result.choice, 2);
  assert.equal(result.signalChanged, false);
  assert.deepEqual(result.policies.dropAtArrival, { lag: 1, shiftedCents: 0, edgePoints: 0 });
  assert.deepEqual(result.policies.dropAtChoice, { lag: 3, shiftedCents: 200, edgePoints: 12.5 });
  const revised = rows.map((row, i) => i > 2 ? { ...row, nav: 120 + i, headroom: 300, bucket: "rise" } : row);
  assert.equal(replayFirstFillChoice(revised, protocol).policies.dropAtChoice.lag, 3);
});

test("the first choice pays the immediate portion, respects the minimum and does not use future signals", () => {
  const partial = days([{ headroom: 100 }, { bucket: "drop" }, { nav: 80 }]);
  const result = replayFirstFillChoice(partial, protocol);
  assert.equal(result.choice, 1);
  assert.equal(result.signalChanged, true);
  assert.deepEqual(result.policies.dropAtChoice, { lag: 2, shiftedCents: 200, edgePoints: 12.5 });
  const minimum = days([{ minOrderCents: 250, headroom: 300, bucket: "rise" }, { bucket: "drop" }]);
  const early = replayFirstFillChoice(minimum, protocol);
  assert.equal(early.choice, 0);
  assert.equal(early.policies.fixedAtChoice.shiftedCents, 300);
  assert.equal(early.policies.dropAtChoice.lag, 0);
});

test("no choice by the fifth-day deadline cannot become a wait", () => {
  const rows = days(Array.from({ length: 6 }, (_, i) => ({ headroom: i < 5 ? 0 : 400, bucket: "drop", nav: 100 + i })));
  const result = replayFirstFillChoice(rows, protocol);
  assert.equal(result.choice, null);
  assert.equal(result.policies.fixedAtChoice.lag, 0);
  assert.equal(result.policies.dropAtArrival.shiftedCents, 0);
  assert.equal(replayFirstFillChoice(rows.map((row) => ({ ...row, headroom: 0 })), protocol), null);
});

test("dated and unlimited capacity use the same matched arrival dates", () => {
  const dated = days([{ headroom: 100 }, { bucket: "drop" }]);
  const unlimitedExtra = dated.map((row) => ({ ...row, headroom: Infinity }));
  const sample = matchFirstFillChoices({ dated, unlimitedExtra, protocol });
  const { all, byYear, excludedForUnequalDeployment } = summarizeFirstFillChoices(sample, 1);
  assert.equal(excludedForUnequalDeployment, 0);
  assert.deepEqual(all, byYear[2030]);
  assert.equal(all.dated.choiceAfterArrival, 1);
  assert.equal(all.dated.policies.dropAtChoice.changedFills, 1);
  assert.equal(all.unlimitedExtra.choiceAtArrival, 1);
  assert.deepEqual(all.unlimitedExtra.policies.dropAtChoice, all.unlimitedExtra.policies.dropAtArrival);
  const differentMarket = unlimitedExtra.map((row, i) => i ? row : { ...row, nav: 101 });
  assert.throws(() => matchFirstFillChoices({ dated, unlimitedExtra: differentMarket, protocol }), /share a chronological calendar/);
});
