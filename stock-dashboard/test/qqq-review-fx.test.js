const assert = require("node:assert/strict");
const test = require("node:test");
const { delayProfileInput, profileScenarios } = require("../lib/top-up-release-delay-profile");
const { reviewFxMarker, qqqCnyDelayProfile } = require("../lib/qqq-review-fx");

const rows = Array.from({ length: 12 }, (_, i) => ({ date: `2030-04-${String(i + 1).padStart(2, "0")}`,
  nav: i === 1 ? 0.8 : 1, headroom: 8000, minOrderCents: 1 }));
const cases = [{ episode: rows[0].date, entries: [rows[0].date], stages: [15], status: "matched", mark: rows.at(-1).date }];
const panels = { sample: { rows, cases } };
const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const rates = rows.slice(0, 6).map(({ date }) => ({ date, cnyPerUsd: 4 }));
const gains = (rounds, basis) => profileScenarios("sample", rounds, { maxMisses: 1, restore: false, basis });

test("a constant conversion preserves paired cutoff profile ratios with or without the fee", () => {
  const usd = delayProfileInput(panels, 4000, protocol).sample;
  const result = qqqCnyDelayProfile(panels, 4000, protocol, rates);
  const cny = result.delayProfileInput.sample;
  for (const basis of ["zeroCost", "tenBps"]) assert.deepEqual(gains(usd, basis), gains(cny, basis));
  assert.deepEqual(result.coverage, { distinctPriceDates: 6, carriedPriceDates: 0, maxAgeDays: 0, fxThrough: "2030-04-06" });
});

test("an FX move can flip the timing payoff without changing dates or the missed cutoff fallback", () => {
  const mixed = rates.map((rate, i) => ({ ...rate, cnyPerUsd: i === 1 ? 6 : 4 }));
  const usd = delayProfileInput(panels, 4000, protocol).sample;
  const cny = qqqCnyDelayProfile(panels, 4000, protocol, mixed).delayProfileInput.sample;
  assert.deepEqual(cny.map(({ entries, stages, mark }) => ({ entries, stages, mark })),
    usd.map(({ entries, stages, mark }) => ({ entries, stages, mark })));
  const [timely, missed] = gains(cny, "zeroCost");
  assert.ok(timely.normalized[0]["1"] < 0);
  assert.equal(missed.normalized[0]["1"], 0);
});

test("a missing exact date only uses an earlier rate and fails closed if stale", () => {
  const marker = reviewFxMarker([{ date: "2030-04-01", cnyPerUsd: 4 }, { date: "2030-04-10", cnyPerUsd: 7 }]);
  assert.equal(marker.valueMark({ date: "2030-04-04", nav: 10 }), 40);
  assert.throws(() => marker.valueMark({ date: "2030-04-06", nav: 10 }), /No recent FX mark/);
  assert.throws(() => marker.valueMark({ date: "2030-03-29", nav: 10 }), /No recent FX mark/);
  assert.equal(marker.coverage().carriedPriceDates, 1);
  assert.equal(marker.coverage().maxAgeDays, 3);
});
