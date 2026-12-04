const assert = require("node:assert/strict");
const test = require("node:test");
const { arrivalExtrema, terminalPercent } = require("../lib/top-up-joint-irregular");

test("cash-flow weighted extrema agree with exhaustively pricing the nominal choices", () => {
  const months = [[{ units: 2, effect: 0.8 }, { units: 0.2, effect: 0.03 }],
    [{ units: 3, effect: -1 }, { units: 0.4, effect: 0.01 }, { units: 0.11, effect: -0.05 }]];
  const set = [0, 1].flatMap((i) => [0, 1, 2].map((j) => terminalPercent(months, [i, j])));
  const { minPercent, maxPercent } = arrivalExtrema(months);
  assert.ok(Math.abs(minPercent - Math.min(...set)) < 1e-10);
  assert.ok(Math.abs(maxPercent - Math.max(...set)) < 1e-10);
  assert.throws(() => arrivalExtrema([[{ units: 0, effect: 1 }]]), /positive matched units/);
});

test("unchanged NAV timing produces a degenerate zero interval", () => {
  assert.deepEqual(arrivalExtrema([[{ units: 10, effect: 0 }], [{ units: 3, effect: 0 }]]), { minPercent: 0, maxPercent: 0 });
});
