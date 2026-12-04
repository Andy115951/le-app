const test = require("node:test");
const assert = require("node:assert/strict");
const { auditSearchLuck } = require("../lib/top-up-review-stage-search-luck");
const { makePanels, measure } = require("../lib/top-up-review-stage-terminal-frontier");

const base = "fixed:0:0", keys = [base, "up", "down"];
const make = (episode, lanes) => ({ episode, initialStage: 15,
  lanes: lanes.map(([up, down]) => ({ [base]: 0, up, down })) });

test("one common episode flip across two funds does not count as two independent observations", () => {
  const rows = [make("synthetic", [[1, -1], [1, -1]])];
  const report = auditSearchLuck({ fundA: rows, fundB: rows }, keys);
  const score = report.scores.find((row) => !row.restore && !row.routed);
  assert.equal(report.episodeClusters, 1);
  assert.equal(report.assignments, 2);
  assert.equal(score.observed.timelyPercent, 1);
  assert.equal(score.unadjustedTailCount, 1);
  assert.equal(score.familyTailCount, 2);
});

test("flipping payoff lanes recomputes the weakest result rather than negating the original minimum", () => {
  const rows = [make("synthetic", [[2, -2], [-0.1, 0.1]])];
  const [flipped] = makePanels({ fund: rows }, keys, new Map([["synthetic", -1]]));
  assert.deepEqual(measure(flipped, "up", base, false), { timelyPercent: -2, weakestPercent: -2 });
});
