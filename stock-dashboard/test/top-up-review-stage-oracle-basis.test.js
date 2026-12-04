const assert = require("node:assert/strict");
const { test } = require("node:test");
const { prepareOracleBasis, revalueOracleLane, summarizeOracleBasis } = require("../lib/top-up-review-stage-oracle-basis");

test("dollar and RMB bases reprice original cents without changing order dates or using future FX marks", () => {
  const dates = ["2029-01-02", "2029-01-03", "2029-01-08"];
  const gross = dates.map((date, i) => ({ date, adjustedClose: [2, 1, 1][i] }));
  const fx = dates.slice(0, 2).map((date, i) => ({ date, cnyPerUsd: [7, 14][i] }));
  const basis = prepareOracleBasis(gross, fx);
  assert.equal(basis.has(dates[2]), false);
  assert.equal(prepareOracleBasis(gross, fx.slice(1)).has(dates[0]), false);
  assert.throws(() => prepareOracleBasis(gross, [...fx].reverse()), /strictly ordered/);
  const span = dates.slice(0, 2).map((date, i) => ({ date, nav: [1, 2][i], minOrderCents: 1, headroom: 100 }));
  const baseline = [100, 0], split = { amounts: [50, 50], invested: 100 };
  const result = revalueOracleLane(span, baseline, split, 0, basis, 0);
  assert.equal(result.price.split, -25);
  assert.equal(result.grossUsd.split, 50);
  assert.equal(result.grossCny.split, 0);
  assert.equal(result.grossUsd.oracle, 100);
  assert.deepEqual(split.amounts, [50, 50]);
  assert.equal(revalueOracleLane(span, baseline, split, 0, new Map(), 0), null);
  const complete = { episode: "priced", entries: [dates[0]], scored: [{ basis: result }, { basis: result }] };
  const missing = { ...complete, episode: "missing", scored: [{ basis: result }, { basis: null }] };
  const report = summarizeOracleBasis([complete, missing]);
  assert.deepEqual(report.matchedEpisodes, ["priced"]);
  assert.deepEqual(report.missingMarkEpisodes, ["missing"]);
  assert.equal(report.valuations.grossUsd.split[0].percent, 50);
  assert.equal(report.valuations.grossUsd.split[0].oneRoundRestoredPercent, 0);
});
