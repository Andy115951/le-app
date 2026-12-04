const test = require("node:test");
const assert = require("node:assert/strict");
const { priceVariableReceipts, worstOneLateRelease, startVariableReceiptAudit } = require("../lib/top-up-variable-receipt-audit");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

const protocol = { reservePercent: 50, purchaseFeeBps: 19 };
const plan = (navs, starts, cap = 100000) => navs.map((nav, i) => ({
  i, date: `2026-01-0${i + 1}`, nav, deposit: starts.includes(i), headroom: cap
}));
function close(value, expected) {
  assert.ok(Math.abs(value - expected) < 1e-10, `${value} vs ${expected}`);
}

test("Uniform receipt sizes recover the existing full-queue result even with overlapping lots", () => {
  const rows = plan([100, 80, 50, 60, 70, 80], [0, 1], 4000);
  const lags = [2, 1];
  const control = priceSparseFriction(rows, 10000, protocol, lags);
  close(priceVariableReceipts(rows, [10000, 10000], protocol, lags).netPercent, control.netAt10BpsPercent);
});

test("Unequal receipt sizes split the right cents and apply cost only to moved fills", () => {
  const rows = plan([100, 200, 100, 50], [0, 2]);
  const result = priceVariableReceipts(rows, [10000, 20000], protocol, [1, 1]);
  assert.equal(result.baselineUnits, 300);
  close(result.netPercent, 25 - 75 * 10 / 10010);
  const skipped = priceVariableReceipts(rows, [30000, 0], protocol, [0, 5]);
  assert.equal(skipped.netPercent, 0);
});

test("A funding profile with insufficient settlement headroom is not silently scored", () => {
  const rows = plan([100, 80, 100, 120], [0, 3], 10000);
  const audit = startVariableReceiptAudit(["2026-01", "2026-02"], 10000, protocol);
  assert.throws(() => audit.report(), /subset/);
  for (let mask = 0; mask < 4; mask++) audit.add(mask, rows, [1, 0]);
  const stats = audit.report().byShiftPercent[100];
  assert.equal(stats.profiles, 2);
  assert.equal(stats.fullyCoveredProfiles, 1);
  assert.equal(stats.incompletePaths, 4);
  assert.equal(stats.weakestCoveredWeighted.largerReceipt, "2026-01");
  assert.throws(() => audit.add(1, rows, [1, 0]), /once/);
});

test("Only a funded, scheduled tail can be one opening late", () => {
  const rows = plan([100, 80, 120, 100, 90, 60], [0, 3]);
  const amounts = [5000, 15000], lags = [1, 1];
  const joint = worstOneLateRelease(rows, amounts, protocol, lags);
  assert.equal(joint.lateReceipt, 0);
  close(joint.netPercent, priceVariableReceipts(rows, amounts, protocol, [2, 1]).netPercent);
  close(joint.baselineUnits, priceVariableReceipts(rows, amounts, protocol, lags).baselineUnits);
  assert.deepEqual(worstOneLateRelease(rows, [0, 20000], protocol, lags),
    priceVariableReceipts(rows, [0, 20000], protocol, lags));
});

test("A failing late-release path does not remove its valid unperturbed comparison", () => {
  const rows = plan([100, 80, 100, 120], [0, 2]);
  const audit = startVariableReceiptAudit(["2026-01", "2026-02"], 10000, protocol, { includeLateRelease: true });
  const expected = priceSparseFriction(rows, 10000, protocol, [1, 1]).netAt10BpsPercent;
  audit.checkUniform(rows, [1, 1], expected, null);
  assert.throws(() => audit.checkUniform(rows, [1, 1], expected, expected), /original|existing/);
  for (let mask = 0; mask < 4; mask++) audit.add(mask, rows, [1, 1]);
  const stats = audit.report();
  assert.equal(stats.byShiftPercent[100].fullyCoveredProfiles, 2);
  assert.equal(stats.withOneLateRelease.byShiftPercent[100].fullyCoveredProfiles, 1);
  assert.equal(stats.withOneLateRelease.byShiftPercent[100].incompletePaths, 4);
});
