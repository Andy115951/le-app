const test = require("node:test");
const assert = require("node:assert/strict");
const { sparseQueueTrace, scorePath } = require("../lib/nq-southern-sparse-queue");

function rows(overrides) {
  return overrides.map((fields, i) => ({ date: `2026-02-${String(i + 2).padStart(2, "0")}`,
    priorCloseDate: "2026-02-01", deposit: false, bucket: "neither", priorClose: 100, headroom: 4,
    minOrderCents: 2, nav: 10, ...fields }));
}

test("Hold starts at the first eligible fill, requires a prior close, and releases on a fresh lower close", () => {
  const plan = rows([{ deposit: true, headroom: 0 }, { bucket: "drop", priorCloseDate: "2026-02-02", priorClose: 98 },
    { date: "2026-02-04", priorCloseDate: "2026-02-04", priorClose: 95 },
    { priorCloseDate: "2026-02-04", priorClose: 95 }, { deposit: true, bucket: "drop" }]);
  const rule = { delay: 5, lowerClose: true };
  assert.deepEqual(sparseQueueTrace(plan.slice(0, 3), 4, rule).amounts, [0, 0, 0]);
  const path = sparseQueueTrace(plan, 4, rule);
  assert.deepEqual(path.amounts, [0, 0, 0, 4, 4]);
  assert.deepEqual(path.requested, [{ fundingYear: "2026", start: "2026-02-03", release: "2026-02-05",
    reason: "lower_prior_close" }]);
  assert.deepEqual(sparseQueueTrace(plan, 4, rule, "2026").amounts, [0, 4, 0, 0, 4]);
});

test("Later bad capacity remains an observed policy failure, not a retroactive veto", () => {
  const plan = rows([{ deposit: true, bucket: "drop" }, {}, { headroom: 2 }, { headroom: 2 }]);
  const path = sparseQueueTrace(plan, 4, { delay: 2 });
  assert.deepEqual(path.amounts, [0, 0, 2, 2]);
  const failed = scorePath(plan, [4, 0, 0, 0], path.amounts, 2);
  assert.deepEqual(failed.failures, ["fifo_deadline", "extra_order_dates"]);
  assert.equal(failed.edgePercent, null);
  const repairedMarket = plan.map((row, i) => i === 2 ? { ...row, headroom: 4, nav: 8 } : row);
  const final = sparseQueueTrace(repairedMarket, 4, { delay: 2 });
  assert.deepEqual(final.requested, path.requested);
  const score = scorePath(repairedMarket, [4, 0, 0, 0], final.amounts, 2);
  assert.equal(score.candidateOrderDates, 1);
  assert(Math.abs(score.edgePercent - (1.25 * 10000 / 10010 - 1) * 100) < 1e-9);
});

test("A second deposit releases an existing hold rather than freezing the new lot too", () => {
  const plan = rows([{ deposit: true, bucket: "drop" }, { deposit: true, headroom: 8 }, {}]);
  const path = sparseQueueTrace(plan, 4, { delay: 5 });
  assert.deepEqual(path.amounts, [0, 8, 0]);
  assert.equal(path.requested[0].reason, "new_funding");
});
