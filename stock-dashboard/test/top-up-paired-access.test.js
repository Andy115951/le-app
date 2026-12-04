const test = require("node:test");
const assert = require("node:assert/strict");
const { fitPairedAccess, pickPairedAccessRelease } = require("../lib/top-up-paired-access");

test("paired models learn the weaker access payoff from the same early snapshot", () => {
  const samples = (day, x, y) => [2020, 2021, 2022].map((year) =>
    ({ date: `${year}-01-${day}`, mark: `${year}-03-01`, x, y }));
  const early = samples("03", [0], [0, 0.4, 0.25, 0]);
  const late = samples("04", [400], [0, -0.4, 0.25, 0]);
  const { onTime, mean, worst } = fitPairedAccess(early, late);
  assert.deepEqual(mean.center, [0]);
  assert.deepEqual(worst.center, [0]);
  assert.ok(Math.abs(onTime.intercepts[1] - 0.4) < 1e-12);
  assert.equal(mean.intercepts[1], 0);
  assert.ok(Math.abs(worst.intercepts[1] + 0.4) < 1e-12);
  assert.throws(() => fitPairedAccess(late, early), /Pair each on-time/);

  const day = (stamp, headroom = 20000) => ({ date: `2024-01-${stamp}`, headroom, minOrderCents: 100 });
  const anchor = day("03");
  const first = [anchor, day("04"), day("05"), day("06"), day("07")];
  const second = [day("04", 40000), day("05"), day("06"), day("07"), day("08")];
  const pick = (days, fit, snapshot = anchor) => pickPairedAccessRelease({
    days, anchor: snapshot, lot: 80000, protocol: { reservePercent: 50 }, fit, margin: 0.1,
    featureAt: (row) => { assert.equal(row, anchor); return [0]; }
  });
  assert.equal(pick(first, onTime), 3);
  assert.equal(pick(first, worst), 5);
  assert.equal(pick(second, worst), 4);
  assert.throws(() => pick(first, worst, day("04")), /must not postdate/);
});
