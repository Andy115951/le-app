const assert = require("node:assert/strict");
const test = require("node:test");
const { buildEvidenceGate, evidenceCohort } = require("../lib/top-up-forward-evidence-gate");

const review = "candidate_for_independent_validation";
const mark = "2032-02-02";
const nominal = (valueCents, investedCents = 240000) => ({ valueCents, investedCents, principalCents: 240000 });
const primary = (overrides = {}) => ({
  months: 60, status: "mature", fundedMonths: 60, markDate: mark, review,
  outcomes: { earliest: nominal(250000), fixedSplit22: nominal(250500), localDip3: nominal(252000) },
  ...overrides
});
const cohort = (horizon, overrides = {}) => ({
  protocolId: "synthetic-protocol", report: { through: mark, horizons: [horizon] },
  sourceVerified: true, ...overrides
});
const state = (input) => evidenceCohort("cathay", input).candidates[0];

test("a mature fund report cannot nominate a policy that has not invested the same principal", () => {
  const horizon = primary();
  horizon.outcomes.localDip3.investedCents -= 1000;
  const result = state(cohort(horizon));
  assert.equal(result.state, "unmatched_principal");
  assert.ok(!Object.hasOwn(result, "edgeVsEarliestPercent"));
  horizon.outcomes.localDip3.investedCents += 1000;
  assert.equal(state(cohort(horizon)).state, review);
});

test("a primary result must clear the numerical threshold and beat the fixed comparator", () => {
  const horizon = primary();
  horizon.outcomes.localDip3 = nominal(251249);
  assert.equal(state(cohort(horizon)).state, "did_not_clear_screen");
  horizon.outcomes.localDip3 = nominal(251250);
  assert.equal(state(cohort(horizon)).state, review);
  horizon.outcomes.fixedSplit22 = nominal(251250);
  assert.equal(state(cohort(horizon)).state, "did_not_clear_screen");
  horizon.outcomes.fixedSplit22 = nominal(250000);
  horizon.review = "no_adoption";
  assert.equal(state(cohort(horizon)).state, "did_not_clear_screen");
});

test("insufficient, provisional, or unverified data cannot turn into a return comparison", () => {
  assert.equal(state(cohort(primary({ status: "provisional" }))).state, "awaiting_mature_window");
  assert.equal(state(cohort(primary({ fundedMonths: 59 }))).state, "invalid_primary_mark");
  assert.equal(state(cohort(primary(), { sourceVerified: false })).state, "source_verification_pending");
  assert.equal(state(cohort(primary(), { sourceGap: { date: mark } })).state, "source_verification_pending");
  assert.equal(state(cohort(primary(), { sourceGap: { date: "2032-02-03" } })).state, review);
  assert.equal(state(cohort(primary(), { report: { through: "2032-02-01", horizons: [primary()] } })).state,
    "invalid_primary_mark");
});

test("nominees on a common underlying are not confirmations or production authorizations", () => {
  const pending = cohort(primary({ status: "provisional" }));
  const passing = cohort(primary());
  const postDrop = cohort(primary({ outcomes: { earliest: nominal(250000),
    fixedWaitOne: nominal(250500), postDropWaitOne: nominal(252000) } }));
  const report = buildEvidenceGate({
    indexReview: pending, indexDip: pending, cathay: passing, southern: passing, southernPostDrop: postDrop
  });
  assert.equal(report.state, "independent_validation_required");
  assert.equal(report.nominees.length, 3);
  assert.equal(new Set(report.nominees.map(({ sourceGroup }) => sourceGroup)).size, 2);
  assert.equal(report.independentValidation, "not_assessed");
  assert.equal(report.productionChangeAuthorized, false);
});

test("the normalized challenger cannot qualify if it fails the matched-frequency control", () => {
  const outcomes = { earliest: nominal(250000), fixedWaitOne: nominal(250500),
    matchedFrequencyDrop: nominal(252100), normalizedDrop: nominal(252000) };
  const result = () => evidenceCohort("southernNormalized", cohort(primary({ outcomes }))).candidates[0];
  assert.equal(result().state, "did_not_clear_screen");
  outcomes.matchedFrequencyDrop = nominal(251000, 239990);
  assert.equal(result().state, "unmatched_principal");
  outcomes.matchedFrequencyDrop = nominal(251000);
  assert.equal(result().state, review);
});

test("overlap is inclusive of settlement day even across archives, and a disjoint window is not confirmation", () => {
  const dated = (sample, start, through) => cohort({ ...sample, markDate: through }, {
    report: { start, through, horizons: [{ ...sample, markDate: through }] }
  });
  const pending = cohort(primary({ status: "provisional" }));
  const report = buildEvidenceGate({ indexReview: pending, indexDip: pending,
    cathay: dated(primary(), "2026-12-01", mark),
    southern: dated(primary(), mark, "2037-04-01"),
    southernPostDrop: dated(primary({ outcomes: { earliest: nominal(250000), fixedWaitOne: nominal(250500),
      postDropWaitOne: nominal(252000) } }), "2032-02-03", "2037-04-01") });
  const cathay = report.lineage.nominations.find(({ cohort: key }) => key === "cathay");
  assert.equal(cathay.nextWindowMustStartAfter, mark);
  assert.equal(cathay.requiresProspectiveLock, true);
  assert.deepEqual(cathay.peers.map(({ sameArchive, outcomeWindow }) => [sameArchive, outcomeWindow]),
    [[false, "overlap"], [false, "disjoint_not_independent_confirmation"]]);
  assert.equal(report.lineage.distinctUnderlyingMarkets, 1);
  assert.equal(report.productionChangeAuthorized, false);
});

test("the pullback gate requires matched principal and every phase and frozen control", () => {
  const pending = cohort(primary({ status: "provisional" }));
  const threshold = () => ({ investedCents: 240000, versusEarliestPercent: 0.6, versusFixedPercent: 0.2,
    versusBestNeutralPercent: 0.1, worstSingleCancellationPercent: 0.1, triggerQuarters: 5 });
  const paydays = Object.fromEntries([1, 14, 28].map((day) => [day, { fundedMonths: 60, principalCents: 240000,
    status: "mature", thresholds: { 7.5: threshold(), 10: threshold() } }]));
  const pullback = { sourceVerified: true, protocolId: "synthetic-pullback",
    report: { start: "2026-12-01", through: mark, horizons: [{ months: 60, mark, maturity: "ended", paydays,
      candidates: { 7.5: review, 10: review } }] } };
  const run = () => buildEvidenceGate({ indexReview: pending, indexDip: pending, cathay: pending, southern: pending,
    southernPostDrop: pending, southernPullback: pullback }).cohorts.at(-1).candidates;
  assert.equal(run()[0].state, review);
  paydays[14].thresholds[7.5].versusEarliestPercent = 0.49;
  paydays[28].thresholds[10].versusBestNeutralPercent = 0;
  assert.deepEqual(run().map(({ state }) => state), ["did_not_clear_screen", "did_not_clear_screen"]);
  assert.equal(run()[0].edgeVsEarliestPercent, 0.49);
  paydays[1].thresholds[10].investedCents--;
  assert.equal(run()[1].state, "unmatched_principal");
  pullback.sourceGap = { date: mark };
  assert.equal(run()[0].state, "source_verification_pending");
});
