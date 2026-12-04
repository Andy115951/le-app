const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpFamilyAudit, annualFamilyPanel, POLICIES, PAYDAYS } = require("../lib/top-up-family-audit");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

function pairFixture() {
  return Object.fromEntries(PAYDAYS.map((day, i) => [day, [2040, 2041].flatMap((year) =>
    Array.from({ length: 12 }, (_, j) => ({
      scheduledDate: `${year}-${String(j + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      date: j === 11 ? `${year + 1}-01-02` : null,
      edges: Object.fromEntries(POLICIES.map((key, n) => [key, i + n]))
    }))) ]));
}

test("annual vectors require all fixed schedules and attribute closed-day rollover to the scheduled month", () => {
  const schedules = pairFixture();
  const report = annualFamilyPanel(schedules, "2040-01-01", "2042-01-29");
  assert.equal(report.complete[0].year, 2040);
  assert.equal(Object.keys(report.complete[0].edges).length, 60);
  assert.equal(report.complete[0].edges["day28:highRsi"], 13);
  assert.equal(report.complete[0].edges["equalSchedules:highRsi"], 11);
  assert.equal(report.complete[1].year, 2041);
  schedules[14][4].edges = null;
  const gap = annualFamilyPanel(schedules, "2040-01-01", "2042-01-29");
  assert.deepEqual(gap.missing, [{ year: 2040, schedules: [14] }]);
  assert.deepEqual(gap.complete.map(({ year }) => year), [2041]);
});

test("replaying fixed schedules on a short history does not fabricate uncertainty intervals", () => {
  const market = Array.from({ length: 1200 }, (_, i) => ({
    date: new Date(Date.UTC(2028, 11, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i / 50
  })).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
  const nav = market.map(({ date }) => ({ date, nav: 1 }));
  const report = buildTopUpFamilyAudit({ protocol, market, nav, from: "2030-01-01", through: "2032-02-01" });
  assert.equal(report.status, "insufficient_history");
  assert.ok(report.pairedLotsBySchedule[1] >= 24);
  assert.deepEqual(report.bands, []);
  assert.equal(report.negativeEqualSchedulePoliciesAtBothLengths, null);
  assert.equal(report.policiesPositiveAcrossAllPaydaysAtBothLengths, null);
  assert.equal(report.recentMeansPercent["equalSchedules:highRsi"], 0);
});
