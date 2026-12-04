const assert = require("node:assert/strict");
const test = require("node:test");
const { createReviewRegime, supportedRegimeStages, gateReviewProfiles } = require("../lib/top-up-review-regime-profiles");

test("the latest prior close is strictly before dealing, and its return is not part of its volatility estimate", () => {
  let nav = 100;
  const market = Array.from({ length: 25 }, (_, i) => {
    const ret = i === 22 ? -0.08 : i % 2 ? 0.01 : -0.01;
    nav *= Math.exp(ret);
    return { date: `2030-03-${String(i + 1).padStart(2, "0")}`, adjustedClose: nav };
  });
  const date = "2030-03-24";
  const observed = createReviewRegime(market)(date);
  assert.equal(observed.priorDate, "2030-03-23");
  assert.equal(observed.shock, true);
  assert.ok(Math.abs(observed.priorReturn + 0.08) < 1e-10);
  assert.ok(Math.abs(observed.sigma - Math.sqrt(20 * 0.01 ** 2 / 19)) < 1e-10);
  const futureDifferent = market.map((row) => row.date >= date ? { ...row, adjustedClose: row.adjustedClose * 10 } : row);
  assert.deepEqual(createReviewRegime(futureDifferent)(date), observed);
});

test("a gate needs distinct episodes in both eras and never changes principal or the missed-cutoff lanes", () => {
  const state = () => ({ shock: true });
  const row = (episode, stages) => ({ episode, stages, entries: stages.map(() => "2030-02-01") });
  const early = [row("a", [15, 20]), row("b", [15, 20])];
  const late = [row("c", [15, 20]), row("d", [15]), row("c", [20])];
  const support = supportedRegimeStages({ early, late }, state, "shock");
  assert.deepEqual(support.allowed, [15]);
  assert.equal(support.byEra.late[20], 1);
  const gains = [{ earliest: 0, 1: 45 }, { earliest: 0, 1: 80 }];
  const lane = { units: 123, missedDates: ["2030-02-01"], zeroCost: gains, tenBps: gains };
  const [gated] = gateReviewProfiles([{ ...early[0], lanes: [lane] }], state, "shock", support.allowed);
  assert.equal(gated.lanes[0].units, lane.units);
  assert.deepEqual(gated.lanes[0].missedDates, lane.missedDates);
  assert.deepEqual(gated.lanes[0].tenBps, [gains[0], { earliest: 0, 1: 0 }]);
  assert.equal(lane.tenBps[1]["1"], 80);
});
