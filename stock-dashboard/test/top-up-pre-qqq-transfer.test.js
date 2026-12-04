const assert = require("node:assert/strict");
const test = require("node:test");
const { buildPreQqqProfiles, assertDisjointProfileYears, fitAcrossPriceEras } = require("../lib/top-up-pre-qqq-transfer");
const { prepareRoundOptions } = require("../lib/top-up-round-miss-profiles");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

test("neither prices nor FX after the locked pre-ETF date can enter a training profile", () => {
  const market = [];
  for (let t = Date.parse("1986-01-02"); t <= Date.parse("1999-02-01"); t += 86_400_000) {
    if (new Date(t).getUTCDay() % 6 === 0) continue;
    const date = new Date(t).toISOString().slice(0, 10);
    market.push({ date, adjustedClose: ["1987-10-19", "1989-10-19"].includes(date) ? 80 : 100 });
  }
  const rates = market.map(({ date }) => ({ date, cnyPerUsd: 5 }));
  const base = buildPreQqqProfiles(market, rates, protocol);
  const changed = buildPreQqqProfiles(market.map((row) => row.date > base.through ? { ...row, adjustedClose: 1 } : row),
    rates.map((row) => row.date > base.through ? { ...row, cnyPerUsd: 50 } : row), protocol);
  assert.deepEqual(base, changed);
  assert.equal(base.trainingRoster.length, 2);
  assert.equal(base.fxCoverage.fxThrough, "1998-12-31");
});

test("the held-out episode itself must start after the full frozen calibration calendar", () => {
  const train = [{ mark: "1998-10-01" }];
  assert.throws(() => assertDisjointProfileYears(train, { qqq: [{ episode: "1998-11-01", entries: ["1999-04-01"] }] },
    "1998-12-31"), /strictly later/);
  assert.doesNotThrow(() => assertDisjointProfileYears(train, { qqq: [{ episode: "1999-03-16", entries: ["1999-04-01"] }] },
    "1998-12-31"));
});

test("two-era fitting finds the joint compromise without pooling incompatible baseline units", () => {
  const row = (a, b, units) => ({ earliest: 0, 1: a * units, 2: b * units, 3: 0, 4: 0, 5: 0 });
  const make = (key, a, b, units) => prepareRoundOptions(key, [{ episode: "2030-01-02", entries: ["2030-01-03"],
    stages: [15], lanes: [[], ["2030-01-03"]].map((missedDates) =>
      ({ units, missedDates, zeroCost: [row(a, b, units), row(0, 0, units)] })) }], 0, "zeroCost", false);
  const epochs = { old: [make("old", 4, -2, 1)], new: [make("new", -2, 4, 500)] };
  const result = fitAcrossPriceEras(epochs);
  assert.ok(Math.abs(result.old.lowerPercent - 4) < 1e-8);
  assert.ok(Math.abs(result.new.lowerPercent - 4) < 1e-8);
  assert.ok(Math.abs(result.bothEras.lowerPercent - 1) < 1e-8);
  assert.ok(Math.abs(result.bothEras.upperPercent - 1) < 1e-8);
  assert.ok(Math.abs(result.bothEras.weights[0]["1"] - 0.5) < 1e-8);
  assert.ok(Math.abs(result.bothEras.weights[0]["2"] - 0.5) < 1e-8);
});
