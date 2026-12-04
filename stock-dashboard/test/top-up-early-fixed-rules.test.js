const test = require("node:test");
const assert = require("node:assert/strict");
const { replayEarlyFixedWindow } = require("../lib/top-up-early-fixed-rules");

const protocol = { waitSessions: 22, reservePercent: 50, ordinaryCents: 16000, purchaseFeeBps: 0 };
const market = [];
for (let i = 0; i < 440; i++) {
  const day = new Date(Date.UTC(2023, 0, 1 + i));
  if (!day.getUTCDay() || day.getUTCDay() === 6) continue;
  const date = day.toISOString().slice(0, 10);
  market.push({ date, adjustedClose: date === "2024-01-01" ? 80 : 100 });
}
const run = (lot) => replayEarlyFixedWindow({ market, protocol, from: "2024-01-01", through: "2024-03-10", lot });

test("fixed waits can be masked by the quota while the signal uses only prior closes", () => {
  const small = run(4000), large = run(80000);
  assert.deepEqual(small.fundingMonths, ["2024-01"]);
  assert.deepEqual(small.fundingMonths, large.fundingMonths);
  assert.equal(small.principalCents, 4000);
  assert.equal(large.principalCents, 80000);
  const [onTime, late] = small.results[0].access.map(({ rules }) => rules);
  assert.equal(onTime.drop2.waits, 0);
  assert.equal(late.drop2.waits, 1);
  assert.equal(onTime.fixedOne.changedFills, true);
  assert.ok(onTime.fixedOne.edgePercent < 0);
  assert.deepEqual(large.results[0].access[0].rules.fixedOne,
    { waits: 1, changedFills: false, edgePercent: 0, worstWithOneSkippedWait: 0 });
});

test("skipping one favorable wait keeps the same principal and marks a single-delay win down to zero", () => {
  const rebound = market.map((row) => row.date === "2024-01-01" ? { ...row, adjustedClose: 120 } : row);
  const { results, principalCents } = replayEarlyFixedWindow({
    market: rebound, protocol, from: "2024-01-01", through: "2024-03-10", lot: 4000
  });
  assert.equal(principalCents, 4000);
  assert.ok(results[0].access[0].rules.fixedOne.edgePercent > 0);
  assert.equal(results[0].access[0].rules.fixedOne.worstWithOneSkippedWait, 0);
});
