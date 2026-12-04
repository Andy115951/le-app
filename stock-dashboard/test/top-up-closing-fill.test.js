const test = require("node:test");
const assert = require("node:assert/strict");
const { closingFillTrace } = require("../lib/top-up-closing-fill");

const plan = (prices) => prices.map(([headroom, bucket, deposit], i) =>
  ({ date: `2024-01-0${i + 1}`, headroom, bucket, deposit, minOrderCents: 10 }));

test("tail decisions cannot alter earlier partial fills and can use newly known signals", () => {
  const slots = plan([[50, "neither", true], [80, "drop"], [50, "rise"]]);
  const close = closingFillTrace(slots, 100, (bucket) => bucket === "drop");
  assert.deepEqual(close, { amounts: [50, 25, 25], waits: [{ date: "2024-01-02", cents: 25 }], pending: 0 });
  assert.deepEqual(closingFillTrace(slots, 100, (_, receipt) => receipt === "drop").amounts, [50, 50, 0]);
  assert.deepEqual(closingFillTrace(slots, 100, () => true, "2024-01-02").amounts, [50, 50, 0]);
});

test("closing fills respect the order minimum and a released tail cannot be held again", () => {
  const illiquid = plan([[100, "drop", true], [0, "drop", true], [200, "drop"]]);
  assert.deepEqual(closingFillTrace(illiquid, 100, () => true), {
    amounts: [50, 0, 150], waits: [{ date: "2024-01-01", cents: 50 }], pending: 0
  });
  assert.deepEqual(closingFillTrace(plan([[100, "drop", true]]), 19, () => true),
    { amounts: [19], waits: [], pending: 0 });
});
