const test = require("node:test");
const assert = require("node:assert/strict");
const { readNikkeiDailyCsv, nikkeiMorningFeatures, fitNikkeiMorningControl } = require("../lib/nq-nikkei-morning-control");

const daily = `Date of Data,Close,Open,High,Low\n"2030/01/02","101.00","100.00","105.00","90.00"\n"2030/01/03","108.00","102.00","110.00","100.00"\n`;

test("Nikkei daily file maps close and open independently and rejects invalid data", () => {
  const bars = readNikkeiDailyCsv(daily + '"This material is a copyrightable work of Nikkei. Example footer."\n');
  assert.deepEqual(bars.map(({ open, close }) => [open, close]), [[100, 101], [102, 108]]);
  assert.throws(() => readNikkeiDailyCsv(daily.replace("2030/01/03", "2030/01/02")), /out-of-order/);
  assert.throws(() => readNikkeiDailyCsv(daily.replace('"110.00"', '"105.00"')), /OHLC/);
});

test("Nikkei morning features use open and strictly prior US closes, not same-day closes", () => {
  const bars = readNikkeiDailyCsv(daily);
  const cash = [1, 2, 3].map((i) => ({ date: `2030-01-0${i}`, adjustedClose: 100 * i }));
  const [row] = nikkeiMorningFeatures(bars, cash, "2030-01-03");
  assert.equal(row.closeDate, "2030-01-02");
  assert.equal(row.asiaGap, 100 * Math.log(102 / 101));
  assert.equal(row.ndxMove, 100 * Math.log(2));
  assert.deepEqual(nikkeiMorningFeatures([bars[0], { ...bars[1], close: 999 }],
    [...cash.slice(0, 2), { ...cash[2], adjustedClose: 1 }], "2030-01-03"), [row]);
});

test("Nikkei coefficient stays fixed when later outcomes and openings change", () => {
  const dates = Array.from({ length: 382 }, (_, i) => new Date(Date.UTC(2022, 11, 28 + i)))
    .filter((day) => day.getUTCDay() > 0 && day.getUTCDay() < 6).map((day) => day.toISOString().slice(0, 10));
  const bars = dates.map((date, i) => ({ date, open: 100 + (i % 8), close: 104 + (i % 3) }));
  const market = dates.map((date, i) => ({ date, adjustedClose: 200 + (i % 5) }));
  const last = dates.at(-1);
  const old = fitNikkeiMorningControl(bars, market, last);
  const revised = fitNikkeiMorningControl(bars.map((r) => r.date >= "2024-01-01" ? { ...r, open: r.open + 50 } : r), market, last);
  assert.deepEqual(revised.calibration, old.calibration);
  assert.notEqual(revised.byDate.get(last).residual, old.byDate.get(last).residual);
  assert.equal(old.byDate.has("2023-12-29"), false);
});
