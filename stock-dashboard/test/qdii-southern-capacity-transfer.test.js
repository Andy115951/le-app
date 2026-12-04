const test = require("node:test");
const assert = require("node:assert/strict");
const { commonValuationDays, stressFirstCutoff } = require("../lib/qdii-southern-capacity-transfer");

test("The two valuation bases share the same verified proxy opens and ordinary quota comes first", () => {
  const mk = (date, nav) => ({ date, nav, priorCloseDate: "2030-01-01", minOrderCents: 100, bucket: "drop" });
  const cathay = [mk("2030-01-02", 2), mk("2030-01-03", 3), mk("2030-01-04", 4)];
  const guangfa = [mk("2030-01-03", 10), mk("2030-01-04", 11)];
  const x = commonValuationDays({ cathay, guangfa }, { ordinaryCents: 160 }, 200);
  assert.deepEqual(x.cathay.map((d) => [d.date, d.headroom, d.nav]),
    [["2030-01-03", 40, 3], ["2030-01-04", 200, 4]]);
  assert.deepEqual(x.guangfa.map((d) => [d.date, d.headroom, d.nav]),
    [["2030-01-03", 40, 10], ["2030-01-04", 200, 11]]);
  assert.throws(() => commonValuationDays({ cathay, guangfa: [{ ...guangfa[0], bucket: "other" }] },
    { ordinaryCents: 160 }, 200), /same observable/);
});

test("The cutoff stress keeps full principal and disables another signal wait on a moved lot", () => {
  const rows = [1, 2, 2].map((nav, i) => ({
    date: "2030-01-0" + (i + 2), bucket: "drop", nav, headroom: 400, minOrderCents: 10, deposit: i === 0
  }));
  const result = stressFirstCutoff(rows, 400, { purchaseFeeBps: 0 }, 10);
  assert.equal(result.scenarios, 2);
  assert.equal(result.matched, 2);
  assert(result.onTime < -25);
  assert.deepEqual(result.worst, { missed: null, edge: result.onTime });
  assert.equal(stressFirstCutoff(rows.map((row, i) => ({ ...row, headroom: i === 0 ? 400 : 0 })),
    400, { purchaseFeeBps: 0 }, 10).worst, null);
});
