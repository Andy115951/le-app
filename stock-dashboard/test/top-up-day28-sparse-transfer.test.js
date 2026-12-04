const test = require("node:test");
const assert = require("node:assert/strict");
const { auditSparseTransfer } = require("../lib/top-up-day28-sparse-transfer");

const protocol = { ordinaryCents: 100, reservePercent: 50, purchaseFeeBps: 0 };
const rows = Array.from({ length: 147 }, (_, index) => {
  const date = new Date(Date.UTC(2024, 3, index + 2)).toISOString().slice(0, 10);
  return { date, index, nav: 1, grossCents: 200000, minOrderCents: 100, deposit: index === 0 || date.endsWith("-01") };
});

test("the matched panel excludes an incomplete first month without hiding its native wait", () => {
  const out = auditSparseTransfer({ rows, protocol, choose: ({ date }) => date === "2024-04-28" ? 1 : 0 });
  assert.deepEqual(out.months, ["2024-05", "2024-06", "2024-07"]);
  assert.equal(out.mark, "2024-08-25");
  assert.equal(out.byAccessOffset[0].matchedPaydays, 28);
  assert.equal(out.byAccessOffset[1].zeroWaitPaydays.length, 28);
  assert.deepEqual(out.nativeDay28.months, ["2024-04", ...out.months]);
  assert.deepEqual(out.nativeDay28.waitsOutsideCommonMonths, [{ date: "2024-04-28", lag: 1 }]);
});

test("a missed cutoff recomputes the signal on the shifted opportunity, not the nominal date", () => {
  const out = auditSparseTransfer({ rows, protocol, choose: ({ date }) => date === "2024-07-29" ? 1 : 0 });
  assert.deepEqual(out.byAccessOffset[0].lanes.at(-1).waits, []);
  assert.deepEqual(out.byAccessOffset[1].lanes.at(-1).waits, [{ date: "2024-07-29", lag: 1 }]);
  assert.equal(out.byAccessOffset[1].distinctWaitDates, 1);
  assert.throws(() => auditSparseTransfer({ rows, protocol, choose: () => -1 }), /eligible/);
});
