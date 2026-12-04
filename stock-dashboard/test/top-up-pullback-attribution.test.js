const test = require("node:test");
const assert = require("node:assert/strict");
const { attributeLadderLane, buildPullbackAttribution } = require("../lib/top-up-pullback-attribution");

function lanes() {
  const make = (edge, fill = "paired") => ({ months: 2, principalCents: 20000, mark: "2030-04-02",
    nominalDeposits: ["2030-01-01", "2030-02-01"],
    earliest: { fillsSha256: fill }, policies: { "7.5": { versusEarliestPercent: edge, fillsSha256: fill } } });
  return { nativeUsdPrice: make(-0.2, "native"), alignedUsdPriceUncapped: make(0.1, "uncapped"),
    alignedUsdPrice: make(0.2), alignedUsdGross: make(0.16), alignedCnyGross: make(0.32), fund: make(0.38) };
}

test("increments reconcile from native USD to paired fund returns", () => {
  const result = attributeLadderLane(lanes(), 7.5);
  assert.equal(result.status, "attributed");
  assert.equal(result.capacityOrMinimumChangedFills, true);
  assert.equal(Number(result.increments.calendarPoints.toFixed(2)), 0.3);
  assert.equal(Number(result.increments.indexDistributionsPoints.toFixed(2)), -0.04);
  assert.equal(Number(Object.values(result.increments).reduce((a, b) => a + b, 0).toFixed(2)), 0.58);
});

test("reject changed fills between valuation bases and suppress an unmatched native calendar", () => {
  const input = lanes();
  input.alignedUsdGross.policies["7.5"].fillsSha256 = "different";
  assert.throws(() => attributeLadderLane(input, 7.5), /execution ledger/);
  const changed = lanes();
  changed.nativeUsdPrice.nominalDeposits = ["2030-01-01", "2030-03-01"];
  const result = attributeLadderLane(changed, 7.5);
  assert.equal(result.matchedNativeNominalDeposits, false);
  assert.equal(result.increments.calendarPoints, null);
  assert.ok(Number.isFinite(result.increments.fxTranslationPoints));
});

test("cut all valuation layers at the last published FX date and reject missing total returns", () => {
  const from = "2030-01-01";
  const day = 86400000;
  const market = Array.from({ length: 425 }, (_, i) => ({
    date: new Date(Date.parse(from) + (i - 300) * day).toISOString().slice(0, 10),
    adjustedClose: i % 16 < 8 ? 100 : 89
  }));
  const gross = market.slice(300).map(({ date, adjustedClose }, i) => ({ date, adjustedClose: adjustedClose * (1 + i / 700) }));
  const rows = gross.map(({ date, adjustedClose: nav }) => ({ date, nav, headroom: 1600, minOrderCents: 100 }));
  const rates = gross.slice(0, -3).filter((_, i) => i !== 10).map(({ date }, i) => ({ date, cnyPerUsd: 6 + i / 1000 }));
  const report = buildPullbackAttribution({ market, rows, gross, rates, from });
  assert.equal(report.through, rates.at(-1).date);
  assert.equal(report.carriedFxMarks, 1);
  assert.equal(report.maxFxAgeDays, 1);
  assert.equal(report.full.paydays[1]["10"].status, "attributed");
  assert.throws(() => buildPullbackAttribution({ market, rows, gross: gross.slice(1), rates, from }), /positive marks/);
});
