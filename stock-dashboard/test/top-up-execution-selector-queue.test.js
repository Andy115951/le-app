const assert = require("node:assert/strict");
const test = require("node:test");
const { replayExecutionSelectorQueue } = require("../lib/top-up-execution-selector-queue");

const protocol = { waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0 };
const rows = Array.from({ length: 105 }, (_, index) => ({
  index, date: new Date(Date.UTC(2030, 0, index + 1)).toISOString().slice(0, 10),
  nav: 200 - index, headroom: 400, minOrderCents: 100
}));
const decisions = ["01", "02"].map((month, i) => ({ month: `2030-${month}`, cutoff: `2030-${month}-01`,
  lastTrainingReady: i ? "2030-01-03" : "2029-12-03", naive: { policy: "dropAtArrival" }, guarded: { policy: "earliest" } }));
const panels = { 400: rows.map(({ date }) => ({ date, lags: { dropAtArrival: 1 } })) };
const study = (selected = decisions, data = rows, prices = panels) => replayExecutionSelectorQueue({
  rows: data, selector: { bySize: { 400: { decisions: selected } } }, panels: prices, protocol
}).bySize[400];

test("three calendar schedules carry identical principal to a common mark with frozen month-level choices", () => {
  const result = study();
  assert.equal(result.status, "scored");
  assert.equal(result.months, 2);
  assert.equal(result.mark, "2030-03-22");
  for (const [day, schedule] of Object.entries(result.paydays)) {
    assert.deepEqual(schedule.deposits, decisions.map(({ month }) => `${month}-${day.padStart(2, "0")}`));
    assert.equal(schedule.principalCents, 800);
    assert.equal(schedule.earliestInvestedCents, 800);
    assert.equal(schedule.modes.naive.investedCents, 800);
    assert.equal(schedule.modes.naive.changedFillDaysVsEarliest, 4);
    assert.ok(schedule.modes.naive.terminalEdgePercent > 0);
    assert.equal(schedule.modes.naive.queueVsIsolationChangedFillDays, 0);
    assert.ok(Math.abs(schedule.modes.naive.terminalEdgePercent - schedule.modes.naive.isolatedTerminalEdgePercent) < 1e-10);
    assert.equal(schedule.modes.guarded.terminalEdgePercent, 0);
  }
});

test("canceling a wait changes only timing, retaining cash and the common mark", () => {
  const { paydays, mark } = study(decisions.slice(0, 1));
  assert.equal(mark, "2030-02-22");
  assert.equal(paydays[28].principalCents, 400);
  assert.equal(paydays[28].modes.naive.requestedWaits, 1);
  assert.deepEqual(paydays[28].modes.naive.worstSingleWaitReversion, { depositDate: "2030-01-28", afterRevertEdgePercent: 0 });
});

test("reject missing release prices and choices that used outcomes unavailable at their cutoff", () => {
  assert.throws(() => study(decisions, rows, { 400: [] }), /priced release/);
  const sameDay = [{ ...decisions[0], lastTrainingReady: decisions[0].cutoff }, decisions[1]];
  assert.throws(() => study(sameDay), /completed prior outcomes/);
  const changed = rows.map((row) => ({ ...row, headroom: 0 }));
  const blocked = study(decisions, changed);
  assert.equal(blocked.status, "incomplete_deployment");
  assert.equal(blocked.paydays[1].modes.naive.terminalEdgePercent, null);
  assert.equal(study([]).status, "no_matched_selector_months");
});

test("an unsettled lot must share the next open capacity with the following month's lot", () => {
  const delayed = rows.map((row) => row.date >= "2030-01-28" && row.date < "2030-02-28" ? { ...row, headroom: 0 } : row);
  const { fullyMatched, modes, principalCents } = study(decisions, delayed).paydays[28];
  assert.equal(fullyMatched, true);
  assert.equal(modes.naive.investedCents, principalCents);
  assert.ok(modes.naive.queueVsIsolationChangedFillDays > 0);
  assert.notEqual(modes.naive.terminalEdgePercent, modes.naive.isolatedTerminalEdgePercent);
});
