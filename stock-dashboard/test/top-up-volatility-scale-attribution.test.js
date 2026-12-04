const test = require("node:test");
const assert = require("node:assert/strict");
const { attributionPath, auditVolatilityScaleAttribution } = require("../lib/top-up-volatility-scale-attribution");

const funds = ["cathay", "guangfa", "dacheng"];
const policyNames = ["directTenBps", "scaledDirectTenBps"];

test("the three differences telescope and do not infer gains for incomplete paths", () => {
  const { differencesPoints } = attributionPath(0.2, -0.1, -0.09, -0.3);
  const { laterCohortAndDealingCalendar, replaceFundValuation, useAnnouncedCap, total } = differencesPoints;
  assert.ok(laterCohortAndDealingCalendar < 0 && replaceFundValuation > 0 && useAnnouncedCap < 0);
  assert.ok(Math.abs(laterCohortAndDealingCalendar + replaceFundValuation + useAnnouncedCap - total) < 1e-12);
  assert.equal(attributionPath(0.2, null, -0.09, -0.3), null);
});

test("replay the same decisions and maturities when fund prices and public cap differ", () => {
  const rows = Array.from({ length: 111 }, (_, i) => {
    const date = new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10);
    return { date, index: i, nav: 100 + (i % 11), grossCents: 30000, minOrderCents: 100, deposit: date.endsWith("-01") };
  });
  const overlappingNavs = Object.fromEntries(funds.map((fund, n) => [fund,
    rows.map(({ date, nav }) => ({ date, nav: nav * (n + 1) }))]));
  const earlierHoldout = Object.fromEntries(policyNames.map((key) => [key, { months: ["2020-01"],
    byMissedCutoff: Object.fromEntries([0, 1].map((offset) => [offset, { waits: [], funds: Object.fromEntries(funds
      .map((fund) => [fund, { netAt10BpsPercent: -0.1 }])) }])) }]));
  const policies = { directTenBps: () => 0, scaledDirectTenBps: () => 5 };
  const input = { rows, overlappingNavs, policies, earlierHoldout, trainingThrough: "2019-12-31",
    protocol: { waitSessions: 22, reservePercent: 50, ordinaryCents: 16000, purchaseFeeBps: 0 } };
  const report = auditVolatilityScaleAttribution(input);
  assert.equal(report.modeledOpeningDays, rows.length);
  assert.deepEqual(report.months, ["2024-01", "2024-02"]);
  for (const result of Object.values(report.byMissedCutoff)) {
    assert.equal(result.directTenBps.laterWaits, 0);
    assert.equal(result.scaledDirectTenBps.laterWaits, report.months.length);
    for (const fund of funds) {
      assert.equal(result.directTenBps.funds[fund].laterSouthernAnnounced, 0);
      assert.ok(Math.abs(result.scaledDirectTenBps.funds[fund].differencesPoints.replaceFundValuation) < 1e-12);
    }
  }
  assert.throws(() => auditVolatilityScaleAttribution({ ...input, overlappingNavs: { ...overlappingNavs,
    guangfa: overlappingNavs.guangfa.filter((_, i) => i !== 40) } }), /Missing a Southern dealing date in guangfa/);
  assert.throws(() => auditVolatilityScaleAttribution({ ...input, policies: { ...policies,
    scaledDirectTenBps: ({ nav }) => nav < 200 ? 5 : 0 } }), /cannot change these cutoff-time choices/);
});
