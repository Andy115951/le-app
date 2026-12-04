const assert = require("node:assert/strict");
const test = require("node:test");
const { summarizeExecutionStability } = require("../lib/top-up-execution-stability");
const { pairedBlockBands } = require("../lib/top-up-paired-block-bands");

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8);

test("paired resampling draws every candidate vector together and reports constant edges separately", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ first: i % 5 / 10, opposite: -i % 5 / 10, zero: 0 }));
  const report = pairedBlockBands(rows, 3, ["first", "opposite", "zero"]);
  const { first, opposite, zero } = report.policies;
  close(first.simultaneousBandPercent[0], -opposite.simultaneousBandPercent[1]);
  close(first.simultaneousBandPercent[1], -opposite.simultaneousBandPercent[0]);
  assert.equal(zero.meanEdgePercent, 0);
  assert.equal(zero.simultaneousBandPercent, null);
  assert.throws(() => pairedBlockBands(rows, 3, ["bad"]), /complete paired blocks/);
});

test("execution stability uses matched complete interior months and weights months rather than dates", () => {
  const dates = Array.from({ length: 26 }, (_, i) => Array.from({ length: i % 2 ? 3 : 1 }, (__, d) =>
    new Date(Date.UTC(2030, i, d + 1)).toISOString().slice(0, 10))).flat();
  const one = dates.map((date) => ({ date, edges: { timely: date.startsWith("2030-01") || date.startsWith("2032-02") ? 99 :
    Number(date.slice(5, 7)) % 2 ? 0.03 : 0.01 } }));
  const two = one.map(({ date }) => ({ date, edges: { timely: 0 } }));
  const report = summarizeExecutionStability(dates, { small: one, large: two });
  assert.equal(report.status, "scored");
  assert.deepEqual(report.boundaryMonthsExcluded, ["2030-01", "2032-02"]);
  assert.equal(report.interiorMonths, 24);
  assert.equal(report.matchedDates, 48);
  assert.deepEqual(report.bands.map(({ blockMonths }) => blockMonths), [3, 6]);
  close(report.bands[0].policies["small:timely"].meanEdgePercent, 0.02);
  const missing = summarizeExecutionStability(dates, { small: one, large: two.filter(({ date }) => date !== "2030-02-01") });
  assert.deepEqual(missing.incompleteMonths, ["2030-02"]);
  const absent = summarizeExecutionStability(dates.filter((date) => !date.startsWith("2030-02")), { small: one, large: two });
  assert.equal(absent.status, "incomplete_matched_months");
  assert.deepEqual(absent.incompleteMonths, ["2030-02"]);
});
