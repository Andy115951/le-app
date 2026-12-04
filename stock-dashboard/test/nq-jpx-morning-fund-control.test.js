const test = require("node:test");
const assert = require("node:assert/strict");
const { parseJpxMorningReport, compareSingleWait } = require("../lib/nq-jpx-morning-fund-control");

const date = "2030-03-05";
const title = "2030\u5e743\u67085\u65e5\nThe morning trading session     The afternoon trading session";
const row = (code, morning) => [code, "1 Fund", ...morning, "110.50", "120.10", "100.00", "120.10", "-", "1.00", "110.00", "500.00", "100.00"].join("     ");
const sample = [title, row("1545", ["1,010.00", "1,040.00", "970.00", "980.00"]), row("2845", ["100.00", "120.00", "90.00", "110.00"]),
  "\fOff-auction trades", row("1545", ["800.00", "900.00", "700.00", "851.00"])].join("\n");

test("JPX parses the two morning auction returns and ignores afternoon or off-auction price changes", () => {
  const result = parseJpxMorningReport(sample, date);
  assert.equal(result.unhedged, 100 * Math.log(980 / 1010));
  assert.equal(result.yenHedged, 100 * Math.log(110 / 100));
  assert.deepEqual(parseJpxMorningReport(sample.replaceAll("120.10", "22.00"), date), result);
});

test("JPX rejects wrong days, duplicates and impossible prices, and recognizes no morning auction trades", () => {
  assert.throws(() => parseJpxMorningReport(sample, "2030-03-04"), /date does not match/);
  assert.throws(() => parseJpxMorningReport(sample.replace("970.00", "995.00"), date), /Inconsistent/);
  assert.throws(() => parseJpxMorningReport(sample.replace("\fOff-auction trades", title), date), /Multiple/);
  assert.equal(parseJpxMorningReport(sample.replace(row("2845", ["100.00", "120.00", "90.00", "110.00"]),
    row("2845", ["-", "-", "-", "-"])), date).yenHedged, null);
});

test("a one-wait placebo replays only paired dates and counts ties at full precision", () => {
  const edges = [0.08, 0.9, 0.08 - 1e-10, -0.01];
  const matrix = { score: (days) => {
    assert.equal(days.filter(Boolean).length, 1);
    return { edgeVsEarliestPercent: edges[days.indexOf(1)] };
  } };
  const paired = [{}, null, {}, {}];
  assert.deepEqual(compareSingleWait(paired, matrix, { waits: 1, edgeVsEarliestPercent: 0.08 }),
    { placements: 3, atLeastAsGood: 2, betterThanEarliest: 2 });
  assert.equal(compareSingleWait(paired, matrix, { waits: 0, edgeVsEarliestPercent: 0 }), null);
  assert.equal(compareSingleWait(paired, matrix, { waits: 2, edgeVsEarliestPercent: 0.16 }), null);
});
