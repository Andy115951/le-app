const test = require("node:test");
const assert = require("node:assert/strict");
const { buildCandidateAudit, classifyCandidate } = require("../lib/top-up-candidate-audit");

test("historical classification requires strictly positive complete windows", () => {
  assert.equal(classifyCandidate({ edges: [0.02] }), "incomplete_history");
  assert.equal(classifyCandidate({ edges: [0.02, null] }), "incomplete_history");
  assert.equal(classifyCandidate({ edges: [0.02, 0] }), "not_positive_across_periods");
  assert.equal(classifyCandidate({ edges: [0.02, -0.01] }), "not_positive_across_periods");
});

test("historical shortlist requires complete and positive omission checks", () => {
  const edges = [0.02, 0.03];
  assert.equal(classifyCandidate({ edges, omissions: [0.01, null] }), "omission_check_incomplete");
  assert.equal(classifyCandidate({ edges, omissions: [0.01, -0.01] }), "fragile_to_one_decision");
  assert.equal(classifyCandidate({ edges, omissions: [0.01, 0.02] }), "historical_shortlist_only");
});

test("when required, the earlier chronological train and validation cannot be bypassed", () => {
  const checks = { edges: [0.02, 0.03], omissions: [0.01, 0.02] };
  assert.equal(classifyCandidate({ ...checks, earlierTrainingEdge: NaN }), "incomplete_earlier_training");
  assert.equal(classifyCandidate({ ...checks, earlierTrainingEdge: -0.01 }), "earlier_training_did_not_transfer");
  assert.equal(classifyCandidate({ ...checks, earlierTrainingEdge: 0.01 }), "historical_shortlist_only");
});

test("the aggregate rejects a mismatched replay or unverified forward gate before scoring", () => {
  const paired = { from: "2015-01-01", through: "2025-01-02" };
  const transfer = { trainingFrom: "2015-01-01", trainingThrough: "2019-12-31", holdoutFrom: "2025-01-01", through: "2026-11-25" };
  const ready = { evidenceGate: { scope: "verified_forward_evidence_only_no_orders" } };
  const report = { paired, transfer, fomc: { through: transfer.through }, nq: { through: "2026-11-24" }, readiness: ready };
  assert.throws(() => buildCandidateAudit(report), /Mismatched study/);
  assert.throws(() => buildCandidateAudit({ ...report, nq: report.fomc, readiness: { evidenceGate: { scope: "historical" } } }), /Mismatched study/);
});
