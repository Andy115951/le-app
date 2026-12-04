const assert = require("node:assert/strict");
const test = require("node:test");
const { KNOWN } = require("../lib/top-up-shortlist-comparison");
const { auditShortlistValue, classifyBands } = require("../lib/top-up-shortlist-value-audit");

function makePanel() {
  return { complete: Array.from({ length: 13 }, (_, i) => {
    const policies = Object.fromEntries(KNOWN.map((policy, k) => {
      const shift = ((i % 5) - 2) / 200;
      const edges = k === 0 ? [0, 0, 0] : [0.2 + shift, -0.04 + shift, 0.26 + shift].map((edge) => edge * k);
      return [policy, { meanEdgePercent: edges.reduce((sum, edge) => sum + edge, 0) / 3,
        phaseEdges: { 1: edges[0], 14: edges[1], 28: edges[2] } }];
    }));
    return { year: 2000 + i, policies };
  }), excluded: [] };
}

test("economic classifications distinguish neither evidence nor boundary-touching from equivalence", () => {
  assert.equal(classifyBands([[-0.02, 0.04], [-0.06, 0.06]], 10), "within_margin");
  assert.equal(classifyBands([[-0.02, 0.11]], 10), "unresolved");
  assert.equal(classifyBands([[0.1, 0.2]], 10), "unresolved");
  assert.equal(classifyBands([[0.11, 0.2]], 10), "materially_ahead");
  assert.equal(classifyBands([[-0.2, -0.11]], 10), "materially_behind");
  assert.equal(classifyBands([null, [-0.01, 0.01]], 10), "unresolved");
});

test("audit will not join separated funding years or count a partial year", () => {
  const panel = makePanel();
  assert.equal(auditShortlistValue({ ...panel, complete: panel.complete.slice(0, 11) }).status, "insufficient_history");
  assert.equal(auditShortlistValue({ ...panel, complete: panel.complete.filter(({ year }) => year !== 2005) }).status,
    "incomplete_annual_panel");
  assert.equal(auditShortlistValue({ ...panel, excluded: [{ year: 2013, months: 6 }] }).status, "incomplete_annual_panel");
});

test("paired family allows a gain on average without a gain across the three funding phases", () => {
  const { status, blocks } = auditShortlistValue(makePanel());
  assert.equal(status, "scored");
  assert.deepEqual(blocks.map(({ blockYears }) => blockYears), [1, 3]);
  for (const block of blocks) {
    assert.equal(block.candidates.length, 7);
    assert.equal(block.draws, 12000);
    assert.ok(block.highestMeanUpper.upperPercent > 0.1);
    assert.ok(block.highestWeakestPhaseUpper.upperPercent < 0.1);
    const { thresholds, metrics } = block.candidates.at(-1);
    assert.equal(thresholds[0].mean, "materially_ahead");
    assert.equal(thresholds[0].materialGainRuledOutOnMean, false);
    assert.equal(thresholds[0].materialGainRuledOutInAtLeastOnePhase, true);
    assert.deepEqual(Object.keys(metrics).sort(), ["1", "14", "28", "mean"]);
  }
});

test("inconsistent denominators and constant challengers cannot silently receive reassuring bands", () => {
  const panel = makePanel();
  panel.complete[0].policies.fixedOne.phaseEdges[1] = 10;
  assert.throws(() => auditShortlistValue(panel), /matched phase edges against earliest/);
  const constant = makePanel();
  for (const { policies } of constant.complete) {
    policies.fixedOne = { meanEdgePercent: 0, phaseEdges: { 1: 0, 14: 0, 28: 0 } };
  }
  for (const block of auditShortlistValue(constant).blocks) {
    assert.equal(block.highestMeanUpper, null);
    assert.equal(block.highestWeakestPhaseUpper, null);
    assert.equal(block.candidates[0].thresholds[0].allPhases, "unresolved");
  }
});
