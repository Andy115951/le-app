const test = require("node:test");
const assert = require("node:assert/strict");
const { studyQdiiShallowAlertTransfer } = require("../lib/qdii-shallow-alert-transfer");

function options(prices, { closed = [], caps = 1000, constantNav = false } = {}) {
  const market = prices.map((adjustedClose, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose
  }));
  const rows = market.flatMap(({ date, adjustedClose }, i) => i && !closed.includes(i) ? [{
    date, nav: constantNav ? 1 : adjustedClose / 100, priorCloseDate: market[i - 1].date,
    grossCents: caps, minOrderCents: 10, deposit: i === 1
  }] : []);
  return { market, rows, from: market[0].date, capacityMode: "announced", lotSizes: [800],
    protocol: { reservePercent: 50, waitSessions: 22, ordinaryCents: 0, purchaseFeeBps: 0 } };
}
const flat = Array(32).fill(85);

test("Strict prior-close execution and same-fill repricing can separate NAV and index effects", () => {
  const result = studyQdiiShallowAlertTransfer(options([100, 92.5, 92, 90, 85, ...flat], { constantNav: true })).lots[800];
  const [event] = result.events;
  assert.equal(event.releaseLag, 2);
  const edge = 50 * (92 / 85 / 1.001 - 1);
  assert.ok(Math.abs(event.indexNativeEdgePercent - edge) < 1e-8);
  assert.ok(Math.abs(event.outcomes.announced.indexOnFundCalendarEdgePercent - edge) < 1e-8);
  assert.ok(Math.abs(event.outcomes.announced.navEdgePercent - 50 * (1 / 1.001 - 1)) < 1e-8);
  assert.equal(result.summary.announced.controls.sameDelayMix.versusReference.meanEdgePercent, 0);
});

test("If both alerts are already known by the first modeled opening, no voluntary delay or cost is added", () => {
  const input = options([100, 92.5, 91, 89, ...flat], { closed: [2, 3] });
  const [event] = studyQdiiShallowAlertTransfer(input).lots[800].events;
  assert.equal(event.releaseLag, 0);
  assert.equal(event.outcomes.announced.changedFills, false);
  assert.equal(event.outcomes.announced.navEdgePercent, 0);
});

test("Unmatched principal never scores and an ahead-of-calendar prior close is rejected", () => {
  const input = options([100, 92.5, 92, 90, ...flat], { caps: 20 });
  const result = studyQdiiShallowAlertTransfer(input).lots[800];
  assert.equal(result.completedWindows, 1);
  assert.equal(result.pairedAcrossCapacity, 0);
  assert.equal(result.summary.uncapped.fundNav.meanEdgePercent, null);
  input.rows[0].priorCloseDate = input.rows[0].date;
  assert.throws(() => studyQdiiShallowAlertTransfer(input), /exact preceding/);
});

test("A missed entry moves both arms, rechecks the signal, and does not create an artificial delayed tail", () => {
  const input = options([100, 92.5, 90, 89, 83, ...flat]);
  const lot = studyQdiiShallowAlertTransfer({ ...input, includeCutoffs: true }).lots[800];
  const [event] = lot.events;
  const { onTime, entryLate, tailLate, bothLate } = event.cutoffPaths.announced;
  assert.equal(event.releaseLag, 1);
  assert.equal(onTime.releaseDate, input.market[3].date);
  assert.equal(tailLate.releaseDate, input.market[4].date);
  assert.equal(entryLate.entryDate, input.market[3].date);
  assert.equal(entryLate.releaseLag, 0);
  assert.equal(entryLate.navEdgePercent, 0);
  assert.deepEqual(entryLate, bothLate);
  assert.equal(event.markDate, input.market[29].date);
  const summary = lot.summary.announced.cutoffStress;
  assert.equal(summary.worstOneAlertAnyMissPercent,
    Math.min(...Object.values(summary.paths).map(({ meanEdgePercent }) => meanEdgePercent)));
});

test("An unsettled stressed path does not alter the old result or get scored as a tie", () => {
  const input = options([100, 92.5, ...Array(34).fill(91)], { caps: 71 });
  const lot = studyQdiiShallowAlertTransfer({ ...input, includeCutoffs: true }).lots[800];
  assert.equal(lot.pairedAcrossCapacity, 1);
  assert.equal(lot.events[0].cutoffPaths.announced.tailLate, null);
  const summary = lot.summary.announced.cutoffStress;
  assert.equal(summary.unmatchedAnyPath, 1);
  assert.equal(summary.paths.onTime.matched, 0);
  assert.equal(summary.worstOneAlertAnyMissPercent, null);
});
