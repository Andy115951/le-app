const assert = require("node:assert/strict");
const test = require("node:test");
const { readSzseOpeningBars, buildOpeningSignalMap, replayOnshoreOpeningControl } = require("../lib/nq-onshore-opening-control");

test("the opening control uses only the current open, earlier ETF close and already completed US closes", () => {
  const document = { data: { code: "159941", picupdata: [
    ["2040-01-02", "2", "2.1", "1.9", "2.2"], ["2040-01-03", "2.0", "2.3", "1.9", "2.4"],
    ["2040-01-04", "2.5", "2.5", "2.5", "2.5"]
  ] } };
  const market = [{ date: "2040-01-01", adjustedClose: 100 }, { date: "2040-01-02", adjustedClose: 102 },
    { date: "2040-01-03", adjustedClose: 140 }];
  const read = () => buildOpeningSignalMap({ bars: readSzseOpeningBars(document), market, through: "2040-01-03" });
  const [date, recorded] = [...read()][0];
  assert.equal(date, "2040-01-03");
  assert.equal(recorded.priorUsCloseDate, "2040-01-02");
  assert.equal(recorded.residualPercent, 100 * Math.log(2 / 2.1) - 100 * Math.log(102 / 100));
  document.data.picupdata[1][2] = "2.35";
  assert.deepEqual([...read()][0][1], recorded);
  assert.ok(!read().has("2040-01-04"));
  assert.throws(() => readSzseOpeningBars({ ...document, data: { ...document.data, code: "999999" } }), /for 159941/);
});

test("no same-day provenance is implied by a historical open and missing inputs fall back to earliest", () => {
  const plan = Array.from({ length: 6 }, (_, i) => ({ i, date: `2040-01-0${i + 1}`, deposit: i === 0 || i === 3,
    priorCloseDate: "2039-12-31", bucket: "drop", nav: i === 1 ? 0.8 : 1, headroom: 200, minOrderCents: 10 }));
  const signals = new Map([[plan[0].date, { gapPercent: -2, residualPercent: 0, priorUsCloseDate: "2039-12-31" }]]);
  const protocol = { budgetCents: 100, reservePercent: 50, purchaseFeeBps: 0 };
  const result = replayOnshoreOpeningControl(plan, protocol, signals);
  assert.equal(result.covered, 1);
  assert.equal(result.verifiedPreCutoffQuotes, 0);
  assert.equal(result.comparisons.localOpenDrop.waits, 1);
  assert.equal(result.comparisons.localResidualDrop.waits, 0);
  assert.equal(result.comparisons.priorCloseDropOnCoveredDates.waits, 1);
  assert.equal(replayOnshoreOpeningControl(plan, protocol, new Map()).comparisons, null);
});
