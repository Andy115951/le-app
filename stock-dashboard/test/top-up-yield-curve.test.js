const assert = require("node:assert/strict");
const test = require("node:test");
const { parseCurveCsv, curveMonths, buildYieldCurveStudy } = require("../lib/top-up-yield-curve");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const weekdays = (from, through) => {
  const days = [];
  for (let t = Date.parse(from); t <= Date.parse(through); t += 86400000) {
    const date = new Date(t);
    if (![0, 6].includes(date.getUTCDay())) days.push(date.toISOString().slice(0, 10));
  }
  return days;
};
const month = (m) => 2030 * 12 + m - 1;

test("daily curve CSV preserves missing observations rather than turning them into zero", () => {
  assert.deepEqual(parseCurveCsv("observation_date,T10Y3M\r\n2030-01-01,.\r\n2030-01-02,\r\n2030-01-03,-0.4\r\n"),
    [{ date: "2030-01-03", spread: -0.4 }]);
  assert.throws(() => parseCurveCsv("DATE,T10Y3M\n2030-01-01,\n2030-01-01,-0.4"), /duplicate/);
  assert.throws(() => parseCurveCsv("DATE,T10Y2Y\n2030-01-01,-0.4"), /T10Y3M CSV/);
});

test("only adequately observed calendar months qualify and an unknown month breaks a spell", () => {
  const days = weekdays("2030-01-01", "2030-04-30")
    .filter((date) => !date.startsWith("2030-03") || date.endsWith("-01"));
  const indexed = curveMonths(days.map((date) => ({ date, spread: -0.4 })));
  assert.equal(indexed.get(month(1)).spell, "2030-01");
  assert.equal(indexed.get(month(2)).spell, "2030-01");
  assert.equal(indexed.get(month(3)), undefined);
  assert.equal(indexed.get(month(4)).spell, "2030-04");
});

test("the same April lot can use only February, with January as the lag sensitivity", () => {
  const market = weekdays("2028-11-01", "2030-05-03").map((date, i) =>
    ({ date, adjustedClose: date < "2030-03-01" ? 100 : 65 + i / 100 }));
  const curve = weekdays("2030-01-01", "2030-04-30").map((date) =>
    ({ date, spread: date.startsWith("2030-02") ? -1 : 1 }));
  const options = { market, protocol, curve, from: "2030-04-01", through: "2030-05-03" };
  const result = buildYieldCurveStudy(options).paydays[1];
  assert.equal(result.main.all.scored, 1);
  assert.equal(result.main.all.triggeredLots, 1);
  assert.equal(result.main.all.bySpell[0].spell, "2030-02");
  const edges = result.main.all.meanEdgeVsEarliestPercent;
  assert.ok(edges.fixedWait < 0);
  assert.equal(edges.drawdownAndInversion, edges.fixedWait);
  assert.equal(result.extraMonthLag.all.triggeredLots, 0);
  assert.equal(result.extraMonthLag.all.meanEdgeVsEarliestPercent.drawdownAndInversion, 0);
  assert.ok(result.extraMonthLag.all.incrementalVsDrawdownOnlyPoints > 0);
  const withoutUnpublished = buildYieldCurveStudy({ ...options, curve: curve.filter(({ date }) => date < "2030-03-01") });
  assert.deepEqual(withoutUnpublished.paydays[1], result);
  const missing = buildYieldCurveStudy({ ...options, curve: curve.filter(({ date }) => !date.startsWith("2030-02")) });
  assert.equal(missing.paydays[1].main.all.missingCurve, 1);
  assert.equal(missing.paydays[1].main.all.meanEdgeVsEarliestPercent.drawdownOnly, null);
});
