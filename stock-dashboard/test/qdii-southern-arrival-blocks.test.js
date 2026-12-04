const assert = require("node:assert/strict");
const test = require("node:test");
const { buildArrivalBlockAudit } = require("../lib/qdii-southern-arrival-blocks");

const policies = ["earliest", "wait"];
const dealingDates = Array.from({ length: 130 }, (_, i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10));
const windows = dealingDates.slice(0, -2).map((_, index) => ({
  day: { index }, outcomes: { earliest: { valueCents: 100 }, wait: { valueCents: [99, 100, 101][index % 3] } }
}));

test("disjoint phases preserve the original dealing index and each lot appears once", () => {
  const sample = windows.filter(({ day }) => day.index !== 0);
  const { disjointPhases } = buildArrivalBlockAudit({ windows: sample, dealingDates, markAfterSessions: 2, policies });
  assert.equal(disjointPhases.stride, 3);
  assert.equal(disjointPhases.scenarios, 3);
  assert.deepEqual(disjointPhases.retainedArrivalsRange, [42, 43]);
  const { policies: { wait, earliest } } = disjointPhases;
  assert.equal(wait.worstScenario, 0);
  assert.equal(wait.bestScenario, 2);
  assert.equal(wait.positiveScenarios, 1);
  assert.equal(wait.negativeScenarios, 1);
  assert.equal(earliest.bestOrTiedScenarios, 2);
});

test("market omissions exclude a lot that starts before a deleted block but marks inside it", () => {
  const { omissions } = buildArrivalBlockAudit({ windows, dealingDates, markAfterSessions: 2, policies });
  assert.equal(omissions[0].scenarios, 68);
  assert.deepEqual(omissions[0].retainedArrivalsRange, [63, 65]);
  assert.equal(omissions[1].scenarios, 4);
  assert.deepEqual(omissions[1].retainedArrivalsRange, [1, 2]);

  const unscored = buildArrivalBlockAudit({ windows: [], dealingDates, markAfterSessions: 2, policies });
  assert.equal(unscored.disjointPhases.policies.earliest.meanEdgeRangePercent, null);
  assert.equal(unscored.omissions[0].scenarios, 0);
});
