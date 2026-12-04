const test = require("node:test");
const assert = require("node:assert/strict");
const { accessCases, checkMixedAccess } = require("../lib/top-up-day28-mixed-access");

test("miss paths are exhaustive for single and double misses without order duplicates", () => {
  const result = accessCases(30);
  assert.deepEqual(Object.values(result).map((group) => group.length), [1, 30, 435, 1]);
  assert.ok(result.twoMisses.every(([a, b]) => a < b));
  assert.equal(new Set(result.twoMisses.map((pair) => pair.join(","))).size, 435);
});

test("each late path scores only voluntary waits against the same later access dates", () => {
  const rows = Array.from({ length: 115 }, (_, i) => {
    const date = new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10);
    return { date, nav: i < 51 ? 1 : 2, grossCents: 20000, minOrderCents: 100, deposit: date.endsWith("-01") };
  });
  const choose = ({ date }) => date === "2024-01-29" ? 22 : 0;
  const output = checkMixedAccess({ rows, trainingThrough: "2023-12-31", from: "2024-01-01", lots: [80000],
    protocol: { ordinaryCents: 16000, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 },
    policies: { flexible: choose, veto: (row, offset) => offset ? 0 : choose(row) } });
  assert.deepEqual(output.months, ["2024-01", "2024-02"]);
  const { byPattern } = output;
  assert.equal(byPattern.onTime.policies.flexible[80000].ties, 1);
  const one = byPattern.oneMiss.policies.flexible[80000];
  assert.equal(one.negative, 1);
  assert.equal(one.ties, 1);
  assert.deepEqual(one.worst.missed, ["2024-01"]);
  assert.equal(byPattern.oneMiss.policies.veto[80000].ties, 2);
  assert.equal(byPattern.twoMisses.policies.veto[80000].ties, 1);
});
