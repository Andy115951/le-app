const assert = require("node:assert/strict");
const test = require("node:test");
const { annualLotPanel, buildTopUpAnnualAudit, FAMILIES } = require("../lib/top-up-annual-audit");
const { jointBands } = require("../lib/top-up-edge-audit");

function fixture() {
  const market = [];
  for (let t = Date.UTC(2028, 0, 1); t <= Date.UTC(2038, 0, 31); t += 86400000) {
    const d = new Date(t);
    if (![0, 6].includes(d.getUTCDay())) market.push({ date: d.toISOString().slice(0, 10), adjustedClose: 100 + market.length / 100 });
  }
  return { config: { fromYear: 2030, testYear: 2033, confirmationYear: 2036, through: market.at(-1).date }, market,
    gross: market.map((row, i) => ({ ...row, adjustedClose: row.adjustedClose + i / 1000 })) };
}

test("a single annual opportunity is funded once; incomplete final years are not treated as complete panels", () => {
  const { config, market } = fixture();
  const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const { complete, missing } = annualLotPanel(config, market, nav);
  assert.equal(FAMILIES.length, 96);
  assert.equal(complete[0].dates.length, 12);
  assert.equal(Object.keys(complete[0].edges).length, 96);
  assert.deepEqual(missing, [2037]);
  assert.ok(complete[0].edges["2/22/review10To20"] < 0);
  assert.equal(complete[0].edges["2/22/review10To20"], complete[0].edges["2/22/calendarReserve"]);
});

test("two price bases keep the same funding dates and withhold inference if there are insufficient complete years", () => {
  const report = buildTopUpAnnualAudit(fixture());
  const { market, gross } = report.bases;
  assert.deepEqual(market.annualLots, gross.annualLots);
  assert.deepEqual(market.bands, []);
  assert.equal(market.positiveAfterBothFamilyBands, null);
  assert.ok(market.february.wholePortfolio[0].windows > 0);
});

test("custom family bands preserve paired differences rather than sampling each strategy separately", () => {
  const years = Array.from({ length: 12 }, (_, i) =>
    ({ year: 2030 + i, edges: { a: 3 + (i % 3), b: 13 + (i % 3) } }));
  const out = jointBands(years, 1, ["a", "b"]);
  assert.equal(out.policies.b.meanEdgePercent - out.policies.a.meanEdgePercent, 10);
  const [a, b] = [out.policies.a, out.policies.b].map(({ simultaneousBandPercent }) => simultaneousBandPercent);
  assert.ok(Math.abs(b[0] - a[0] - 10) < 1e-9);
  assert.ok(Math.abs(b[1] - a[1] - 10) < 1e-9);
  assert.throws(() => jointBands(years, 1, ["a", "a"]), /complete annual panel/);
});
