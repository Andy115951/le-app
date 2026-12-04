const test = require("node:test");
const assert = require("node:assert/strict");
const { auditShortGateHistory, followups } = require("../lib/top-up-short-gate-history");
const model = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const postDrop = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");
const normalized = require("../research-protocols/qdii-southern-normalized-forward-v1.json");

const candidate = (from, mark, status, edgeVsEarliestPercent, nominated = false) =>
  ({ from, mark, status, edgeVsEarliestPercent, nominated });

test("a followup starts strictly after settlement and cannot skip a failed next block", () => {
  const rows = [
    candidate("2030-01-01", "2035-02-01", "mature", 1, true),
    candidate("2035-01-01", "2040-02-01", "mature", 1, true),
    candidate("2036-01-01", "2041-02-01", "unmatched_principal", null),
    candidate("2037-01-01", "2042-02-01", "mature", -1),
    candidate("2041-01-01", "2044-01-01", "provisional", null)
  ];
  const paired = followups(rows);
  assert.equal(paired.length, 2);
  assert.deepEqual(paired[0], { first: rows[0].from, firstMark: rows[0].mark, firstNominated: true,
    next: rows[2].from, nextStatus: "unmatched_principal", nextEdgeVsEarliestPercent: null, nextNominated: false });
  assert.equal(paired[1].nextStatus, "provisional");
});

function prices() {
  const first = Date.parse("2028-01-01");
  return Array.from({ length: 8 * 365 }, (_, i) => ({
    date: new Date(first + i * 86400000).toISOString().slice(0, 10),
    adjustedClose: 100 - i % 17, nav: 1, headroom: Infinity, minOrderCents: 100
  }));
}

test("the exact historical scorer keeps provisional and unmatched windows out of the denominators", () => {
  const market = prices(), from = "2029-01-01";
  const rows = market.filter(({ date }) => date >= from);
  const report = auditShortGateHistory({ market, rows, from, model, postDrop, normalized });
  assert.ok(report.firstAfterDrop.summary.matureWindows > 0);
  for (const type of [report.firstAfterDrop, report.volatilityNormalized]) {
    assert.equal(type.summary.positiveWindows, 0);
    assert.equal(type.summary.nominations, 0);
    assert.ok(type.windows.some(({ status }) => status === "provisional"));
    assert.ok(type.windows.some(({ status }) => status === "mature"));
  }
  const notFunded = rows.map((row) => ({ ...row, headroom: 0 }));
  const blocked = auditShortGateHistory({ market, rows: notFunded, from, model, postDrop, normalized });
  assert.equal(blocked.firstAfterDrop.summary.matureWindows, 0);
  assert.ok(blocked.firstAfterDrop.summary.unmatchedWindows > 0);
  assert.equal(blocked.volatilityNormalized.summary.best, null);
  assert.ok(blocked.volatilityNormalized.summary.unmatchedWindows > 0);
});

test("missing an entire funding month cannot be scored as a full 60-month block", () => {
  const market = prices(), from = "2029-01-01";
  const rows = market.filter(({ date }) => date >= from && !date.startsWith("2030-03"));
  assert.throws(() => auditShortGateHistory({ market, rows, from, model, postDrop, normalized }), /nominal funding months/);
});
