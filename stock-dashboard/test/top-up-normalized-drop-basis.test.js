const assert = require("node:assert/strict");
const test = require("node:test");
const { prepareNormalizedDropBases } = require("../lib/top-up-normalized-drop-basis");
const { sharedOutcome } = require("../lib/top-up-normalized-drop");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

function basisFixture() {
  const dates = ["2029-12-31", "2030-01-02", "2030-01-03", "2030-02-01", "2030-02-04"];
  const market = dates.map((date, i) => ({ date, adjustedClose: 100 + i }));
  const gross = market.filter(({ date }) => date !== "2030-01-03").map((row) => ({
    ...row, adjustedClose: 3 * row.adjustedClose
  }));
  const rows = dates.map((date, i) => ({ date, unitNav: i === 3 ? 6 : 10, cumulativeNav: i >= 3 ? (i === 3 ? 10 : 14) : 10 }));
  return { from: "2030-01-01", through: dates.at(-1), market, gross,
    rawNav: { from: dates[0], through: dates.at(-1), rows, distributions: [{ date: dates[3], cashPerUnit: 4 }] } };
}

test("paired pricing uses the common calendar, with reinvested NAV and only reviewed exclusions", () => {
  const input = basisFixture();
  assert.throws(() => prepareNormalizedDropBases(input), /2030-01-03/);
  const replay = prepareNormalizedDropBases({ ...input, exclude: ["2030-01-03"] });
  assert.equal(replay.pairedDates, 4);
  assert.equal(replay.audit.appliedDistributions, 1);
  const { priceSameDates, totalReturnSameDates, fundSameDates } = replay.valuations;
  assert.deepEqual(priceSameDates.map(({ date }) => date), ["2029-12-31", "2030-01-02", "2030-02-01", "2030-02-04"]);
  assert.deepEqual(totalReturnSameDates.map(({ nav }) => nav), [300, 303, 309, 312]);
  assert.equal(fundSameDates[2].nav, 1);
  assert.ok(!replay.cleanMarket.some(({ date }) => date === "2030-01-03"));
  assert.throws(() => prepareNormalizedDropBases({ ...input, exclude: ["2030-01-02", "2030-01-03"] }), /review|Review/);
});

test("pairing refuses a missing terminal mark or a whole missing modeled month", () => {
  const input = basisFixture();
  assert.throws(() => prepareNormalizedDropBases({ ...input, through: "2030-02-05" }), /bracket/);
  const moved = (date) => date.replace("2030-02", "2030-03");
  const market = input.market.map((row) => ({ ...row, date: moved(row.date) }));
  const gross = input.gross.map((row) => ({ ...row, date: moved(row.date) }));
  const rawNav = { ...input.rawNav, through: "2030-03-04",
    rows: input.rawNav.rows.map((row) => ({ ...row, date: moved(row.date) })),
    distributions: input.rawNav.distributions.map((row) => ({ ...row, date: moved(row.date) })) };
  assert.throws(() => prepareNormalizedDropBases({ ...input, market, gross, rawNav, through: "2030-03-04",
    exclude: ["2030-01-03"] }), /has no common pricing date/);
});

test("a block omission changes a single wait while keeping both deposits and the terminal date", () => {
  const dates = ["2030-01-02", "2030-01-03", "2030-02-04", "2030-02-05"];
  const rows = dates.map((date, index) => ({ date, index, nav: index === 1 ? 8 : 10,
    netCapacityCents: 10000, minOrderCents: 100 }));
  const result = sharedOutcome(rows, [
    { index: 0, end: 1, date: dates[0], normalizedDrop: true, previousReturnPercent: -3 },
    { index: 2, end: 3, date: dates[2], normalizedDrop: false, previousReturnPercent: -1 }
  ], protocol, null, true);
  assert.equal(result.principalCents, 2 * protocol.budgetCents);
  assert.equal(result.mark, dates.at(-1));
  assert.equal(result.policies.normalizedDrop.edgeVsEarliestPercent, 6.25);
  assert.deepEqual(result.normalizedTriggerOmissions, [{ date: dates[0], edgeVsEarliestPercent: 0, edgeVsFrequencyMatchedPercent: 0 }]);
});
