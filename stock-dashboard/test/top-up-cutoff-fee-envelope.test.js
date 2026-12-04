const test = require("node:test");
const assert = require("node:assert/strict");
const { auditCutoffFeeEnvelope } = require("../lib/top-up-cutoff-fee-envelope");
const { solveSharedCutoffBound, worstWitness, checkWitnessPrice } = require("../lib/top-up-shared-cutoff-bound");

const months = ["2020-01", "2020-02", "2020-03"];
const panel = (id, edge) => ({ id, months, lanes: months.map(() => [0, 1].map((offset) =>
  ({ weight: 1, payoff: { earliest: 0, wait: edge - offset * 0.05 } }))) });
const keys = ["earliest", "wait"];
const helpers = { solve: solveSharedCutoffBound, worstWitness, checkWitnessPrice };

test("the fee envelope distinguishes a fitted edge from its chronological transfer", () => {
  const { byPremium } = auditCutoffFeeEnvelope((fee) => [
    panel("transfer:synthetic", 0.7 - fee * 0.02), panel("southern:synthetic", -0.1 - fee * 0.02)
  ], keys, helpers);
  for (const fee of [0, 5, 10, 25]) {
    assert.ok(byPremium[fee].allCutoffs.trained.upperPercent > 0);
    assert.ok(Math.abs(byPremium[fee].allCutoffs.pooledHindsight.upperPercent) < 1e-10);
    assert.equal(byPremium[fee].oneSharedSkip.southernHindsight.upperPercent, 0);
    assert.ok(byPremium[fee].oneSharedSkip.southern.edgePercent < 0);
  }
  assert.equal(byPremium[50].oneSharedSkip.trained.upperPercent, 0);
  assert.equal(byPremium[50].oneSharedSkip.southern.edgePercent, 0);
});

test("higher costing panels cannot show a larger fitted ceiling", () => {
  assert.throws(() => auditCutoffFeeEnvelope((fee) => [
    panel("transfer:synthetic", 0.7 + fee * 0.02), panel("southern:synthetic", 0.6)
  ], keys, helpers), /cannot raise the fitted maximin ceiling/);
});
