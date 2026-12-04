const assert = require("node:assert/strict");
const test = require("node:test");
const { buildRoutePlacebos, meanProfile } = require("../lib/top-up-depth-speed-placebo");

function roster(pairs) {
  return pairs.map((groups, i) => ({ episode: `2040-01-0${i + 1}`, groups }));
}

test("the placebo swaps entire speed labels through all calendars without changing stage availability", () => {
  const shared = roster([["15fast", "20fast"], ["15slow", "20slow"], [null, "20slow"]]);
  const native = roster([["15fast", "20slow"], ["15slow", "20slow"], [null, "20fast"]]);
  const review = buildRoutePlacebos({ shared, native });
  assert.equal(review.routes.length, 2);
  const swapped = review.routes.find((row) => row[0] !== review.observed[0]);
  assert.deepEqual(swapped.map(JSON.parse), [review.observed[1], review.observed[0], review.observed[2]].map(JSON.parse));
  assert.deepEqual(review.strata, [["2040-01-01", "2040-01-02"], ["2040-01-03"]]);
  assert.throws(() => buildRoutePlacebos({ shared, native: native.slice(1) }), /same unique chronological/);
});

test("duplicates are counted once and guarded dates are kept in their own stratum", () => {
  const same = ["15fast", "20fast"];
  const rows = roster([same, same, ["15slow", "20slow"], ["15fast", "20slow"]]);
  rows.at(-1).calendarMerge = true;
  const result = buildRoutePlacebos({ rows });
  assert.equal(result.routes.length, 3);
  assert.ok(result.routes.every((row) => row.at(-1) === result.observed.at(-1)));
  assert.deepEqual(meanProfile([{ earliest: 1 }, { earliest: 0.25, 3: 0.75 }]), { earliest: 0.625, 3: 0.375 });
});
