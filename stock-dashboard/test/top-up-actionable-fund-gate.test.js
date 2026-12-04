const test = require("node:test");
const assert = require("node:assert/strict");
const { selectFundGate } = require("../lib/top-up-actionable-fund-gate");

test("fund agreement tests the specific lag rather than agreeing on any wait", () => {
  const funds = [[0, 0.13, 0.04, 0.15], [0, 0.12, 0.25, 0.03]];
  const joint = funds[0].map((x, i) => (x + funds[1][i]) / 2);
  assert.deepEqual(selectFundGate({ joint, funds, margin: 0.1 }),
    { reference: 3, oneMean: 1, oneBoth: 1, confirm: 0, maximin: 1 });
});

test("fund gates preserve earliest on ties and reject malformed estimates", () => {
  const funds = [[0, 0.15, 0, 0.1], [0, 0.1, 0, 0.16]], joint = [0, 0.125, 0, 0.13];
  assert.deepEqual(selectFundGate({ joint, funds, margin: 0.1 }),
    { reference: 5, oneMean: 1, oneBoth: 0, confirm: 0, maximin: 0 });
  assert.throws(() => selectFundGate({ joint, funds: [funds[0]], margin: 0 }), /matched net forecasts/);
});
