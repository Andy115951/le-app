const assert = require("node:assert/strict");
const test = require("node:test");
const { delayProfileInput, profileScenarios, profileCeiling } = require("../lib/top-up-release-delay-profile");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const rows = Array.from({ length: 12 }, (_, i) => ({ date: `2030-04-${String(i + 1).padStart(2, "0")}`,
  index: i, nav: i === 1 ? 0.8 : 1, headroom: 8000, minOrderCents: 1 }));
const emulated = (entries = [rows[0].date], stages = [15]) => ({
  episode: rows[0].date, entries, stages, status: "matched", mark: rows.at(-1).date
});

test("same cents, cash date and nonbinding queue support the linear payoff and miss fallback", () => {
  const { sample } = delayProfileInput({ sample: { rows, cases: [emulated()] } }, 4000, protocol);
  const paths = profileScenarios("sample", sample, { maxMisses: 1, restore: false, basis: "zeroCost" });
  assert.equal(paths[0].normalized[0]["1"], 25);
  assert.equal(paths[1].normalized[0]["1"], 0);
  assert.deepEqual(paths[1].missedDates, [rows[0].date]);
  const exact = profileScenarios("sample", sample, { maxMisses: 0, restore: false, basis: "tenBps" });
  assert.ok(exact[0].normalized[0]["1"] < 25);
});

test("combined tranches that may collide cannot enter the nonbinding-capacity solver", () => {
  const limited = rows.map((row) => ({ ...row, headroom: 4000 }));
  assert.throws(() => delayProfileInput({ sample: { rows: limited,
    cases: [emulated([rows[0].date, rows[2].date], [15, 20])] } }, 4000, protocol), /queue or late horizon can bind/);
});

test("two stage budgets can certify an advantage that a shared schedule cannot attain", () => {
  const stage = (one, two) => ({ earliest: 0, 1: one, 2: two, 3: -3, 4: -3, 5: -3 });
  const normalized = [
    { cohort: "test1", normalized: [stage(2, -2), stage(-2, 2)] },
    { cohort: "test2", normalized: [stage(1, -1), stage(-1, 1)] }
  ];
  assert.equal(profileCeiling(normalized, false).upperPercent, 0);
  const separate = profileCeiling(normalized, true);
  assert.deepEqual(separate.weights, [{ 1: 1 }, { 2: 1 }]);
  assert.equal(separate.achievedPercent, 2);
  assert.equal(separate.upperPercent, 2);
});
