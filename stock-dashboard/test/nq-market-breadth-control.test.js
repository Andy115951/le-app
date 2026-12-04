const test = require("node:test");
const assert = require("node:assert/strict");
const { readNasdaqMarketBreadth, attachNasdaqMarketBreadth, auditNasdaqBreadthAlternatives } = require("../lib/nq-market-breadth-control");

const header = '"Date","N100","Advances","Declines","Unchanged"\n';
const raw = header + "1/2/2030 0:00:00,100.00,10.00,60.00,30.00\n1/3/2030 0:00:00,98.00,25.00,70.00,5.00\n";

test("Nasdaq statistics parse counts, distinguish wholly missing data, and reject incomplete rows", () => {
  const parsed = readNasdaqMarketBreadth(raw);
  assert.deepEqual(parsed[0].counts, { advances: 10, declines: 60, unchanged: 30 });
  assert.equal(readNasdaqMarketBreadth(raw.replace("25.00,70.00,5.00", ",,"))[1].counts, null);
  assert.throws(() => readNasdaqMarketBreadth(raw.replace("25.00,70.00,5.00", "25.00,,5.00")), /Invalid/);
  assert.throws(() => readNasdaqMarketBreadth(raw.replace("25.00,70.00,5.00", "25.00")), /Invalid/);
});

test("Only matching prior close inputs are compared, including unchanged issues in the denominator", () => {
  const stats = readNasdaqMarketBreadth(raw);
  const market = [...stats, { date: "2030-01-04", adjustedClose: 90 }];
  const day = { date: "2030-01-04", priorCloseDate: "2030-01-03" };
  assert.deepEqual(attachNasdaqMarketBreadth([day], market, stats)[0].broadDown, [true, false]);
  assert.equal(attachNasdaqMarketBreadth([day], market, stats.slice(1))[0].broadDown, null);
  assert.throws(() => attachNasdaqMarketBreadth([day], market, [{ ...stats[0], adjustedClose: 99 }, stats[1]]), /reconcile/);
  assert.throws(() => attachNasdaqMarketBreadth([{ ...day, priorCloseDate: day.date }], market, stats), /strictly prior/);
});

test("Breadth alternatives split depth bands and leave out entire calendar weeks without changing principal", () => {
  const model = { budgetCents: 1000, reservePercent: 50, purchaseFeeBps: 0, waitSessions: 2 };
  const days = ["02", "03", "09", "10", "16", "17", "18"].map((date, i) => ({ date: `2030-01-${date}`, headroom: 1000,
    minOrderCents: 100, nav: [10, 9, 10, 11, 10, 10, 10][i],
    previousReturnPercent: [-1.5, 0, -2, 0, -1.5][i] ?? 0, broadDown: [true, false] }));
  const result = auditNasdaqBreadthAlternatives(days, model, days[0].date, days.at(-1).date);
  assert.equal(result.byIndexDropPercent[2][0].broad.alternatives, 1);
  assert.equal(result.oneToUnderTwoPercent[0].broad.alternatives, 2);
  assert.equal(result.oneToUnderTwoPercent[0].broad.weeks, 2);
  assert.equal(result.oneToUnderTwoPercent[0].broad.worstOmitOneWeekPercent, 0);
  assert.equal(result.byIndexDropPercent[2][1].broad.waitEdgePercent, null);
});
