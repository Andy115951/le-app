const assert = require("node:assert/strict");
const test = require("node:test");
const { showDatedVariant } = require("../lib/top-up-depth-speed-southern");
const { prepareQueueRounds } = require("../lib/qdii-review-delay-queue-walk");

test("announced headroom remains intact and the dated order ledger uses the matched cutoff", () => {
  const days = Array.from({ length: 8 }, (_, i) => ({ date: `2030-03-0${i + 1}`, nav: i + 1,
    grossCents: 1000, headroom: i ? 1000 : 400, minOrderCents: 100 }));
  const first = days[0].date;
  const cases = [{ episode: first, entries: [first], stages: [20], mark: days.at(-1).date, status: "matched" }];
  const [round] = prepareQueueRounds({ announced: { rows: days, cases } }, 50, 800, {}, { preconfigured: true }).announced;
  const weights = [{ earliest: 1 }, { 3: 0.6, 4: 0.4 }];
  const timely = showDatedVariant(round.lanes[0], 800, weights);
  assert.deepEqual(timely.earliest, [{ date: first, cents: 400 }, { date: days[1].date, cents: 400 }]);
  assert.deepEqual(timely.candidate, [{ date: days[3].date, cents: 480 }, { date: days[4].date, cents: 320 }]);
  assert.ok(timely.edgePercent < 0);
  const missed = showDatedVariant(round.lanes[1], 800, weights);
  assert.deepEqual(missed.candidate, missed.earliest);
  assert.equal(missed.edgePercent, 0);
});
