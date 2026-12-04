const test = require("node:test");
const assert = require("node:assert/strict");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const { buildSouthernMinimumStudy, reserveModeledDca } = require("../lib/qdii-southern-minimum-study");

test("a smaller cap queues ordinary DCA first; cash below the order minimum is not rounded up", () => {
  const reserved = reserveModeledDca([{ deposit: true }, { deposit: false }, { deposit: false }], 16000, 12000, 1000);
  assert.deepEqual(reserved.map((row) => row.netCapacityCents), [0, 8000, 12000]);
  const small = reserveModeledDca([{ deposit: true }, { deposit: false }], 16000, 14500, 2500);
  assert.deepEqual(small.map((row) => row.netCapacityCents), [0, 14500]);
});

function fixture() {
  const market = Array.from({ length: 685 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  return { market, nav: market.map(({ date }, i) => ({ date, nav: 1 + i / 1000 })),
    from: "2030-03-01", through: market.at(-1).date, protocol };
}

test("same principal and end marks are paired, and a minimum above half the lot suppresses its first buy", () => {
  const result = buildSouthernMinimumStudy(fixture());
  const [one, year] = result.horizons;
  assert.equal(one.scenarios.length, 15);
  for (const horizon of result.horizons) {
    const sample = horizon.scenarios[0].windows.map(({ from, mark }) => [from, mark]);
    for (const scenario of horizon.scenarios) {
      assert.deepEqual(scenario.windows.map(({ from, mark }) => [from, mark]), sample);
      for (const { outcomes } of scenario.windows) for (const strategy of Object.values(outcomes)) {
        assert.equal(strategy.principalCents, horizon.months * protocol.budgetCents);
      }
    }
  }
  assert.ok(year.scenarios[0].rolling.windows > 0);
  const large = one.scenarios.find((r) => r.grossLimitCents === 20000 && r.minOrderCents === 2500);
  const small = one.scenarios.find((r) => r.grossLimitCents === 20000 && r.minOrderCents === 2000);
  assert.ok(large.rolling.policies.fixedSplit22.meanRelativeValueEdgePercent <
    small.rolling.policies.fixedSplit22.meanRelativeValueEdgePercent);
  assert.equal(large.rolling.policies.fixedSplit22.betterWindows, 0);
});

test("a missing month is not turned into a skipped contribution", () => {
  const input = fixture();
  assert.throws(() => buildSouthernMinimumStudy({ ...input, nav: input.nav.filter(({ date }) => !date.startsWith("2030-06")) }),
    /omits a complete dealing month/);
});
