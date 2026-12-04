const test = require("node:test");
const assert = require("node:assert/strict");
const { hypotheticalHeadroom, replayCapacityLabels } = require("../lib/top-up-capacity-training-labels");

const protocol = { ordinaryCents: 16000, reservePercent: 50, purchaseFeeBps: 0 };

test("hypothetical capacity reserves the first modeled dealing day of each month for ordinary DCA first", () => {
  const rows = ["2024-01-30", "2024-01-31", "2024-02-05", "2024-02-06"].map((date) =>
    ({ date, minOrderCents: 100, headroom: Infinity, nav: 1 }));
  const priced = hypotheticalHeadroom(rows, protocol);
  assert.deepEqual(priced.map(({ date }) => date), rows.map(({ date }) => date));
  assert.deepEqual(priced.map(({ headroom }) => headroom), [4000, 20000, 4000, 20000]);
  assert.ok(rows.every(({ headroom }) => headroom === Infinity));
});

test("identical execution caused by quota is not learned as a gain from intentionally waiting", () => {
  const days = [1, 0.5, 1, 1].map((nav, i) => ({ date: `2024-01-0${i + 1}`, nav, minOrderCents: 100,
    headroom: i ? 4000 : 0 }));
  const sample = { date: days[0].date, mark: days.at(-1).date, x: [0.2], y: [0, 50] };
  const input = { samples: [sample], indices: [0], protocol, lot: 4000, lags: [0, 1], markDelay: 3 };
  assert.deepEqual(replayCapacityLabels({ ...input, navs: [days] }), [{ ...sample, y: [0, 0] }]);
  const uncapped = days.map((row) => ({ ...row, headroom: Infinity }));
  assert.deepEqual(replayCapacityLabels({ ...input, navs: [uncapped] }), [sample]);
  assert.throws(() => replayCapacityLabels({ ...input, lot: 20000, navs: [days] }), /same principal/);
});
