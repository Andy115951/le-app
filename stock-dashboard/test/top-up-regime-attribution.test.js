const assert = require("node:assert/strict");
const test = require("node:test");
const { attributeLots, buildTopUpRegimeAttribution, labelPriorYear } = require("../lib/top-up-regime-attribution");

function fixture(markers = {}) {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86_400_000) {
    const value = new Date(time);
    const date = value.toISOString().slice(0, 10);
    if (![0, 6].includes(value.getUTCDay())) market.push({ date, adjustedClose: markers[date] ?? 100 });
  }
  return { market, nav: market.map(({ date }, i) => ({ date, nav: 1 + i / 5000 })),
    fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date };
}

test("lot attribution measures only the waiting reserve and uses the two exact boundaries", () => {
  const days = [
    { nav: 100, deposit: true, attributionDrawdown: 9 },
    { nav: 80, deposit: true, attributionDrawdown: 10 },
    { nav: 125, deposit: true, attributionDrawdown: 20 },
    { nav: 100, deposit: false }
  ];
  const groups = attributeLots(days, [1, 1, 0], 100, 50, 100, 1);
  assert.ok(Math.abs(groups.under10.deltaCents - 12.5) < 1e-9);
  assert.ok(Math.abs(groups.from10To20.deltaCents + 22.5) < 1e-9);
  assert.equal(groups.atLeast20.deltaCents, 0);
  assert.equal(groups.atLeast20.referenceCents, 80);
  assert.deepEqual(Object.values(groups).map((group) => group.positiveLots), [1, 0, 0]);
  assert.throws(() => attributeLots(days, [1, null, 0], 100, 50, 100, 1), /settled release/);
});

test("funding only sees the preceding market close, not a same-day close", () => {
  const atOpen = buildTopUpRegimeAttribution(fixture({ "2030-01-01": 70 }));
  const prior = buildTopUpRegimeAttribution(fixture({ "2029-12-31": 70 }));
  assert.equal(atOpen.horizons[0].windows[0].strategies.review15And20.regimes.atLeast20.lots, 0);
  assert.equal(prior.horizons[0].windows[0].strategies.review15And20.regimes.atLeast20.lots, 1);
});

test("prior-year sensitivity excludes the funding day's close and expires a stale peak", () => {
  const market = Array.from({ length: 254 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10),
    adjustedClose: i === 0 ? 100 : i === 251 ? 75 : 78
  }));
  const open = market.slice(251).map(({ date }) => ({ date, latestDrawdown: 99 }));
  const labeled = labelPriorYear(open, market);
  assert.deepEqual(labeled.map(({ attributionDrawdown }) => attributionDrawdown), [null, 25, 0]);
  assert.ok(labeled.every(({ latestDrawdown }) => latestDrawdown === 99));
});

test("all groups reconcile to total impact; changing labels does not change purchases", () => {
  const input = fixture({ "2029-12-31": 140 });
  const original = buildTopUpRegimeAttribution(input);
  const alternative = buildTopUpRegimeAttribution({ ...input, regimeReference: "prior252" });
  assert.ok(original.researchOnly);
  for (const [i, h] of original.horizons.entries()) {
    const fewerDeep = alternative.horizons[i].rolling.strategies.review15And20.regimes.atLeast20;
    assert.ok(fewerDeep.lotOccurrences < h.rolling.strategies.review15And20.regimes.atLeast20.lotOccurrences);
    for (const [j, window] of h.windows.entries()) for (const [name, strategy] of Object.entries(window.strategies)) {
      const groups = Object.values(strategy.regimes);
      assert.equal(groups.reduce((sum, group) => sum + group.lots, 0), h.years * 12);
      assert.ok(Math.abs(groups.reduce((sum, group) => sum + group.portfolioDeltaBps, 0) - strategy.portfolioDeltaBps) < 1e-9);
      const changed = alternative.horizons[i].windows[j].strategies[name].portfolioDeltaBps;
      assert.ok(Math.abs(strategy.portfolioDeltaBps - changed) < 1e-9);
    }
  }
});

test("the additive test refuses capped or fee-bearing data rather than assuming independent fills", () => {
  const input = fixture();
  assert.throws(() => buildTopUpRegimeAttribution({ ...input, purchaseFeeBps: 12 }), /Exact contribution attribution/);
  assert.throws(() => buildTopUpRegimeAttribution({ ...input,
    dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 1000 } }), /Exact contribution attribution/);
});
