const test = require("node:test");
const assert = require("node:assert/strict");
const { curveMonths } = require("../lib/top-up-yield-curve");
const { parseTreasuryParCurves, withBufferedCurveLevel, curveFiveDayPolicies } =
  require("../lib/top-up-treasury-curve-five-day");

const csv = (lines) => ["Date,1 Mo,3 Mo,10 Yr", ...lines].join("\n");

test("Treasury archive formats pair yields on the same date and exclude later observations", () => {
  const files = [csv(["1/7/20,1,2,4.5", "1/3/20,4,3,2", "1/2/20,1,,4"]),
    '\uFEFFdate,"10 yr","3 mo","1 mo"\r\n01/10/2020,3,0,2\r\n01/09/2020,.,1,2\r\n01/06/2020,5,2,1'];
  assert.deepEqual(parseTreasuryParCurves(files, "2020-01-09"), [
    { date: "2020-01-03", spread: -1 }, { date: "2020-01-06", spread: 3 }, { date: "2020-01-07", spread: 2.5 }
  ]);
});

test("Treasury archive loader rejects duplicate, malformed or missing paired inputs", () => {
  const one = csv(["2/3/20,1,4,2"]);
  assert.throws(() => parseTreasuryParCurves([one, one], "2020-02-05"), /Duplicate/);
  assert.throws(() => parseTreasuryParCurves([csv(["2/30/20,1,4,2"])], "2020-03-05"), /date/);
  assert.throws(() => parseTreasuryParCurves([csv(["2/3/20,1,,N/A"])], "2020-02-05"), /No paired/);
  assert.throws(() => parseTreasuryParCurves([csv(["2/3/20,1,3,unknown"])], "2020-02-05"), /Invalid Treasury/);
  assert.throws(() => parseTreasuryParCurves(["Date,2 Mo,10 Yr\n2/3/20,1,2"], "2020-02-05"), /3 Mo/);
});

function monthRows(prefix, spread, count = 15) {
  return Array.from({ length: 28 }, (_, i) => `${prefix}-${String(i + 1).padStart(2, "0")}`)
    .filter((date) => ![0, 6].includes(new Date(date).getUTCDay()))
    .slice(0, count).map((date) => ({ date, spread }));
}

test("Two- and three-month curve features are strictly buffered and reject incomplete months", () => {
  const known = curveMonths([
    ...monthRows("2019-12", 1), ...monthRows("2020-01", -2),
    ...monthRows("2020-02", -1, 14), ...monthRows("2020-03", 3)
  ]);
  const two = withBufferedCurveLevel(() => [8], known, 2);
  const three = withBufferedCurveLevel(() => [8], known, 3);
  assert.deepEqual(two({ date: "2020-02-03" }), [8, 1]);
  assert.deepEqual(two({ date: "2020-03-30" }), [8, -2]);
  assert.deepEqual(three({ date: "2020-03-30" }), [8, 1]);
  assert.throws(() => two({ date: "2020-04-28" }), /Missing complete buffered/);
  assert.throws(() => withBufferedCurveLevel(() => [], known, 1), /two- or three/);
});

test("The matched binary fits can differ by the buffered curve without consulting later months", () => {
  const samples = [-2, 0, 2].map((spread, i) => ({ date: `202${i + 1}-04-28`, x: [0], y: [0, spread] }));
  const train = samples.flatMap(({ date, y }) =>
    [1, 2].flatMap((m) => monthRows(`${date.slice(0, 4)}-0${m}`, y[1])));
  const testDate = { date: "2024-04-29", priceFeature: 0 };
  const history = [...train, ...monthRows("2024-01", 2), ...monthRows("2024-02", -2)];
  for (const recent of [-20, 20]) {
    const policies = curveFiveDayPolicies(samples, ({ priceFeature }) => [priceFeature],
      [...history, ...monthRows("2024-03", recent)]);
    assert.deepEqual(Object.fromEntries(Object.entries(policies).map(([key, pick]) => [key, pick(testDate)])), {
      fixedFive: 5, priceZero: 0, priceTenBps: 0, curveLag2Zero: 0, curveLag2TenBps: 0, curveLag3Zero: 5, curveLag3TenBps: 5
    });
  }
});
