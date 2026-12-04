const test = require("node:test");
const assert = require("node:assert/strict");
const { agreedWaits, compareWaitDates } = require("../lib/top-up-composite-agreement");

test("agreement on waiting preserves either parent's duration and never waits when only one parent votes yes", () => {
  const none = { agreedPriceLag: 0, agreedCompositeLag: 0, agreedShorterLag: 0 };
  assert.deepEqual(agreedWaits(0, 22), none);
  assert.deepEqual(agreedWaits(5, 0), none);
  assert.deepEqual(agreedWaits(5, 22), { agreedPriceLag: 5, agreedCompositeLag: 22, agreedShorterLag: 5 });
  assert.deepEqual(agreedWaits(10, 3), { agreedPriceLag: 10, agreedCompositeLag: 3, agreedShorterLag: 3 });
});

test("wait-date overlap does not conflate changing dates and changing duration on the same date", () => {
  const price = [{ date: "2024-01-29", lag: 5 }, { date: "2024-02-28", lag: 1 }, { date: "2024-03-28", lag: 3 }];
  const composite = [{ date: "2024-01-29", lag: 5 }, { date: "2024-03-28", lag: 22 }, { date: "2024-04-29", lag: 3 }];
  assert.deepEqual(compareWaitDates(price, composite), { priceOnly: 1, compositeOnly: 1, both: 2, differentLags: 1 });
});
