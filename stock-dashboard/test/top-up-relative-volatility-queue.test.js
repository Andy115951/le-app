const test = require("node:test");
const assert = require("node:assert/strict");
const { volatilityWaits, quarterRotations, scoreLane, chronologicalDisjoint } = require("../lib/top-up-relative-volatility-queue");

test("paired rank coverage abstains on either missing lag and rotations preserve quarterly counts", () => {
  const dates = ["2030-01-04", "2030-02-01", "2030-03-01", "2030-04-04", "2030-05-01", "2030-06-08"];
  const deposits = dates.map((date) => ({ date }));
  const ranks = (values) => new Map(dates.map((date, i) => [date, values[i]]));
  const raw = ranks([[92, 90], [null, 99], [89, 90], [89, 90], [98, 10], [92, 90]]);
  const relative = ranks([[90, 80], [99, 92], [89, 90], [89, 90], [98, 10], [92, 90]]);
  const lags = volatilityWaits(deposits, { raw, relative }, 0);
  assert.deepEqual(lags.covered, [true, false, true, true, true, true]);
  assert.deepEqual(lags.relative, [1, 0, 0, 0, 1, 1]);
  assert.deepEqual(quarterRotations(deposits, lags.covered, lags.relative), [[0, 0, 1, 1, 1, 0], [1, 0, 0, 1, 0, 1]]);
  assert.deepEqual(quarterRotations(deposits, lags.covered, Array(6).fill(0)), []);
});

test("a queued wait may trigger yet buy exactly the same shares when headroom is already exhausted", () => {
  const rows = ["2030-01-04", "2030-02-04", "2030-02-05"].map((date, index) =>
    ({ date, index, nav: 1 + index / 10, headroom: index === 2 ? 2000 : 0, minOrderCents: 100 }));
  const deposits = rows.slice(0, 2);
  const raw = new Map(deposits.map(({ date }) => [date, [10, 10]]));
  const relative = new Map(deposits.map(({ date }, i) => [date, i ? [10, 10] : [98, 90]]));
  const args = { block: deposits.map((row) => ({ deposits: [row], markIndex: 2 })), dayIndex: 0,
    rows, ranks: { raw, relative }, budgetCents: 1000, protocol: { reservePercent: 50, purchaseFeeBps: 0 } };
  const r = scoreLane(args).conservativeLag1;
  assert.equal(r.relativeWaits, 1);
  assert.equal(r.changedFillDaysVsEarliest, 0);
  assert.equal(r.versusEarliestPercent, 0);
  assert.equal(r.versusBestQuarterRotationPoints, 0);
  assert.equal(r.principalCents, 2000);
  assert.equal(r.fullyMatched, true);
  const queueOnly = scoreLane({ ...args, trackIsolation: false }).conservativeLag1;
  assert.deepEqual(queueOnly, { ...r, isolatedEdgePercent: null });
  rows[2].headroom = 1500;
  const short = scoreLane(args).conservativeLag1;
  assert.equal(short.fullyMatched, false);
  assert.equal(short.versusEarliestPercent, null);
  assert.equal(short.versusBestQuarterRotationPoints, null);
});

test("distinct funding windows cannot share even the last settlement date", () => {
  const windows = [
    { from: "2030-01-01", mark: "2030-03-01" },
    { from: "2030-02-01", mark: "2030-04-01" },
    { from: "2030-03-01", mark: "2030-05-01" },
    { from: "2030-03-02", mark: "2030-05-02" }
  ];
  assert.deepEqual(chronologicalDisjoint(windows), [windows[0], windows[3]]);
});

test("a longer sensitivity retains trigger dates, includes a same-length fixed control, and guards maturity", () => {
  const rows = ["2030-01-04", "2030-01-07", "2030-01-08", "2030-01-09", "2030-01-10"].map((date, index) =>
    ({ date, index, headroom: 2000, minOrderCents: 100, nav: index === 3 ? 0.5 : 1 }));
  const args = { block: [{ deposits: [rows[0]], markIndex: 4 }], dayIndex: 0, rows,
    ranks: { raw: new Map([[rows[0].date, [10, 10]]]), relative: new Map([[rows[0].date, [98, 98]]]) },
    budgetCents: 1000, protocol: { reservePercent: 50, purchaseFeeBps: 0 }, includeExactBound: true };
  const one = scoreLane(args).conservativeLag1;
  const three = scoreLane({ ...args, waitDays: 3 }).conservativeLag1;
  assert.equal(one.relativeWaits, 1);
  assert.equal(three.relativeWaits, one.relativeWaits);
  assert.equal(one.versusEarliestPercent, 0);
  assert.equal(three.versusEarliestPercent, 50);
  assert.equal(three.versusFixedOnePoints, 50);
  assert.equal(three.versusFixedSameLengthPoints, 0);
  assert.equal(three.exactBound.upperPercent, 50);
  const five = scoreLane({ ...args, waitDays: 5 }).conservativeLag1;
  assert.equal(five.versusEarliestPercent, null);
  assert.equal(five.exactBound.status, "cannot_separate_overlapping_lots");
});
