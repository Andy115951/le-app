const assert = require("node:assert/strict");
const test = require("node:test");
const { coherentNavParts, worstNavUnits, worstBandWithOneShock, breakEvenBand } = require("../lib/top-up-depth-speed-nav-band");

test("offsetting cutoff variants use the same daily NAV before selecting the worst price", () => {
  const span = ["2040-01-01", "2040-01-02"].map((date) =>
    ({ date, nav: 10, headroom: 500, minOrderCents: 1 }));
  const arrivals = [{ index: 0, stage: 20 }];
  const round = { stages: [20], lanes: [
    { span, arrivals, baseline: [100, 0], principal: 100 },
    { span, arrivals: [{ ...arrivals[0], missed: true }], baseline: [0, 100], principal: 100 }
  ] };
  const options = coherentNavParts(round, 100, [{ earliest: 1 }, { 1: 1 }], "fixed", 0.5);
  assert.deepEqual(options[0], { gains: 10, losses: 10 });
  assert.deepEqual(options.at(-1), { gains: 0, losses: 0 });
  assert.equal(worstNavUnits([options.at(-1)], 0.5), 0);
  assert.throws(() => coherentNavParts({ ...round, lanes: [round.lanes[0],
    { ...round.lanes[1], span: span.map((row) => ({ ...row, nav: 11 })) }] },
  100, [{ earliest: 1 }, { 1: 1 }], "fixed", 0.5), /same price/);
});

test("exact band endpoints bound net shares and the break-even width", () => {
  const width = 0.5 / 10000, options = [{ gains: 100.01, losses: 100 }];
  assert.equal(worstNavUnits(options, 0.5), 100.01 / (1 + width) - 100 / (1 - width));
  const root = 10000 * (100.01 - 100) / (100.01 + 100);
  const br = breakEvenBand((bps) => worstNavUnits(options, bps));
  assert.ok(Math.abs(br.belowBps - root) < 1e-6);
  assert.ok(br.aboveBps > br.belowBps);
  assert.equal(breakEvenBand((bps) => worstNavUnits([{ gains: 99, losses: 100 }], bps)), null);
});

test("one restored round retains both positive and negative shock outcomes correctly", () => {
  const state = (gains, losses) => [{ gains, losses }];
  assert.equal(worstBandWithOneShock([
    { regular: state(10, 2), shocks: [state(0, 4)] },
    { regular: state(7, 0), shocks: [state(1, 0)] }
  ], 0), -4);
});
