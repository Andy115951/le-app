const assert = require("node:assert/strict");
const test = require("node:test");
const { leadershipDirection, breadthSpread, parseNdxeCsv } = require("../lib/top-up-five-day-leadership");

const dates = Array.from({ length: 9 }, (_, i) => `2030-01-0${i + 1}`);
const prices = (closes) => dates.map((date, i) => ({ date, adjustedClose: closes[i] }));

test("leadership compares exactly the corresponding five close changes, with a per-session publication buffer", () => {
  const market = prices(Array(9).fill(100));
  const equal = prices([100, 100, 100, 100, 100, 110, 90, 170, 200]);
  const lot = { date: dates[8], priorCloseDate: dates[7] };
  assert.equal(leadershipDirection(market, equal, 1)(lot), "weightedAhead");
  assert.equal(leadershipDirection(market, equal, 2)(lot), "equalNotBehind");
  const alternatives = equal.map((row, i) => i >= 7 ? { ...row, adjustedClose: 1 } : row);
  assert.equal(leadershipDirection(market, alternatives, 1)(lot), "weightedAhead");
  assert.equal(leadershipDirection(market, equal.filter((row) => row.date !== dates[3]), 1)(lot), null);
  assert.throws(() => leadershipDirection(market, equal, 1)({ ...lot, priorCloseDate: lot.date }), /strictly before/);
  assert.throws(() => leadershipDirection(market, equal, 0), /declared session lag/);
});

test("equal-weight input must be the price index, not a substituted total-return series", () => {
  assert.deepEqual(parseNdxeCsv("observation_date,NASDAQNDXE\n2030-01-02,100\n2030-01-03,101\n"), [
    { date: "2030-01-02", adjustedClose: 100 }, { date: "2030-01-03", adjustedClose: 101 }
  ]);
  assert.throws(() => parseNdxeCsv("observation_date,NASDAQNETR\n2030-01-02,100\n"), /NASDAQNDXE/);
});

test("breadth keeps a signed relative return on the common session axis without filling gaps or reading future closes", () => {
  const market = prices([100, 130, 110, 100, 100, 110, 120, 100, 500]);
  const equal = prices([100, 100, 110, 100, 110, 110, 80, 145, 300]);
  const lot = { date: dates[8], priorCloseDate: dates[7] };
  const latest = breadthSpread(market, equal, 0);
  const buffered = breadthSpread(market, equal, 1);
  assert.ok(Math.abs(latest(lot) - 100 * Math.log(1.45)) < 1e-10);
  assert.ok(Math.abs(buffered(lot) - 100 * Math.log((80 / 100) / (120 / 130))) < 1e-10);
  const revised = equal.map((row, i) => i === 8 ? { ...row, adjustedClose: 5000 } : row);
  assert.equal(breadthSpread(market, revised, 0)(lot), latest(lot));
  const missing = equal.filter(({ date }) => date !== dates[1]);
  assert.equal(breadthSpread(market, missing, 0)(lot), latest(lot));
  assert.equal(breadthSpread(market, missing, 1)(lot), null);
  assert.throws(() => latest({ ...lot, priorCloseDate: dates[6] }), /latest strictly prior/);
});
