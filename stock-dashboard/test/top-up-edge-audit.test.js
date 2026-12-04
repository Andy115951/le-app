const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpEdgeAudit, joinLotReplays, completeYearPanel, jointBands, POLICIES } = require("../lib/top-up-edge-audit");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const all = (f) => Object.fromEntries(POLICIES.map((key, index) => [key, f(index)]));
const day = (year, month) => `${year}-${String(month).padStart(2, "0")}-01`;
const ref = { investedCents: 1200, valueCents: 1235 };
const common = { from: "2040-01-02", mark: "2040-02-02", reference: ref };

test("both studies must agree on exact pairing and the earliest fill; unmatched deployment is excluded", () => {
  const short = { ...common, comparable: true, differences: { fixed1: 1, fixed2: 2, afterDrop: 0, afterRise: 0 } };
  const long = { ...common, equalDeployment: true, edges: { fixed5: 0, fixed22: 0, dip3: 0, dual3: 0 } };
  assert.equal(joinLotReplays([short], [long])[0].edges.fixed2, 2);
  assert.deepEqual(joinLotReplays([short], [{ ...long, equalDeployment: false }]), []);
  assert.throws(() => joinLotReplays([short], [{ ...long, mark: "2040-02-03" }]), /must agree/);
  assert.throws(() => joinLotReplays([short], [{ ...long, reference: { ...ref, valueCents: 1236 } }]), /must agree/);
  assert.throws(() => joinLotReplays([short], []), /same funding schedule/);
});

test("partial calendar years and internal holes cannot be treated as complete paired blocks", () => {
  const rows = Array.from({ length: 36 }, (_, i) => ({ from: day(2040 + Math.floor(i / 12), i % 12 + 1), edges: all(() => 1) }));
  const panel = completeYearPanel(rows.filter(({ from }) => from !== "2041-01-01"), "2040-04-01", "2043-07-14");
  assert.deepEqual(panel.missingYears, [2041]);
  assert.deepEqual(panel.complete.map(({ year }) => year), [2042]);
});

test("paired circular intervals are deterministic, become wider jointly, and are shift-equivariant", () => {
  const years = Array.from({ length: 16 }, (_, i) => ({ year: 2040 + i,
    edges: all((k) => k === 7 ? 0 : Math.cos((k + 1) * i * 1.3) * 0.6) }));
  const actual = jointBands(years, 3);
  assert.deepEqual(actual, jointBands(years, 3));
  const { pointwiseBandPercent: single, simultaneousBandPercent: joint } = actual.policies.fixed1;
  assert.ok(joint[0] < single[0] && joint[1] > single[1]);
  const shifted = jointBands(years.map(({ year, edges }) => ({ year, edges: all((k) => edges[POLICIES[k]] + 0.6) })), 3);
  assert.ok(Math.abs(shifted.policies.fixed1.simultaneousBandPercent[0] - joint[0] - 0.6) < 1e-8);
  assert.equal(actual.policies.dual3.simultaneousBandPercent, null);
  assert.throws(() => jointBands(years.filter(({ year }) => year !== 2042), 3), /contiguous/);
});

test("identical policy paths do not inflate the simultaneous error through independent resampling", () => {
  const panel = Array.from({ length: 12 }, (_, i) => ({ year: 2040 + i, edges: all(() => Math.cos(i)) }));
  const { pointwiseBandPercent, simultaneousBandPercent } = jointBands(panel, 3).policies.fixed1;
  for (let i = 0; i < 2; i++) {
    assert.ok(Math.abs(pointwiseBandPercent[i] - simultaneousBandPercent[i]) < 1e-12);
  }
});

test("a real replay from synthetic prices reports a short fund history without invented intervals", () => {
  const market = Array.from({ length: 850 }, (_, i) => ({
    date: new Date(Date.UTC(2029, 11, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 * 1.0005 ** i
  })).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
  const result = buildTopUpEdgeAudit({ market, protocol, nav: market.map(({ date }) => ({ date, nav: 2 })),
    from: "2030-01-01", through: "2032-02-01" });
  assert.equal(result.basis, "southern_i_rmb_nav");
  assert.equal(result.status, "insufficient_history");
  assert.ok(result.totalPairedLots > 12);
  assert.equal(result.excludedUnmatchedLots, 0);
  assert.deepEqual(result.bands, []);
  assert.equal(result.allLotMeanPercent.fixed2, 0);
  assert.equal(result.positiveLowerBandAtBothLengths, null);
});
