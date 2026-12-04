const assert = require("node:assert/strict");
const test = require("node:test");
const { recheckWaits, rotateWaitLengths } = require("../lib/top-up-five-day-wait-recheck");

test("daily rechecks only shorten original five-day waits and stop inspecting after release", () => {
  const rows = Array.from({ length: 18 }, (_, index) => ({ index }));
  const received = [];
  const r = recheckWaits(rows, [rows[0], rows[6], rows[12]], [5, 0, 5], (checkpoint) => {
    received.push(checkpoint.index);
    return checkpoint.index === 14 ? null : checkpoint.index !== 2;
  });
  assert.deepEqual(r, { lags: [2, 0, 2], earlyReleases: 2, missingStops: 1 });
  assert.deepEqual(received, [1, 2, 13, 14]);
  assert.deepEqual(recheckWaits(rows, [rows[0]], [5], () => true), { lags: [5], earlyReleases: 0, missingStops: 0 });
});

test("length controls keep the original wait months and exact duration mix, omitting duplicates", () => {
  assert.deepEqual(rotateWaitLengths([2, 0, 4, 1]), [[4, 0, 1, 2]]);
  assert.deepEqual(rotateWaitLengths([1, 0, 1]), []);
  assert.deepEqual(rotateWaitLengths([0, 0, 1]), []);
});
