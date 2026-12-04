const test = require("node:test");
const assert = require("node:assert/strict");
const { slackTails, startSlackAudit } = require("../lib/top-up-month-end-slack");
const { earliestReceiptHeadroom } = require("../lib/top-up-month-end-queue-gate");

const lot = 10000, protocol = { reservePercent: 50 };
const plan = (caps, gross = caps) => caps.map((headroom, i) => ({
  i, deposit: i === 0, headroom, grossCents: gross[i], nav: 100 + i * 10, minOrderCents: 100
}));

test("Count the already-forced overnight amount as well as intentionally shifted cents", () => {
  const rows = plan([8000, 8000, 8000]);
  const arrivals = earliestReceiptHeadroom(rows, lot);
  const result = slackTails(arrivals, lot, 50, [3]);
  assert.deepEqual(result, { residualSignal: [7000], grossSignal: [7000], residualBlind: [7000], grossBlind: [7000] });
  assert.equal(slackTails(arrivals, lot, 50, [0]).residualSignal[0], 0);
  assert.equal(slackTails([{ ...arrivals[0], pendingBefore: 1 }], lot, 50, [3]).grossSignal[0], 0);
});

test("Unchanged capacity can change actual fills with exactly the same pair of purchase dates", () => {
  const rows = plan([8000, 8000, 8000]);
  const audit = startSlackAudit(1);
  for (let mask = 0; mask < 2; mask++) audit.add(mask, rows, lot, protocol, [3], earliestReceiptHeadroom(rows, lot));
  const result = audit.report().residualSignal;
  assert.equal(result.pathsWithChangedFills, 2);
  assert.equal(result.pathsWithNewFillDate, 0);
  assert.equal(result.pathsLosingAFillDate, 0);
  assert.equal(result.largestShiftCents, 5000);
  assert.equal(result.negativePaths, 2);
});

test("A wrong gross-capacity proxy can create a third fill without altering the first-day choice", () => {
  const rows = plan([4000, 7000, 10000], [8000, 7000, 10000]);
  const stable = plan([4000, 8000, 10000], [8000, 8000, 10000]);
  const at = (path) => slackTails(earliestReceiptHeadroom(path, lot), lot, 50, [2]).grossSignal;
  assert.deepEqual(at(rows), [8000]);
  assert.deepEqual(at(stable), [8000]);
  const audit = startSlackAudit(1);
  audit.add(0, rows, lot, protocol, [2], earliestReceiptHeadroom(rows, lot));
  audit.add(1, stable, lot, protocol, [2], earliestReceiptHeadroom(stable, lot));
  const result = audit.report();
  assert.equal(result.grossSignal.pathsWithNewFillDate, 1);
  assert.equal(result.grossSignal.fullyCoveredPaths, 2);
  assert.equal(result.residualSignal.pathsWithChangedFills, 0);
});
