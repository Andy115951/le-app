const assert = require("node:assert/strict");
const test = require("node:test");
const { parseOfrFsiCsv, ofrStressFeatureMaps } = require("../lib/top-up-ofr-stress");

test("official OFR CSV keeps signed levels and rejects incompatible, incomplete or repeated records", () => {
  const csv = "Date,OFR FSI,Credit\r\n2030-01-02,-1.25,0\r\n2030-01-03,0,0\r\n2030-01-04,+0.125,0\r\n";
  assert.deepEqual([...parseOfrFsiCsv(csv)], [["2030-01-02", -1.25], ["2030-01-03", 0], ["2030-01-04", 0.125]]);
  for (const row of ["2030-02-30,0,0", "2030-01-02,0,0", "2030-01-07,,0", "2030-01-07,Infinity,0", "2030-01-07,1"]) {
    assert.throws(() => parseOfrFsiCsv(csv + row), /Invalid or repeated/);
  }
  assert.throws(() => parseOfrFsiCsv("Date,FSI\n2030-01-02,0"), /Expected Date and OFR FSI/);
  assert.throws(() => parseOfrFsiCsv("Date,OFR FSI"), /No OFR FSI observations/);
});

test("OFR lag is anchored to the latest strictly earlier Nasdaq session and never fills missing dates", () => {
  const market = [2, 3, 6, 7, 8, 9].map((day) => ({ date: `2030-05-0${day}` }));
  const row = { date: "2030-05-09", priorCloseDate: "2030-05-08" };
  const observations = new Map([["2030-05-02", 99], ["2030-05-03", -1], ["2030-05-09", 99]]);
  assert.deepEqual(ofrStressFeatureMaps([row], market, observations).publishedHistory.get(row.date), [-1, null]);
  observations.set("2030-05-06", 0);
  assert.deepEqual(ofrStressFeatureMaps([row], market, observations).publishedHistory.get(row.date), [-1, 0]);
  for (const priorCloseDate of ["2030-05-07", "2030-05-09"]) {
    assert.throws(() => ofrStressFeatureMaps([{ ...row, priorCloseDate }], market, observations), /latest strictly prior/);
  }
});

test("OFR revision exclusion uses observation dates in each lag, not the funding date", () => {
  const market = [14, 15, 18, 19, 20, 21, 22, 26, 27].map((day) => ({ date: `2026-05-${day}` }));
  const rows = [4, 5, 8].map((i) => ({ date: market[i].date, priorCloseDate: market[i - 1].date }));
  const observations = new Map(market.map(({ date }, i) => [date, i]));
  const { publishedHistory, excludingKnownRevisions } = ofrStressFeatureMaps(rows, market, observations);
  assert.deepEqual([...publishedHistory.values()], [[0, 1], [1, 2], [4, 5]]);
  assert.deepEqual([...excludingKnownRevisions.values()], [[0, null], [null, null], [4, null]]);
});
