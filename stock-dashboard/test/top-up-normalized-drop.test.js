const assert = require("node:assert/strict");
const test = require("node:test");
const { attachNormalizedDrop, freezeFrequencyThreshold, buildNormalizedDropStudy, auditArrivalOffsets } = require("../lib/top-up-normalized-drop");

function marketSeries(returns) {
  const prices = [100];
  for (const n of returns) prices.push(prices.at(-1) * (1 + n / 100));
  return prices.map((adjustedClose, index) => ({
    adjustedClose, date: new Date(Date.UTC(2030, 0, index + 1)).toISOString().slice(0, 10)
  }));
}

test("prior volatility uses the sample deviation of twenty returns excluding the shock and same-day price", () => {
  const past = Array.from({ length: 20 }, (_, i) => i % 2 ? 1 : -1);
  const market = marketSeries([...past, -3, 100, -1]);
  const funding = { date: market[22].date };
  const [signal] = attachNormalizedDrop([funding], market);
  assert.equal(signal.priorCloseDate, market[21].date);
  assert.ok(Math.abs(signal.sigmaPercent - Math.sqrt(20 / 19)) < 1e-10);
  assert.equal(signal.normalizedDrop, true);
  assert.deepEqual(attachNormalizedDrop([funding], market.slice(0, 22)), [signal]);
  const weaker = marketSeries([...past, -2, 1]);
  assert.equal(attachNormalizedDrop([{ date: weaker[22].date }], weaker)[0].normalizedDrop, false);
});

test("zero prior variance is never treated as an automatic trigger; unseasoned dates fail closed", () => {
  const market = marketSeries([...Array(20).fill(0), -4, 0]);
  const [signal] = attachNormalizedDrop([{ date: market[22].date }], market);
  assert.equal(signal.sigmaPercent, 0);
  assert.equal(signal.normalizedDrop, false);
  assert.throws(() => attachNormalizedDrop([{ date: market[21].date }], market), /20 complete earlier returns/);
});

test("the comparator uses only prior decline frequencies and reports inclusive threshold ties", () => {
  const earlier = [-8, -4, -4, -1, 1].map((previousReturnPercent, i) => ({
    previousReturnPercent, normalizedDrop: i === 0 || i === 3, terminalScore: i * 100
  }));
  assert.deepEqual(freezeFrequencyThreshold(earlier), { cutoff: -4, observations: 5, target: 2, actual: 3 });
  assert.deepEqual(freezeFrequencyThreshold(earlier.map((v) => ({ ...v, normalizedDrop: false }))),
    { cutoff: null, observations: 5, target: 0, actual: 0 });
  assert.throws(() => buildNormalizedDropStudy({ from: "2014-01-01" }), /no earlier than 2015/);
});

function offsetFixture() {
  const prices = [10, 8, 16, 8, 10, 10, 10, 10, 8, 10];
  const dates = marketSeries(Array(prices.length).fill(0)).map(({ date }) => date);
  return prices.map((nav, index) => ({ date: dates[index + 1], priorCloseDate: dates[index], index, nav,
    netCapacityCents: 1000, normalizedDrop: [0, 1, 7].includes(index), previousReturnPercent: -1 }));
}

test("funding offsets use their own observable signal and same-day benchmark for identical mature lots", () => {
  const rows = offsetFixture();
  const protocol = { waitSessions: 2, budgetCents: 400, purchaseFeeBps: 0, reservePercent: 50 };
  const lots = [0, 5, 6].map((index) => ({ index, scheduledDate: rows[index].priorCloseDate }));
  const result = auditArrivalOffsets(rows, lots, protocol, null, 9);
  assert.equal(result.mark, rows[9].date);
  assert.equal(result.principalCents, 800);
  assert.equal(result.excludedForCommonMaturity, 1);
  assert.equal(result.matched, true);
  assert.deepEqual(result.scenarios.map(({ offset }) => offset), [0, 1, 2]);
  assert.deepEqual(result.scenarios.map(({ triggers }) => triggers), [0, 1, 7].map((index, i) => [{ date: rows[index].date,
    scheduledDate: lots[i === 2 ? 1 : 0].scheduledDate, priorCloseDate: rows[index].priorCloseDate }]));
  const expected = [6.25, (775 / 900 - 1) * 100, (700 / 650 - 1) * 100];
  result.scenarios.forEach(({ edgeVsEarliestPercent }, i) => assert.ok(Math.abs(edgeVsEarliestPercent - expected[i]) < 1e-10));
});

test("no cross-offset comparison is scored when even one offset cannot invest the same principal", () => {
  const rows = offsetFixture().map((row) => ({ ...row, netCapacityCents: row.index < 2 ? 1000 : 0 }));
  const protocol = { waitSessions: 2, budgetCents: 400, purchaseFeeBps: 0, reservePercent: 50 };
  const result = auditArrivalOffsets(rows, [{ index: 0 }], protocol, null, 9);
  assert.equal(result.matched, false);
  assert.deepEqual(result.scenarios.map(({ matched }) => matched), [true, false, false]);
  for (const row of result.scenarios) {
    assert.equal(row.edgeVsEarliestPercent, null);
    assert.equal(row.edgeVsFrequencyMatchedPercent, null);
    assert.equal(row.edgeVsFixedPoints, null);
  }
  assert.equal(auditArrivalOffsets(rows, [{ index: 6 }], protocol, null, 9), null);
});
