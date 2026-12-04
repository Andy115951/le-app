const assert = require("node:assert/strict");
const { test } = require("node:test");
const { cashInterest, auditStageCashYield } = require("../lib/top-up-review-stage-cash-yield");
const { stageFillSignalPaths } = require("../lib/top-up-review-stage-fill-signal");

test("cash interest handles two receipts on the same day and never accrues on borrowed principal", () => {
  const growth = [0.034, 0.02, 0];
  assert.equal(cashInterest([200, 0, 0], [0, 0], 100, growth), 0);
  assert.ok(Math.abs(cashInterest([100, 50, 50], [0, 0], 100, growth) - 2.4) < 1e-10);
  assert.throws(() => cashInterest([100, 0, 0], [1], 100, growth), /before its receipt/);
  assert.throws(() => cashInterest([0, 90, 0], [0], 100, growth), /fully invested/);
});

test("unchanged dated fills reprice cash at the common mark and guard restores the whole round", () => {
  const rows = ["2028-01-01", "2028-01-02", "2028-01-05", "2028-01-06", "2028-01-07"].map((date) =>
    ({ date, nav: 2, headroom: 100, minOrderCents: 1 }));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const reviews = [{ index: 1, level: 15 }];
  const fills = stageFillSignalPaths(rows, reviews, 4, 100, protocol, 0, [
    { id: "earliest", percent: 0, keepTrace: true },
    { id: "wait", percent: 50, signal: "blind", scope: "all", keepTrace: true }
  ]);
  const cases = [{ status: "matched", entries: [rows[1].date], mark: rows[4].date, stages: [15], fillSignalPaths: fills }];
  const x = auditStageCashYield({ fund: { rows, cases } }, ["wait"], 100, protocol).fund.rules.wait;
  assert.equal(x[0].weakestPercent, 0);
  assert.ok(x[6].weakestPercent > 0 && x[10].weakestPercent > x[6].weakestPercent);
  assert.equal(x[6].weakestWithOneRestoredPercent, 0);
  assert.throws(() => auditStageCashYield({ fund: { rows, cases } }, ["wait"], 90, protocol), /dated earliest ledger/);
});
