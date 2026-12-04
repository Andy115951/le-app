const assert = require("node:assert/strict");
const test = require("node:test");
const { remainderGuardOrder } = require("../lib/qdii-minimum-queue");
const { compareOneWindow } = require("../lib/qdii-remainder-guard-study");

const first = { date: "2030-01-03", headroom: 1000, minOrderCents: 500, nav: 10 };
const second = { ...first, date: "2030-01-04", nav: 20 };

test("same-day guard lowers an order only when both portions respect today's minimum", () => {
  assert.equal(remainderGuardOrder(1300, 1000, 500), 800);
  assert.equal(remainderGuardOrder(900, 600, 500), 600);
  assert.equal(remainderGuardOrder(1500, 1000, 500), 1000);
  assert.equal(remainderGuardOrder(500, 1000, 500), 500);
  assert.equal(remainderGuardOrder(1300, 450, 500), 0);
});

test("completion gains are not credited as return gains; without future capacity the guard can invest less", () => {
  const possible = compareOneWindow([first, second], 1300, 0);
  assert.deepEqual([possible.greedy, possible.guard, possible.hindsight], [1000, 1300, 1300]);
  assert.equal(possible.matchedNavEdgePercent, null);
  const noHeadroom = compareOneWindow([first, { ...second, headroom: 400 }], 1300, 0);
  assert.deepEqual([noHeadroom.greedy, noHeadroom.guard, noHeadroom.hindsight], [1000, 800, 1000]);
  assert.equal(noHeadroom.matchedNavEdgePercent, null);
  const standard = compareOneWindow([first, second], 1500, 0);
  assert.deepEqual([standard.greedy, standard.guard, standard.hindsight], [1500, 1500, 1500]);
  assert.equal(standard.matchedNavEdgePercent, 0);
  assert.equal(standard.changed, false);
});
