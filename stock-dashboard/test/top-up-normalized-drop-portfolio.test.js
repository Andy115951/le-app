const assert = require("node:assert/strict");
const test = require("node:test");
const { buildNormalizedWholePortfolio } = require("../lib/top-up-normalized-drop-portfolio");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

function fixture(nextNav = 8) {
  const days = [10, 10, nextNav].map((nav, index) => ({
    index, date: `2030-01-0${index + 2}`, nav, deposit: index === 0,
    netCapacityCents: index === 0 ? 4000 : 20000
  }));
  const plan = days.slice(1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  return { days, plan, protocol, grossCap: 20000,
    earliest: { amounts: [4000, 0], markedFundCents: 400 * nextNav },
    candidates: { normalizedDrop: { amounts: [2000, 2000], markedFundCents: 200 * nextNav + 2000 } } };
}

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} !== ${b}`);

test("exact portfolio impact is extra-sleeve edge times benchmark weight, including DCA before extra funding", () => {
  const r = buildNormalizedWholePortfolio(fixture());
  const [unheld, held] = r.assumptions;
  assert.equal(r.ordinaryFundingMonths, 1);
  assert.equal(r.from, "2030-01-02");
  assert.equal(r.mark, "2030-01-04");
  close(unheld.extraWeightAtMarkPercent, 20);
  close(unheld.policies.normalizedDrop.extraEdgeVsEarliestBps, 1250);
  close(unheld.policies.normalizedDrop.wholeEdgeVsEarliestBps, 250);
  close(held.policies.normalizedDrop.wholeEdgeVsEarliestBps, 400 / 323200 * 10000);
  close(unheld.earliestDrawdownPercent, 20);
  close(unheld.policies.normalizedDrop.drawdownChangePoints, -2);
});

test("funding flows do not create drawdown or value differences on a flat price path", () => {
  const { assumptions } = buildNormalizedWholePortfolio(fixture(10));
  for (const row of assumptions) {
    assert.equal(row.earliestDrawdownPercent, 0);
    assert.deepEqual(row.policies.normalizedDrop,
      { extraEdgeVsEarliestBps: 0, wholeEdgeVsEarliestBps: 0, drawdownChangePoints: 0 });
  }
});

test("the ledger refuses unbacked fills and errors in the reconciled extra value", () => {
  const input = fixture();
  input.days[1].netCapacityCents = 100;
  assert.throws(() => buildNormalizedWholePortfolio(input), /ordinary priority/);
  const mismatch = fixture();
  mismatch.earliest.markedFundCents++;
  assert.throws(() => buildNormalizedWholePortfolio(mismatch), /reconcile/);
});
