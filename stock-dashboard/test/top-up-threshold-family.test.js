const test = require("node:test");
const assert = require("node:assert/strict");
const { annualThresholdPanel, summarizeThresholdFamily } = require("../lib/top-up-threshold-family");

function daily(from, through) {
  const start = Date.parse(from), end = Date.parse(through);
  return Array.from({ length: 1 + (end - start) / 86400000 }, (_, i) => ({
    date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    adjustedClose: 100 - (i % 21) / 10,
    nav: 1, headroom: Infinity, minOrderCents: 100
  }));
}

test("complete funding years can settle in the next year without adding its deposits", () => {
  const market = daily("2028-01-01", "2031-04-15");
  const from = "2030-01-01", rows = market.filter(({ date }) => date >= from);
  const panel = annualThresholdPanel({ market, rows, from });
  assert.deepEqual(panel.complete.map(({ year, mark }) => ({ year, mark })), [{ year: 2030, mark: "2031-01-24" }]);
  assert.deepEqual(panel.excluded, []);
  const thresholds = panel.candidates.filter(({ minBp }) => minBp !== undefined);
  assert.equal(thresholds[0].minBp, 0);
  assert.equal(thresholds.at(-1).maxBp, 2000);
  assert.ok(thresholds.length > 1);
  assert.ok(thresholds.every(({ minBp }, i) => !i || thresholds[i - 1].maxBp + 1 === minBp));
  assert.deepEqual(panel.candidates.slice(-3).map(({ lag }) => lag), [1, 2, 3]);
  assert.ok(Object.values(panel.complete[0].edges).every((edge) => edge === 0));
  assert.equal(summarizeThresholdFamily(panel).status, "insufficient_history");
});

test("missing settlement or unequal principal is reported instead of scoring available months", () => {
  const from = "2030-01-01", market = daily("2028-01-01", "2030-12-31");
  const rows = market.filter(({ date }) => date >= from);
  const short = annualThresholdPanel({ market, rows, from });
  assert.deepEqual(short.excluded, [{ year: 2030, reason: "missing_mature_funding_months", months: 11 }]);
  const extended = daily("2028-01-01", "2031-04-01");
  const capacity = extended.filter(({ date }) => date >= from).map((row) => ({ ...row, headroom: 0 }));
  const capped = annualThresholdPanel({ market: extended, rows: capacity, from });
  assert.deepEqual(capped.excluded, [{ year: 2030, reason: "unmatched_principal", months: 12 }]);
  assert.equal(summarizeThresholdFamily(capped).status, "incomplete_annual_panel");
});

test("calibration includes fixed waits and separates point winners from joint positive ranges", () => {
  const candidates = [
    { key: "drawdown:0", minBp: 0, maxBp: 0 },
    { key: "drawdown:1", minBp: 1, maxBp: 99 },
    { key: "drawdown:100", minBp: 100, maxBp: 2000 },
    { key: "fixed:1", lag: 1 }
  ];
  const complete = Array.from({ length: 12 }, (_, i) => ({ year: 2030 + i, mark: `${2031 + i}-02-01`, edges: {
    "drawdown:0": 0, "drawdown:1": 0.8 + i / 100, "drawdown:100": i % 2 ? 0.9 : -0.89, "fixed:1": i / 100
  } }));
  const summary = summarizeThresholdFamily({ candidates, complete, excluded: [] });
  assert.equal(summary.status, "scored");
  assert.equal(summary.bestObservedThreshold.key, "drawdown:1");
  assert.deepEqual(summary.calibration.map(({ blockYears }) => blockYears), [1, 3]);
  for (const { positiveRanges, highestUpperKey, rangesWithoutBands } of summary.calibration) {
    assert.deepEqual(positiveRanges, ["drawdown:1"]);
    assert.equal(highestUpperKey, "drawdown:1");
    assert.equal(rangesWithoutBands, 0);
  }
  assert.ok(summary.policies.find(({ lag }) => lag === 1).bands.every((row) => row.simultaneousBandPercent));
  const withGap = summarizeThresholdFamily({ candidates, complete, excluded: [{ year: 2042 }] });
  assert.deepEqual(withGap.calibration, []);
});
