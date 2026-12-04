const test = require("node:test");
const assert = require("node:assert/strict");
const { neighboringLabelIndices, replayNoticeAccess } = require("../lib/top-up-day28-neighbor-labels");

const datedRows = (start, size) => Array.from({ length: size }, (_, i) => ({
  date: new Date(start + i * 86400000).toISOString().slice(0, 10), nav: i < 51 ? 1 : 2,
  grossCents: 20000, minOrderCents: 100
})).map((row) => ({ ...row, deposit: row.date.endsWith("-01") }));

test("only complete same-year triples enter either fit, without treating one day as two labels", () => {
  const rows = datedRows(Date.UTC(2023, 11, 29), 80);
  assert.deepEqual(neighboringLabelIndices([0, 2, 10, 31, 69], rows, 10),
    { centers: [10, 31], neighbors: [9, 10, 11, 30, 31, 32], omittedMonths: 3 });
  assert.throws(() => neighboringLabelIndices([10, 11], rows, 10), /distinct and strictly ordered/);
});

test("later access recomputes the wait but benchmarks the same number of mature deposits at the same mark", () => {
  const rows = datedRows(Date.UTC(2024, 0, 1), 115);
  const protocol = { ordinaryCents: 16000, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const input = { rows, protocol, trainingThrough: "2023-12-31", from: "2024-01-01", lots: [80000],
    policies: { model: ({ date }) => date === "2024-01-29" ? 22 : 0 } };
  const out = replayNoticeAccess(input);
  assert.deepEqual(out.months, ["2024-01", "2024-02"]);
  assert.equal(out.mark, rows.at(-1).date);
  assert.deepEqual(out.byMissedCutoff[0].model.waits, []);
  assert.equal(out.byMissedCutoff[0].model.byLot[80000].grossPercent, 0);
  assert.deepEqual(out.byMissedCutoff[1].model.waits, [{ date: "2024-01-29", lag: 22 }]);
  assert.ok(out.byMissedCutoff[1].model.byLot[80000].grossPercent < 0);
  assert.throws(() => replayNoticeAccess({ ...input, trainingThrough: input.from }), /Training must settle/);
});
