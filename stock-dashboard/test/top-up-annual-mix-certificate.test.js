const test = require("node:test");
const assert = require("node:assert/strict");
const { certifyAnnualMixture, scoreAnnualMixture } = require("../lib/top-up-annual-mix-certificate");

const frames = (first, last) => [first, last].map((edges, i) =>
  ({ source: "synthetic", year: 2030 + i, phase: "01", edges: { executeEarliest: 0, ...edges } }));
const eq = (x, n) => assert.ok(Math.abs(x - n) < 1e-7);

test("The certified bound can distinguish a true positive mixture from a zero fallback", () => {
  const rows = frames({ blind: 0, a: 3, b: -1 }, { blind: 0, a: -1, b: 3 });
  const mix = certifyAnnualMixture(rows, false);
  eq(mix.lowestMarginPoints, 1);
  eq(mix.certifiedUpperPoints, 1);
  eq(mix.weights.a, 0.5);
  eq(mix.weights.b, 0.5);
  rows[1].edges.b = -1;
  assert.deepEqual(certifyAnnualMixture(rows, false).weights, { executeEarliest: 1 });
});

test("Beating both controls may have a negative optimum; the dummy action cannot claim zero", () => {
  const rows = frames({ blind: 1 }, { blind: -1 });
  const mix = certifyAnnualMixture(rows, true);
  eq(mix.lowestMarginPoints, -0.5);
  eq(mix.certifiedUpperPoints, -0.5);
  eq(mix.weights.blind, 0.5);
  assert.equal(mix.weights.earliest, undefined);
  assert.throws(() => scoreAnnualMixture(rows, { unknown: 1 }, true), /missing policy outcome/);
  assert.throws(() => scoreAnnualMixture(rows, { blind: 0.25 }, true), /all probability/);
});
