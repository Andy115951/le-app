const assert = require("node:assert/strict");
const test = require("node:test");
const { buildDualBarrierStudy, dualReleasePlan } = require("../lib/top-up-dual-barrier");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const observations = (...closes) => closes.map((priorClose, i) => ({ priorClose, nav: i + 10 }));

test("the first observed side wins, and a hit on the deadline is not an early release", () => {
  assert.deepEqual(dualReleasePlan(observations(100, 103, 96, 99), 3), { index: 1, reason: "rise" });
  assert.deepEqual(dualReleasePlan(observations(100, 101, 97, 104, 101), 3), { index: 2, reason: "dip" });
  assert.deepEqual(dualReleasePlan(observations(100, 101, 103), 3), { index: 2, reason: "deadline" });
});

test("future closes and all fund NAVs cannot change an already observed decision", () => {
  const before = observations(100, 103, 100, 150);
  const changed = observations(100, 103, 40, 20).map((day) => ({ ...day, nav: day.nav * 15 }));
  assert.deepEqual(dualReleasePlan(before, 3), dualReleasePlan(changed, 3));
  assert.throws(() => dualReleasePlan(observations(100, undefined, 103), 3), /Missing confirmed close/);
});

test("cumulative replay prices identical cash flows with disjoint alternatives and explicit unavailable horizons", () => {
  const market = Array.from({ length: 720 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 * 1.003 ** i
  }));
  const input = { protocol, market, from: "2030-03-01", through: market.at(-1).date };
  const result = buildDualBarrierStudy(input);
  assert.equal(result.valuationBasis, "ndx_price_index_proxy");
  assert.equal(result.rolling.equalDeploymentWindows, result.rolling.windows);
  assert.equal(result.rolling.reasons.rise.windows, result.rolling.windows);
  assert.ok(result.rolling.meanDualVsDipPercent > 0);
  assert.ok(result.rolling.policies.dual3.meanEdgePercent < 0);
  const [year, three] = result.cumulative;
  assert.ok(year.rolling.windows > 0);
  assert.equal(year.rolling.equalDeploymentWindows, year.rolling.windows);
  assert.ok(year.rolling.meanEdgeVsEarliestPercent.dual3 > year.rolling.meanEdgeVsEarliestPercent.dip3);
  assert.ok(year.rolling.meanEdgeVsEarliestPercent.dual3 < 0);
  assert.equal(three.rolling.windows, 0);
  assert.equal(three.rolling.meanEdgeVsEarliestPercent.dual3, null);
  const nav = market.map(({ date }) => ({ date, nav: 1 }));
  const flat = buildDualBarrierStudy({ ...input, nav });
  assert.equal(flat.valuationBasis, "southern_i_rmb_nav");
  assert.equal(flat.rolling.policies.dual3.meanEdgePercent, 0);
  assert.equal(flat.cumulative[0].rolling.meanEdgeVsEarliestPercent.dual3, 0);
});

test("the integrated walk-forward values each arm with the shared quota on a common terminal date", () => {
  const market = Array.from({ length: 15 * 366 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 11, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 * 1.0004 ** i
  }));
  const result = buildDualBarrierStudy({ protocol, market, from: "2031-01-01", through: "2044-12-31" });
  assert.equal(result.selection.status, "scored");
  const [phase] = result.selection.phases;
  const [fold] = phase.folds;
  assert.equal(phase.testedBlocks, 1);
  assert.equal(fold.year, 2041);
  assert.equal(fold.guarded, "earliest");
  assert.equal(fold.guardedEdgePercent, 0);
  assert.ok(fold.lastMark < "2044-01-01");
  assert.ok(fold.fixedPoliciesEdgePercent.fixed5 < 0);
  assert.ok(fold.fixedPoliciesEdgePercent.fixed22 < fold.fixedPoliciesEdgePercent.fixed5);
});
