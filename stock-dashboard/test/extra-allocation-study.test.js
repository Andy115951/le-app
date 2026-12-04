const assert = require("node:assert/strict");
const test = require("node:test");
const { buildExtraAllocationStudy } = require("../lib/extra-allocation-study");

function fixture() {
  const market = Array.from({ length: 4590 }, (_, i) => ({
    date: new Date(Date.UTC(2029, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  const nav = market.map(({ date }) => ({ date, nav: 1 }));
  return {
    market, nav, fromYear: 2031, testYear: 2034, confirmationYear: 2037, through: market.at(-1).date,
    budgetCents: 1000, reservePercent: 50, waitSessions: 63
  };
}

test("rolling and non-overlapping windows have matched monthly cash flows and hard era boundaries", () => {
  const report = buildExtraAllocationStudy(fixture());
  assert.equal(report.disjoint.cohorts, 3);
  assert.equal(report.periods.test.disjoint.cohorts, 1);
  assert.equal(report.periods.confirmation.disjoint.cohorts, 1);
  assert.ok(report.rolling.cohorts > report.disjoint.cohorts);
  for (const cohort of report.cohorts) for (const p of Object.values(cohort.policies)) {
    assert.equal(p.contributions, 36_000);
    assert.equal(p.endingValueCents, 36_000);
    assert.equal(p.maxDrawdownPercent, 0);
    assert.equal(p.investedCents + p.endingCashCents, p.contributions);
    assert.equal(p.depositDays, 36);
  }
});

test("first 10% adds one review, while a monthly checkpoint can release reserves during a sustained drawdown", () => {
  const cfg = fixture();
  for (const row of cfg.market) if (row.date >= "2031-01-08" && row.date < "2031-03-18") row.adjustedClose = 89;
  const { policies } = buildExtraAllocationStudy(cfg).cohorts[0];
  assert.equal(policies.review15And20.reviewDays, 0);
  assert.equal(policies.review10To20.reviewDays, 1);
  assert.equal(policies.review10To20.releasedAtReviews, 500);
  assert.equal(policies.monthly10.reviewDays, 2);
  assert.equal(policies.monthly10.releasedAtReviews, 1500);
});

test("a gap through all levels collapses into a single release at the next dealing date", () => {
  const cfg = fixture();
  cfg.market.find((row) => row.date === "2031-02-04").adjustedClose = 79;
  cfg.dealing = { calendarMode: "jointNavProxy", capMode: "unlimited", closedDates: ["2031-02-05"] };
  const report = buildExtraAllocationStudy(cfg);
  const { policies } = report.cohorts[0];
  assert.equal(policies.review15And20.reviewDays, 1);
  assert.equal(policies.review10To20.reviewDays, 1);
  assert.equal(policies.review15And20.releasedAtReviews, 1000);
  // NAV moves before the first eligible China order should not benefit a signal-triggered release.
  cfg.nav.find((row) => row.date === "2031-02-05").nav = 1.1;
  assert.equal(buildExtraAllocationStudy(cfg).cohorts[0].policies.review15And20.endingValueCents,
    policies.review15And20.endingValueCents);
});

test("known ordinary orders and daily caps can leave identical long queues for every policy", () => {
  const cfg = fixture();
  cfg.budgetCents = 10_000;
  cfg.dealing = { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 100,
    ordinaryCentsByDate: { "2031-01-01": 100 } };
  const { policies } = buildExtraAllocationStudy(cfg).cohorts[0];
  for (const p of Object.values(policies)) {
    assert.equal(p.investedCents, policies.arrival.investedCents);
    assert.ok(p.endingCashCents > 0);
  }
  cfg.dealing.capMode = "periods";
  delete cfg.dealing.limitCents;
  const unknown = buildExtraAllocationStudy(cfg);
  assert.equal(unknown.rolling.cohorts, 0);
  assert.equal(unknown.cohorts[0].status, "unknown_quota");
});

test("time-weighted drawdown does not treat regular funding as profit or mask a falling NAV", () => {
  const cfg = fixture();
  for (const row of cfg.nav) if (row.date >= "2031-02-01") row.nav = 0.7;
  const flatCash = buildExtraAllocationStudy({ ...cfg, reservePercent: 100 }).cohorts[0];
  assert.ok(Math.abs(flatCash.policies.arrival.maxDrawdownPercent + 30) < 1e-6);
  assert.ok(Math.abs(flatCash.policies.calendarReserve.maxDrawdownPercent) < 1e-6);
  const fee = buildExtraAllocationStudy({ ...fixture(), purchaseFeeBps: 100 }).cohorts[0].policies.arrival;
  assert.ok(Math.abs(fee.gainOverContributionsPercent + 0.990099) < 1e-6);
});
