const test = require("node:test");
const assert = require("node:assert/strict");
const { priorOnlyFeatures, chooseHistoricalReserves } = require("../lib/qdii-shallow-alert-signals");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);

test("Alert features use the prior exact VXN session with no accidental latest-day or future value", () => {
  const market = Array.from({ length: 540 }, (_, i) => ({ date: day(i), adjustedClose: i === 520 ? 90 : 100 + i / 100 }));
  const vol = market.map(({ date }, i) => ({ date, value: i >= 519 ? 40 : 15 }));
  const before = priorOnlyFeatures(market.slice(0, 521), vol.slice(0, 520))(day(520));
  const after = priorOnlyFeatures(market, vol.map((row, i) => i >= 520 ? { ...row, value: 1 } : row))(day(520));
  assert.deepEqual(before, after);
  assert.deepEqual(after, { priceRank: 0, vxnRank: 100, vxnDay: day(519), rapid: true, highVxn: true });
  assert.equal(priorOnlyFeatures(market, vol.filter(({ date }) => date !== day(519)))(day(520)), null);
  assert.equal(priorOnlyFeatures(market, vol.slice(90))(day(520)), null);
});

function window(i, highVxn, edge, available = day(i + 4), rapid = true) {
  return { alert: day(i), markDate: day(i + 2), availableDate: available, features: { rapid, highVxn },
    edges: { constant200: Array.from({ length: 101 }, (_, n) => Array(6).fill(n === 75 ? edge : 0)) } };
}

test("VXN can change the action but only with enough settled prior blocks", () => {
  const old = [window(1, true, 1), window(6, true, 1), window(11, true, 1),
    window(16, false, -3), window(21, false, -3), window(26, false, -3)];
  const target = { alert: day(50), features: { rapid: true, highVxn: true } };
  const base = chooseHistoricalReserves(old, target, "constant200");
  assert.deepEqual(base, { pastFixed: { reserve: 0, blocks: 6, fit: "all" },
    priceOnly: { reserve: 0, blocks: 6, fit: "price" }, priceVxn: { reserve: 75, blocks: 3, fit: "price_and_vxn" } });
  const future = [window(42, true, -50, null), window(46, true, -50, day(50)), window(54, true, -50)];
  assert.deepEqual(chooseHistoricalReserves([...old, ...future], target, "constant200"), base);
  const fallback = chooseHistoricalReserves(old.slice(1), target, "constant200");
  assert.deepEqual(fallback.priceOnly, fallback.priceVxn);
});

test("All tested arrival offsets matter and overlapping alerts do not qualify as three blocks", () => {
  const old = [window(1, true, 1), window(6, true, 1), window(11, true, 1)];
  const target = { alert: day(50), features: { rapid: true, highVxn: true } };
  old[0].edges.constant200[75][5] = -5;
  assert.equal(chooseHistoricalReserves(old, target, "constant200").priceVxn.reserve, 0);
  old[0].markDate = day(8);
  old[0].availableDate = day(10);
  assert.equal(chooseHistoricalReserves(old, target, "constant200"), null);
});
