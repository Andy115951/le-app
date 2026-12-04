const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildStressLabels, fitStressYears, stressChoices } = require("../lib/top-up-five-day-stress-train");

const x = { price: [0, 0, 0, 0], withRelative: [0, 0, 0, 0, 0, 0] };

test("stress labels charge the matched moved fills and use the same outage for both arms", () => {
  const rows = [2, 1, 2, 2, 2, 2, 2, 2, 2].map((nav, index) => ({ index, nav, headroom: 1000,
    date: `2024-01-${String(index + 1).padStart(2, "0")}` }));
  const input = { rows, months: [{ deposits: [rows[0]], markIndex: 6 }], features: new Map([[rows[0].date, x]]),
    budgetCents: 1000, protocol: { reservePercent: 50, purchaseFeeBps: 0 } };
  const [lot] = buildStressLabels(input);
  const { labels: { normal, balanced, worst }, usableOn } = lot;
  assert.equal(usableOn, rows[8].date);
  assert.deepEqual([normal[0], balanced[0], worst[0]], [0, 0, 0]);
  assert.ok(Math.abs(normal[1] - (50 - 100 * 10 / 10010)) < 1e-8);
  assert.ok(Math.abs(worst[1] + 50 * 10 / 10010) < 1e-8);
  assert.equal(balanced[1], (normal[1] + worst[1]) / 2);
  assert.deepEqual(buildStressLabels({ ...input, rows: rows.slice(0, 8) }), []);
});

test("all labels share the same five-year fitting cutoff and later settlements cannot move choices", () => {
  const lot = (year, usableOn, shift) => ({ date: `${year}-01-01`, usableOn, features: x,
    labels: { normal: [0, 1 + shift, 0, 0, 0, 0], balanced: [0, 0, 0.4 + shift, 0, 0, 0], worst: [0, -1 + shift, -1, 0, 0, 0] } });
  const history = [2022, 2023, 2024].map((year) => lot(year, `${year}-04-01`, 0));
  const fit = fitStressYears(history, [2026]).get(2026);
  assert.deepEqual(fitStressYears([...history, lot(2020, "2020-03-01", 100), lot(2025, "2026-01-01", 100),
    lot(2026, "2026-03-01", 100)], [2026]).get(2026), fit);
  assert.deepEqual(Object.values(fit).map(({ trainingLots }) => trainingLots), [3, 3, 3]);
  assert.deepEqual(stressChoices(fit, x),
    { normalPrice: 1, normalVol: 1, balancedVol: 2, balancedMeanOnly: 2, worstPrice: 0, worstVol: 0 });
  assert.ok(Object.values(stressChoices(fit, null)).every((v) => v === 0));
});
