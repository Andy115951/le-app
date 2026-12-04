const test = require("node:test");
const assert = require("node:assert/strict");
const { auditPullbackGateHistory, explainGate } = require("../lib/top-up-pullback-gate-audit");
const { candidateStatus } = require("../lib/qdii-southern-pullback-forward");
const protocol = require("../research-protocols/qdii-southern-pullback-forward-v1.json");

function scoringFixture() {
  const thresholds = { "7.5": { versusEarliestPercent: 0.61, versusFixedPercent: 0.1, versusBestNeutralPercent: 0.2,
    worstSingleCancellationPercent: 0.3, triggerQuarters: 6 } };
  const paydays = Object.fromEntries(protocol.paydays.map((day) => [day, { status: "mature", thresholds: structuredClone(thresholds) }]));
  return { months: 60, paydays, candidates: { "7.5": candidateStatus(paydays, 7.5, 60) } };
}

test("a positive result may miss the absolute hurdle without missing the other checks", () => {
  const report = scoringFixture();
  assert.equal(explainGate(report, 7.5, protocol).meetsFrozenGate, true);
  report.paydays[28].thresholds["7.5"].versusEarliestPercent = 0.3;
  report.candidates["7.5"] = candidateStatus(report.paydays, 7.5, 60);
  const result = explainGate(report, 7.5, protocol);
  assert.equal(result.checks.positiveAcrossPaydays, true);
  assert.equal(result.checks.minEdge, false);
  assert.equal(result.checks.beatsFixed, true);
  assert.equal(result.worstPaydayEdgePercent, 0.3);
  assert.equal(result.meetsFrozenGate, false);
});

test("reject a mismatched gate instead of silently granting a replay pass", () => {
  const report = scoringFixture();
  report.candidates["7.5"] = "no_adoption";
  assert.throws(() => explainGate(report, 7.5, protocol), /agrees with the frozen score/);
});

test("require all three funding schedules and keep the settlement tail in disjoint windows", () => {
  const from = "2030-01-01", through = "2037-10-01", dayMs = 86400000;
  const source = Date.parse("2029-01-01");
  const market = Array.from({ length: (Date.parse(through) - source) / dayMs + 1 }, (_, i) => ({
    date: new Date(source + i * dayMs).toISOString().slice(0, 10), adjustedClose: 100
  }));
  const rows = market.filter(({ date }) => date >= from)
    .map(({ date }) => ({ date, nav: 1, headroom: Infinity, minOrderCents: 100 }));
  const output = auditPullbackGateHistory({ market, rows, from, protocol,
    model: { budgetCents: 5000, reservePercent: 50, purchaseFeeBps: 0 } });
  assert.equal(output.rolling["7.5"].matureWindows, 3);
  assert.equal(output.rolling["7.5"].passFullGate, 0);
  assert.equal(output.rolling["7.5"].bestOfWorstPayday.worstPaydayEdgePercent, 0);
  assert.deepEqual(output.disjointStarts, ["2030-01-01"]);
  assert.equal(output.earliestImmature.from, "2033-01-01");
});
