const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSouthernPostDropHistory } = require("../lib/qdii-southern-post-drop-history");
const model = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

function capacityFixture() {
  const rows = [];
  for (let t = Date.UTC(2030, 0, 15); t <= Date.UTC(2032, 3, 30); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    rows.push({ date, deposit: date.endsWith("-01") || !rows.length, headroom: 8000, minOrderCents: 100,
      nav: date === "2030-11-02" ? 8 : 10, previousReturnPercent: date === "2030-11-01" ? -2 : 0 });
  }
  return rows;
}

test("repeated rolling wins share a single trigger and disappear when it is omitted", () => {
  const report = buildSouthernPostDropHistory({ capacity: capacityFixture(), from: "2030-01-15", model });
  const [year, twoYears, threeYears] = report.horizons;
  assert.equal(report.scope, "retrospective_reuse_not_forward_validation");
  assert.equal(year.windows[0].from, "2030-02-01");
  assert.equal(year.windows[0].markDate, "2031-01-28");
  assert.equal(year.windows[0].outcomes.earliest.principalCents, 12 * model.budgetCents);
  assert.equal(year.disjointWindows, 2);
  assert.equal(twoYears.supplemental, true);
  assert.equal(twoYears.disjointWindows, 1);
  assert.ok(twoYears.rollingVsEarliestPercent.positive > 1);
  assert.deepEqual(twoYears.uniqueTriggerDates, ["2030-11-01"]);
  assert.deepEqual(twoYears.singleTriggerOmissionVsEarliestPercent.range, [0, 0]);
  assert.equal(twoYears.positiveAfterEveryOmission, 0);
  assert.equal(threeYears.rollingVsEarliestPercent.mean, null);
  assert.ok(report.horizons.every(({ windows }) => windows.every((window) => !("review" in window))));
});

test("a missing final fill is excluded instead of scoring idle cash against a fully funded arm", () => {
  const capacity = capacityFixture().map((row) => ({ ...row, headroom: row.deposit ? model.budgetCents : 0 }));
  const { horizons: [year] } = buildSouthernPostDropHistory({ capacity, from: "2030-01-15", model });
  assert.ok(year.rollingWindows > 0);
  assert.equal(year.matchedWindows, 0);
  assert.equal(year.rollingVsFixedPercent.mean, null);
  assert.equal(year.windows[0].status, "unmatched_principal");
});
