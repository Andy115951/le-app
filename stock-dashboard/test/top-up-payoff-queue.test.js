const assert = require("node:assert/strict");
const test = require("node:test");
const { matureQueuePlans, replayPayoffQueue } = require("../lib/top-up-payoff-queue");

const protocol = { waitSessions: 22, reservePercent: 50, ordinaryCents: 1600, purchaseFeeBps: 0 };
const days = Array.from({ length: 105 }, (_, index) => ({
  index, date: new Date(Date.UTC(2030, 0, index + 1)).toISOString().slice(0, 10),
  nav: 100 + index, headroom: 400, grossCents: index % 31 === 0 ? 2000 : 400, minOrderCents: 100
}));

test("monthly schedules share one mark, and a month without sufficient maturity is excluded for every funding date", () => {
  const months = matureQueuePlans(days, "2030-01-01", 22);
  assert.deepEqual(months.map(({ start, markIndex }) => [start, days[markIndex].date]), [
    ["2030-01-01", "2030-02-22"], ["2030-02-01", "2030-03-22"]
  ]);
  assert.deepEqual(months[0].deposits.map(({ date }) => date), ["2030-01-01", "2030-01-14", "2030-01-28"]);
  assert.throws(() => matureQueuePlans(days.slice(1), "2030-01-01", 22), /continuous ordered/);
});

test("shared funded paths price the same principal, and portfolio dilution does not change the sign", () => {
  const args = { rows: days, from: "2030-01-01", protocol, sizes: [400],
    challengers: { model: () => 1 }, direction: () => 0 };
  const full = replayPayoffQueue(args).outcomes[0].full;
  assert.equal(full.fullyMatched, true);
  const { earliest, model } = full.paydays[14].dated;
  assert.equal(earliest.edgePercent, 0);
  assert.equal(model.waits, 2);
  assert.equal(model.fillDaysDifferentFromEarliest, 4);
  assert.equal(model.queueVsIsolationChangedDays, 0);
  assert.ok(model.edgePercent < 0);
  assert.ok(model.wholeEdgeBps < 0 && model.wholeEdgeBps > model.edgePercent * 100);
  const blocked = replayPayoffQueue({ ...args, rows: days.map((row) => ({ ...row, headroom: 0 })) }).outcomes[0].full;
  assert.equal(blocked.fullyMatched, false);
  assert.equal(blocked.paydays[14].dated.model.edgePercent, null);
  assert.equal(blocked.paydays[14].unlimitedExtra.model.edgePercent, null);
});

test("the same release dates can move different fractions without changing the amount funded", () => {
  const args = { rows: days, from: "2030-01-01", protocol, sizes: [400],
    challengers: { model: () => 1 }, direction: () => 0 };
  const normal = replayPayoffQueue(args).outcomes[0].full;
  const sweep = replayPayoffQueue({ ...args, includeTailSensitivity: true });
  assert.deepEqual(sweep.tailPercentages, [0, 25, 50, 75, 100]);
  const { tailSensitivity, ...unchanged } = sweep.outcomes[0].full;
  assert.deepEqual(unchanged, normal);
  assert.equal(tailSensitivity.fullyMatched, true);
  const edge = (percent) => tailSensitivity.byPercent[percent][14].dated.model;
  assert.equal(edge(50), normal.paydays[14].dated.model.edgePercent);
  for (const percent of [25, 75, 100]) assert.ok(Math.abs(edge(percent) - edge(50) * percent / 50) < 1e-8);
  const blockedRows = days.map((row) => ({ ...row, headroom: 0 }));
  const blocked = replayPayoffQueue({ ...args, rows: blockedRows, includeTailSensitivity: true }).outcomes[0].full.tailSensitivity;
  assert.equal(blocked.fullyMatched, false);
  assert.equal(blocked.byPercent[100][14].unlimitedExtra.model, null);
});

test("cancel-one audit removes only one defensive wait without dropping its funding or changing the mark", () => {
  const rows = days.map((row) => ({ ...row, nav: row.date === "2030-02-15" ? 50 :
    row.date === "2030-01-15" ? days[13].nav : row.nav }));
  const args = { rows, from: "2030-01-01", protocol, sizes: [400],
    challengers: { model: ([row]) => row.date.endsWith("-14") ? 1 : 0 }, direction: () => 0 };
  const normal = replayPayoffQueue(args).outcomes[0].full;
  const { cancelOneDated, ...base } = replayPayoffQueue({ ...args, includeCancelOne: true }).outcomes[0].full;
  assert.deepEqual(base, normal);
  assert.ok(base.paydays[14].dated.model.edgePercent > 0);
  assert.deepEqual(cancelOneDated[14].model, {
    waits: [{ date: "2030-01-14", lag: 1 }, { date: "2030-02-14", lag: 1 }],
    testedWaits: 2, matched: 2, worstCanceledDate: "2030-02-14", edgeWithoutBestWaitPercent: 0
  });
  assert.equal(cancelOneDated[1].model.edgeWithoutBestWaitPercent, null);
});
