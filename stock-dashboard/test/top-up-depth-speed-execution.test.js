const assert = require("node:assert/strict");
const test = require("node:test");
const { selectEpisodeWeights, auditLockedSpeedExecution } = require("../lib/top-up-depth-speed-execution");
const { prepareQueueRounds, preparePath, queueScore } = require("../lib/qdii-review-delay-queue-walk");

const buckets = ["15fast", "15slow", "20fast", "20slow"];
const weights = { "15fast": { 3: 0.45, earliest: 0.55 }, "15slow": { 1: 1 },
  "20fast": { 3: 0.6, 4: 0.4 }, "20slow": { earliest: 1 } };

test("locked durations do not change with quotas, and maturity for the two stage receipts stays separate", () => {
  const row = { episode: "2030-01-01", entries: ["2030-01-02", "2030-02-01"], stages: [15, 20] };
  const age = (_episode, date) => date === row.entries[0] ? 1 : 24;
  assert.deepEqual(selectEpisodeWeights(row, age, buckets, weights), [weights["15fast"], weights["20slow"]]);
  assert.throws(() => selectEpisodeWeights(row, age, buckets.slice(0, 3), weights), /missing a funding group/);
});

test("the same delayed split can change fills without a cap but vanish inside the existing queue", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({ date: `2030-01-0${i + 1}`, nav: i === 1 ? 0.7 : 1 }));
  const caseRow = { episode: "2030-01-01", entries: [rows[0].date], stages: [15], status: "matched", mark: rows.at(-1).date };
  const protocol = { ordinaryCents: 0 };
  const selected = [{ 1: 0.5, earliest: 0.5 }, { earliest: 1 }];
  const score = (cap) => {
    const [r] = prepareQueueRounds({ fund: { rows, cases: [caseRow] } }, cap, 800, protocol).fund;
    return queueScore("fund", [preparePath(r, 800, selected)], false);
  };
  assert.equal(score(200).timelyRoundsWithChangedFills, 0);
  assert.equal(score(200).lowerPercent, 0);
  assert.equal(score(800).timelyRoundsWithChangedFills, 1);
  assert.ok(score(800).lowerPercent > 0);
  assert.throws(() => auditLockedSpeedExecution({ speed: { modes: [] }, panels: {} }), /certified, locked/);
});
