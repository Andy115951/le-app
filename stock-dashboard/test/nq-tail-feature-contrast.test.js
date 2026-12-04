const test = require("node:test");
const assert = require("node:assert/strict");
const { compareLanes } = require("../lib/nq-tail-feature-contrast");

const dates = ["2030-01-02", "2030-02-02", "2030-03-02"];
const eligible = dates.map((date) => [date, 400]);
const move = (i, lag, edge) => ({ date: dates[i], lag, edge, amount: 400 });
const model = (choices, coverage = eligible) => ({
  models: { fixedNav: { eligible: coverage, edgePercent: choices.reduce((n, row) => n + row.edge, 0), choices } }
});

test("Subtract matched date-level actions, deduplicate days, and undo a date in every scenario", () => {
  const a = model([move(0, 1, -0.2), move(1, 1, 0.1)]);
  const b = model([move(1, 5, 0.3), move(2, 1, -0.1)]);
  const out = compareLanes(new Map([["one", a], ["two", a], ["three", a]]),
    new Map([["one", b], ["two", b], ["three", a]]), "fixedNav");
  assert.equal(out.comparableLanes, 3);
  assert.equal(out.changedLanes, 2);
  assert.equal(out.distinctChangedDates, 3);
  assert.deepEqual(out.actions, { addedWait: 2, removedWait: 2, changedLag: 2 });
  assert.ok(Math.abs(out.allLaneMeanDeltaPoints - 0.2) < 1e-8);
  assert.equal(out.lanesBeatingReferenceAndEarliest, 2);
  assert.equal(out.minWinsAfterOneDateBackToReference, 0);
});

test("Do not pair equal coverage counts with different dates or different eligible amounts", () => {
  for (const coverage of [[["2030-01-03", 400], ...eligible.slice(1)], [[dates[0], 200], ...eligible.slice(1)]]) {
    assert.throws(() => compareLanes(new Map([["one", model([])]]),
      new Map([["one", model([], coverage)]]), "fixedNav"), /actual dates and eligible tail cents/);
  }
});

test("A missing settled replay is not recorded as zero difference", () => {
  const out = compareLanes(new Map([["one", model([])]]), new Map([["one", { models: {} }]]), "fixedNav");
  assert.equal(out.unscoredLanes, 1);
  assert.equal(out.allLaneMeanDeltaPoints, null);
});
