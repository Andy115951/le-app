const assert = require("node:assert/strict");
const { test } = require("node:test");
const { costLanes, auditReleaseCosts } = require("../lib/top-up-review-stage-release-costs");

test("repricing only charges units bought beyond the earliest on a dated opening", () => {
  const entries = Object.fromEntries(costLanes("wait:1", { earliestUnits: 100, candidateUnits: 102, movedUnits: 50 }));
  assert.ok(Math.abs(entries["cost:wait:1:0"] - 2) < 1e-8);
  assert.ok(Math.abs(entries["cost:wait:1:10"] - (2 - 50 * 10 / 10010)) < 1e-8);
  assert.ok(entries["cost:wait:1:25"] < entries["cost:wait:1:10"]);
  assert.ok(costLanes("wait:1", null).every(([, edge]) => edge === null));
});

test("an early selected cost candidate stays separate from later hindsight", () => {
  const round = (episode, rule) => {
    const lanes = Object.fromEntries(costLanes(rule, { earliestUnits: 100, candidateUnits: 100.025, movedUnits: 50 }));
    return { episode, entries: [episode], lanes: [lanes, lanes], laneBaselineUnits: [100, 100] };
  };
  const old = [round("2028-02-02", "wait:2"), round("2028-04-05", "wait:2")];
  const later = [round("2029-03-03", "dip2"), round("2029-07-06", "dip2")];
  const r = auditReleaseCosts({ "pre2015/index": old, "common/fund": later });
  assert.equal(r.byPremium[0].historicalFit.id, "wait:2");
  assert.equal(r.byPremium[0].bestLaterGuardedHindsight.id, "dip2");
  assert.equal(r.byPremium[0].reports["common/fund"]["wait:2"].stressed.status, "unsettled_rule");
  assert.equal(r.byPremium[10].historicalFit.id, "earliest");
  assert.equal(r.byPremium[25].bestLaterGuardedHindsight.id, "earliest");
});
