const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSafeParityCsv, cfetsParityFeatures } = require("../lib/nq-cfets-parity-control");

const testDate = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const csv = (rows) => "date,usd_cny\n" + rows.map(({ date, rate }) => `${date},${rate}`).join("\n") + "\n";
const fixture = () => ({ market: Array.from({ length: 270 }, (_, i) => ({ date: testDate(i), adjustedClose: 100 + i })),
  parity: Array.from({ length: 10 }, (_, i) => ({ date: testDate(254 + i), rate: 6 + i / 100 })),
  dates: [{ date: testDate(261), priorCloseDate: testDate(260) }] });

test("SAFE normalized CSV rejects duplicates, wrong units and invalid dates", () => {
  const { parity } = fixture();
  assert.deepEqual(parseSafeParityCsv(csv(parity)), parity);
  assert.throws(() => parseSafeParityCsv(csv([...parity, parity.at(-1)])), /duplicate/);
  assert.throws(() => parseSafeParityCsv(csv(parity.map((r) => ({ ...r, rate: r.rate * 100 })))), /Invalid/);
  assert.throws(() => parseSafeParityCsv(csv([{ date: "2030-02-30", rate: 7 }, ...parity])), /Invalid/);
});

test("Same-day official fixing changes only the same-day family, without future or stale substitutions", () => {
  const { market, parity, dates } = fixture();
  const baseline = cfetsParityFeatures(dates, market, parity)[0].parityX;
  assert.ok(Math.abs(baseline.sameDayFixing[5] - 100 * Math.log(6.07 / 6.06)) < 1e-10);
  assert.ok(Math.abs(baseline.previousFixing[5] - 100 * Math.log(6.06 / 6.05)) < 1e-10);
  const modified = parity.map((row) => row.date >= dates[0].date ? { ...row, rate: 7.01 } : row);
  const updated = cfetsParityFeatures(dates, market, modified)[0].parityX;
  assert.deepEqual(updated.nasdaq, baseline.nasdaq);
  assert.deepEqual(updated.previousFixing, baseline.previousFixing);
  assert.notDeepEqual(updated.sameDayFixing, baseline.sameDayFixing);
  assert.deepEqual(cfetsParityFeatures(dates, market, parity.map((row) => row.date > dates[0].date ? { ...row, rate: 7.01 } : row))[0].parityX, baseline);
  assert.equal(cfetsParityFeatures(dates, market, parity.filter((row) => row.date !== dates[0].date))[0].parityX, null);
  assert.equal(cfetsParityFeatures(dates, market, parity.map((row, i) => i < 4 ? { ...row, date: testDate(180 + i) } : row))[0].parityX, null);
});
