const test = require("node:test");
const assert = require("node:assert/strict");
const { priceReleaseSlips, summarizeReleaseSlips } = require("../lib/top-up-release-slip-audit");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const rows = (headroom) => headroom.map((capacity, i) => ({
  i, headroom: capacity, date: `2026-01-0${i + 1}`, nav: 10 + i, deposit: i === 0
}));

test("Late release replays one planned tail and preserves the existing cost baseline", () => {
  const plan = rows([10000, 10000, 10000, 10000]);
  const audit = priceReleaseSlips(plan, 10000, protocol, [1]);
  assert.equal(audit.onSchedule, priceSparseFriction(plan, 10000, protocol, [1]).netAt10BpsPercent);
  for (const extra of [1, 2]) {
    const stats = audit.byMaxExtraDays[extra];
    assert.equal(stats.alternatives, extra);
    assert.equal(stats.changedFills, extra);
    assert.deepEqual(stats.worst, { receipt: 0, extra,
      edgePercent: priceSparseFriction(plan, 10000, protocol, [1 + extra]).netAt10BpsPercent, changed: true });
  }
});

test("No invented second action when there was no wait; existing quota delays can absorb a slip", () => {
  const plan = rows([5000, 0, 0, 10000]);
  assert.deepEqual(priceReleaseSlips(plan, 10000, protocol, [0]).byMaxExtraDays[2],
    { alternatives: 0, unpriced: 0, changedFills: 0, worst: { edgePercent: 0 } });
  assert.deepEqual(priceReleaseSlips(plan, 10000, protocol, [1]).byMaxExtraDays[2],
    { alternatives: 2, unpriced: 0, changedFills: 0, worst: { edgePercent: 0 } });
});

test("Unsettled late alternatives suppress the weighted estimate rather than hiding uninvested cash", () => {
  const missesSettlement = priceReleaseSlips(rows([10000, 10000]), 10000, protocol, [1]);
  const fullyCovered = priceReleaseSlips(rows([10000, 10000, 10000, 10000]), 10000, protocol, [1]);
  const audit = summarizeReleaseSlips([{ mask: 0, ...missesSettlement }, { mask: 1, ...fullyCovered }], ["2026-01"]);
  assert.ok(Number.isFinite(audit.onScheduleExpectedEdgePercent));
  assert.equal(audit.byMaxExtraDays[2].fullCoveragePaths, 1);
  assert.equal(audit.byMaxExtraDays[2].unpricedAlternatives, 2);
  assert.equal(audit.byMaxExtraDays[2].worstExpectedEdgePercent, null);
  assert.deepEqual(audit.byMaxExtraDays[2].worstCoveredPath.missedFirstCutoff, ["2026-01"]);
});

test("Mixed cutoff aggregation weights surplus by benchmark units and rejects incomplete enumeration", () => {
  const path = (mask, baseline, onSchedule, worst) => {
    const summary = { alternatives: 1, unpriced: 0, changedFills: 1, worst: { edgePercent: worst } };
    return { mask, baseline, onSchedule, byMaxExtraDays: { 1: summary, 2: summary } };
  };
  const paths = [path(0, 100, 2, 1), path(1, 300, -2, -3)];
  const stamped = ["2026-01"];
  const audit = summarizeReleaseSlips(paths, stamped);
  assert.equal(audit.onScheduleExpectedEdgePercent, 0);
  assert.equal(audit.byMaxExtraDays[1].worstExpectedEdgePercent, -1);
  assert.equal(audit.byMaxExtraDays[2].negativeCoveredPaths, 1);
  assert.throws(() => summarizeReleaseSlips(paths.slice(1), stamped), /complete initial cutoff enumeration/);
});
