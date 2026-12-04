const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpBurstStudy } = require("../lib/top-up-burst-study");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const market = Array.from({ length: 370 * 5 }, (_, i) => ({
  date: new Date(Date.UTC(2029, 11, i + 1)).toISOString().slice(0, 10),
  adjustedClose: 100 * 1.0004 ** i
})).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
const input = { protocol, market, from: "2030-01-01", through: "2033-04-01" };

test("different funding schedules preserve total budget and compare only against their own timing baseline", () => {
  const study = buildTopUpBurstStudy(input);
  const [normal, tight] = study.caps;
  const window = normal.horizons[0].windows[0];
  const tightWindow = tight.horizons[0].windows[0];
  for (const [key, plan] of Object.entries(window.funding)) {
    assert.equal(plan.principal, 12 * protocol.budgetCents);
    assert.equal(plan.deposits.length, key.startsWith("lump") ? 4 : 12);
    assert.equal(plan.fullyInvested, true);
    assert.ok(plan.policies.fixed1.relativeValuePercent <= 1e-8);
    assert.equal(plan.policies.afterDrop.relativeValuePercent, 0);
  }
  assert.ok(window.funding.monthly.policies.fixed1.relativeValuePercent < 0);
  assert.equal(window.funding.lump0.policies.fixed1.relativeValuePercent, 0);
  assert.equal(window.mark, tightWindow.mark);
  assert.equal(tightWindow.funding.lump0.policies.fixed1.relativeValuePercent, 0);
  assert.equal(tightWindow.funding.lump0.policies.fixed1.meanExtraCashDays, 0);
  assert.equal(tightWindow.funding.lump0.policies.fixed1.sameFillsAsEarliest, true);
  assert.deepEqual(window.funding.lump0.deposits, window.funding.burst0.deposits.filter((_, i) => i % 3 === 0));
});

test("equal terminal value does not imply that the actual modeled fill sequence was equal", () => {
  const nav = market.map(({ date }) => ({ date, nav: 2 }));
  const { policies } = buildTopUpBurstStudy({ ...input, nav }).caps[0].horizons[0].windows[0].funding.monthly;
  assert.equal(policies.fixed1.relativeValuePercent, 0);
  assert.equal(policies.fixed1.sameFillsAsEarliest, false);
});

test("rolling starts overlap, but the disjoint count cannot reuse a valuation window", () => {
  const study = buildTopUpBurstStudy(input);
  const byYear = study.caps[0].horizons[0].schedules.lump30;
  assert.ok(byYear.disjoint.windows > 0 && byYear.disjoint.windows < byYear.rolling.windows);
  assert.throws(() => buildTopUpBurstStudy({ ...input, from: "2030-02-01" }), /quarter start/);
});
