const test = require("node:test");
const assert = require("node:assert/strict");
const { replayCapacityLabelTransfer } = require("../lib/top-up-capacity-label-transfer");
const { firstActionableDay, postponeFromChoice } = require("../lib/top-up-actionable-payoffs");

const nav = Array.from({ length: 120 }, (_, i) => ({
  date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), nav: i < 52 ? 1 : 2
}));
const input = { cathay: nav, guangfa: nav, dacheng: nav.filter(({ date }) => date !== "2024-01-28"),
  from: nav[0].date, through: nav.at(-1).date, trainingThrough: "2023-12-31",
  protocol: { ordinaryCents: 16000, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 } };

test("a missed cutoff is priced on the shifted common calendar with the same mature funding months", () => {
  const result = replayCapacityLabelTransfer({ ...input, choose: (date) => date === "2024-01-30" ? 22 : 0 });
  assert.deepEqual(result.months, ["2024-01", "2024-02", "2024-03"]);
  assert.equal(result.mark, "2024-04-25");
  assert.deepEqual(result.byMissedCutoff[0].waits, []);
  assert.deepEqual(result.byMissedCutoff[1].waits, [{ date: "2024-01-30", lag: 22 }]);
  for (const [fund, { grossPercent, netAt10BpsPercent, netAt10BpsWithoutBestWaitPercent }] of
    Object.entries(result.byMissedCutoff[1].funds)) {
    assert.equal(result.byMissedCutoff[0].funds[fund].grossPercent, 0);
    assert.ok(grossPercent < 0 && netAt10BpsPercent < grossPercent);
    assert.equal(netAt10BpsWithoutBestWaitPercent, 0);
  }
});

test("holdout dates must be separate from training and settle before the common cutoff", () => {
  const choose = () => 0;
  assert.throws(() => replayCapacityLabelTransfer({ ...input, choose, trainingThrough: input.from }), /settled training/);
  assert.throws(() => replayCapacityLabelTransfer({ ...input, choose, through: "2024-02-01" }), /mature holdout months/);
});

test("re-deciding at a different quota changes actual release dates without changing funded months or mark", () => {
  const addMinimum = (rows) => rows.map((row) => ({ ...row, minOrderCents: 100 }));
  const run = (grossCapCents) => replayCapacityLabelTransfer({ ...input, grossCapCents,
    cathay: addMinimum(input.cathay), guangfa: addMinimum(input.guangfa), dacheng: addMinimum(input.dacheng),
    choose: (_, capacity, i) => postponeFromChoice(firstActionableDay(capacity.slice(i), 80000, input.protocol), 1) });
  const [tight, medium, open] = [20000, 40000, 100000].map(run);
  for (const [result, wait] of [[tight, 3], [medium, 2], [open, 1]]) {
    assert.deepEqual(result.months, tight.months);
    assert.equal(result.mark, tight.mark);
    assert.equal(result.byMissedCutoff[0].waits[0].lag, wait);
    assert.equal(result.byMissedCutoff[1].waits[0].lag, wait);
    assert.equal(result.byMissedCutoff[0].waits[0].date, tight.byMissedCutoff[0].waits[0].date);
  }
});
