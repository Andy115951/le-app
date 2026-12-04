const assert = require("node:assert/strict");
const test = require("node:test");
const { prepareQueueRounds, queueScore, withQueueClosure } = require("../lib/qdii-review-delay-queue-walk");
const { closurePaths, combineClosurePaths, oneClosureAtMost } = require("../lib/qdii-review-delay-outage");

test("a closed DCA start carries ordinary cash into next day's shared ceiling", () => {
  const plan = [
    { date: "2030-04-01", deposit: true }, { date: "2030-04-02" }, { date: "2030-04-03" }
  ].map((row) => ({ ...row, grossCents: 200, minOrderCents: 100 }));
  assert.deepEqual(withQueueClosure(plan, { ordinaryCents: 160 }, plan[0].date).map(({ headroom }) => headroom), [0, 40, 200]);
  assert.deepEqual(plan.map(({ grossCents }) => grossCents), [200, 200, 200]);
});

test("the same blocked receipt applies to the earliest and candidate fills, cancelling intentional delay", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ date: `2030-04-0${i + 1}`, nav: 1 + i / 4 }));
  const cases = [{ status: "matched", episode: rows[0].date, entries: [rows[0].date], stages: [15], mark: rows.at(-1).date }];
  const [round] = prepareQueueRounds({ mock: { rows, cases } }, 300, 200, { ordinaryCents: 0 }, { includeClosures: true }).mock;
  const result = closurePaths(round, 200, [{ 2: 1 }, { earliest: 1 }]);
  assert.notEqual(result.regular.timely.gain, 0);
  assert.equal(result.closed[0].timely.gain, 0);
  assert.deepEqual(round.closures[0].round.lanes[0].baseline, [0, 200, 0, 0, 0, 0, 0, 0]);
  assert.equal(result.closed[0].options[0].rates.closedDate, rows[0].date);
});

test("one overall closure cannot pick the worst day of two different episodes simultaneously", () => {
  const item = (episode, gain, closedDate = null) => ({ episode, timely: { movedCents: 0, extraDays: 0 },
    options: [{ units: 1, rates: { closedDate }, gain: [{ ready: gain }, { ready: 0 }] }] });
  const rounds = [
    { regular: item("first", 2), closed: [item("first", -1, "2030-04-01")] },
    { regular: item("second", 4), closed: [item("second", 0, "2030-05-01")] }
  ];
  const one = oneClosureAtMost("test", rounds, false);
  assert.equal(one.lowerPercent, 1);
  assert.deepEqual(one.accessByEpisode.filter(({ closedDate }) => closedDate).map(({ episode }) => episode), ["second"]);
  assert.equal(queueScore("test", rounds.map(combineClosurePaths), false).lowerPercent, -0.5);
});
