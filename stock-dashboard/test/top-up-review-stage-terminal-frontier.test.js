const test = require("node:test");
const assert = require("node:assert/strict");
const { auditTerminalFrontier } = require("../lib/top-up-review-stage-terminal-frontier");

const base = "fixed:0:0", keys = [base, "rise", "drop"];
const round = (initialStage, paths) => ({
  initialStage, lanes: paths.map(([rise, drop]) => ({ [base]: 0, rise, drop }))
});

test("a route must satisfy its full weakest-access budget before maximizing timely upside", () => {
  const early = [round(15, [[2, 0], [-0.1, 0]]), round(20, [[0, 2], [0, -0.1]])];
  const frontier = auditTerminalFrontier(early, { fund: early }, keys).stress;
  const routed = frontier.noRestore.byFirstStage.fitted.points;
  const shared = frontier.noRestore.shared.fitted.points;
  assert.deepEqual(routed.slice(0, 3).map(({ timelyPercent }) => timelyPercent), [0, 1, 2]);
  assert.equal(shared[2].timelyPercent, 1);
  assert.equal(routed[2].weakestPercent, -0.1);
  assert.equal(frontier.oneRoundRestored.byFirstStage.fitted.points[2].timelyPercent, 1);
  assert.equal(frontier.oneRoundRestored.shared.fitted.points[2].timelyPercent, 0);
});

test("frozen headroom cannot hide a later breach or reuse the one-round panel as positive evidence", () => {
  const training = [round(15, [[2, 0]]), round(15, [[2, 0]])];
  const later = [round(15, [[3, 0], [-2, 0]]), round(15, [[3, 0], [-2, 0]])];
  const view = auditTerminalFrontier(training, { fund: later, southern: [round(15, [[2, 0]])] }, keys).stress;
  const model = view.noRestore.shared.fitted.points[0];
  assert.equal(model.rule15, "rise");
  assert.equal(model.frozenHoldouts.fund.timelyPercent, 3);
  assert.equal(model.frozenHoldouts.fund.weakestPercent, -2);
  assert.equal(model.frozenHoldouts.fund.respectsLossBudget, false);
  assert.equal(view.oneRoundRestored.shared.hindsightAll.points[4].timelyPercent, 0);
});
