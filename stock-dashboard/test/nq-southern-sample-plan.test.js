const assert = require("node:assert/strict");
const test = require("node:test");
const { buildNqSouthernSample, equityCloseUtc, latestInWindow, timingEnvelope } = require("../lib/nq-southern-sample-plan");
const { auditNqSnapshotDelay } = require("../lib/nq-snapshot-delay");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const notice = "https://www.nffund.com/fixture";
const terms = {
  shareCode: "021000", from: "2030-01-01", through: "2030-04-30",
  limits: [{ effective: "2030-01-01", published: "2029-12-31", limitCents: 20000, source: notice }],
  nasdaqCalendar: { source: "https://www.nasdaq.com/fixture", closedDates: ["2030-01-01"] },
  mainlandCalendars: { sources: ["https://www.sse.com.cn/fixture", "https://www.szse.cn/fixture"], closedRanges: [] },
  fundCalendar: { source: notice, closedDates: [] }
};
const market = Array.from({ length: 154 }, (_, i) => {
  const date = new Date(Date.UTC(2029, 11, i + 1));
  return { date: date.toISOString().slice(0, 10), adjustedClose: 100 * 1.02 ** i };
}).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()) && date !== "2030-01-01");
const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose / 100 }));
const model = {
  cutoffShanghai: "13:30", lookbackMinutes: 15,
  contracts: [{ from: "2030-01-01", symbol: "NQH30" }, { from: "2030-03-14", symbol: "NQM30" }]
};
const input = { model, terms, protocol, market, nav };
const quote = (contract, window, price, fields = {}) =>
  ({ contract, price, observedAt: window.observedThrough, availableAt: window.observedThrough, ...fields });

test("US cash close uses New York DST and the configured early-close clock", () => {
  assert.equal(equityCloseUtc("2030-02-01"), "2030-02-01T21:00:00.000Z");
  assert.equal(equityCloseUtc("2030-07-03"), "2030-07-03T20:00:00.000Z");
  assert.equal(equityCloseUtc("2030-07-03", "13:00"), "2030-07-03T17:00:00.000Z");
});

test("an observation after cutoff or before the snapshot window is ineligible", () => {
  const window = {
    observedFrom: "2030-03-14T05:15:00.000Z",
    observedThrough: "2030-03-14T05:30:00.000Z",
    availableThrough: "2030-03-14T05:30:00.000Z"
  };
  assert.equal(latestInWindow([
    quote("NQM30", window, 100, { observedAt: "2030-03-14T05:14:59.999Z" }),
    quote("NQM30", window, 99, { availableAt: "2030-03-14T05:30:00.001Z" })
  ], window), undefined);
  const onBoundary = quote("NQM30", window, 100, { observedAt: window.observedFrom });
  assert.equal(latestInWindow([onBoundary], window), onBoundary);
});

test("an empty evidence set yields no scores; a roll date needs the same preselected contract at both times", () => {
  const baseline = buildNqSouthernSample(input);
  assert.equal(baseline.coverage.scored, 0);
  assert.equal(baseline.coverage.status, "awaiting_licensed_intraday_data");
  assert.equal(baseline.schedules[14].meanEdgeVsEarliestPercent, null);
  assert.equal(baseline.historicalDecisionBounds.allUniqueDates.missingDecisions, baseline.coverage.eligibleDates);
  const plan = baseline.plans.find(({ date }) => date === "2030-03-14");
  assert.equal(plan.contract, "NQM30");
  assert.equal(plan.snapshot.observedThrough, "2030-03-14T05:30:00.000Z");
  const getResult = (referenceContract, price, fields) => buildNqSouthernSample({
    ...input, evidence: { availabilityBasis: "timestamped_receipt", quotes: [
      quote(referenceContract, plan.reference, 100), quote("NQM30", plan.snapshot, price, fields)
    ] }
  });
  assert.equal(getResult("NQH30", 99).plans.find(({ date }) => date === plan.date).missing, "reference");
  assert.equal(getResult("NQM30", 99, { availableAt: "2030-03-14T05:30:00.001Z" }).coverage.scored, 0);
  const paired = getResult("NQM30", 99);
  const score = paired.plans.find(({ date }) => date === plan.date);
  assert.equal(paired.coverage.scored, 1);
  assert.equal(score.held, true);
  assert.ok(score.policyEdgePercent < 0);
  assert.equal(score.policyEdgePercent, score.fixedEdgePercent);
  assert.equal(paired.schedules[14].meanEdgeVsFixedOneDayPoints, 0);
  assert.equal(paired.historicalDecisionBounds.allUniqueDates.knownDecisions, 1);
  assert.equal(paired.historicalDecisionBounds.allUniqueDates.missingDecisions, baseline.coverage.eligibleDates - 1);
  assert.equal(paired.historicalDecisionBounds.allUniqueDates.oracleUpperVsEarliestPercent,
    baseline.historicalDecisionBounds.allUniqueDates.oracleUpperVsEarliestPercent);
  const untriggered = getResult("NQM30", 100).plans.find(({ date }) => date === plan.date);
  assert.equal(untriggered.held, false);
  assert.equal(untriggered.policyEdgePercent, 0);
});

test("missing quotes produce sharp NAV-only bounds rather than dropping favorable or unfavorable dates", () => {
  // The quoted decision is kept fixed while unquoted choices are exhaustively enumerated.
  const dates = [
    { fixedEdgePercent: 2, priorCloseDropEdgePercent: 2, scored: true, policyEdgePercent: 0 },
    { fixedEdgePercent: 4, priorCloseDropEdgePercent: 0 },
    { fixedEdgePercent: -8, priorCloseDropEdgePercent: -8 },
    { fixedEdgePercent: 0, priorCloseDropEdgePercent: 0 },
    { missing: "unequal_deployment" }
  ];
  const bound = timingEnvelope(dates);
  const possible = [0, 4].flatMap((a) => [-8, 0].map((b) => (a + b) / 4));
  assert.deepEqual(bound.possibleMeanVsEarliestPercent, [Math.min(...possible), Math.max(...possible)]);
  assert.deepEqual(bound.possibleMeanVsFixedWaitPoints, [-1.5, 1.5]);
  assert.deepEqual(bound.possibleMeanVsPriorCloseDropPoints, [-0.5, 2.5]);
  assert.equal(bound.oracleUpperVsEarliestPercent, 1.5);
  assert.equal(bound.missingDecisions, 3);
  assert.equal(bound.excludedUnequalDeploymentDates, 1);
  assert.equal(bound.lowerBeatsAllControls, false);
  assert.equal(bound.upperCanBeatAllControls, true);
});

test("bounds collapse with complete evidence, or stay null if no equal-capital date exists", () => {
  const complete = timingEnvelope([
    { fixedEdgePercent: 4, priorCloseDropEdgePercent: 0, scored: true, policyEdgePercent: 4 },
    { fixedEdgePercent: -2, priorCloseDropEdgePercent: 0, scored: true, policyEdgePercent: 0 }
  ]);
  assert.deepEqual(complete.possibleMeanVsEarliestPercent, [2, 2]);
  assert.equal(complete.lowerBeatsAllControls, true);
  const empty = timingEnvelope([{ missing: "unequal_deployment" }]);
  assert.equal(empty.possibleMeanVsEarliestPercent, null);
  assert.equal(empty.upperCanBeatAllControls, null);
});

test("Adding a minimum display delay narrows the original snapshot without erasing actual late receipt", () => {
  const blank = buildNqSouthernSample(input);
  const { contract, date, reference, snapshot } = blank.plans.find(({ date }) => date === "2030-03-14");
  const observedAt = date + "T05:20:00.000000001Z";
  const exact = quote(contract, snapshot, 100, { observedAt: snapshot.observedFrom, availableAt: snapshot.observedFrom });
  const near = quote(contract, snapshot, 98, { observedAt });
  assert.equal(latestInWindow([near], snapshot, 10), undefined);
  assert.equal(latestInWindow([exact], snapshot, 15), exact);
  assert.equal(latestInWindow([{ ...exact, availableAt: date + "T05:30:00.000000001Z" }], snapshot, 0), undefined);
  const evidence = { availabilityBasis: "licensed_feed_receive", quotes: [quote(contract, reference, 100), exact, near] };
  const report = auditNqSnapshotDelay({ ...input, evidence });
  assert.deepEqual(report.reports.map(({ maxIntersectionSeconds }) => maxIntersectionSeconds), [900, 600, 300, 0, 0]);
  assert.equal(report.reports[3].boundaryOnlyDates, blank.coverage.eligibleDates);
  assert.equal(report.reports[4].impossibleDates, blank.coverage.eligibleDates);
  assert.deepEqual(report.reports.map(({ observedDecisions }) => observedDecisions), [1, 1, 1, 1, 0]);
  assert.equal(buildNqSouthernSample({ ...input, evidence }).plans.find((row) => row.date === date).held, true);
  assert.equal(buildNqSouthernSample({ ...input, evidence, minimumQuoteDelayMinutes: 10 }).plans.find((row) => row.date === date).held, false);
  const publicGeometry = auditNqSnapshotDelay(input);
  assert(publicGeometry.reports.every(({ observedDecisions }) => observedDecisions === 0));
  assert.equal(publicGeometry.reports[4].reachableDecisionBounds.allUniqueDates.measuredDecisions, 0);
  assert.equal(publicGeometry.reports[4].reachableDecisionBounds.allUniqueDates.forcedEarliestDates, blank.coverage.eligibleDates);
  assert.deepEqual(publicGeometry.reports[4].reachableDecisionBounds.allUniqueDates.possibleMeanVsEarliestPercent, [0, 0]);
  assert.deepEqual(report.earlierReceiptScenarios.slice(0, 2).map(({ reports }) => reports[2].observedDecisions), [1, 0]);
  assert.equal(report.earlierReceiptScenarios[0].reports[2].boundaryOnlyDates, blank.coverage.eligibleDates);
  assert.equal(report.earlierReceiptScenarios[1].reports[2].impossibleDates, blank.coverage.eligibleDates);
  assert.deepEqual(report.earlierReceiptScenarios[1].reports[2].reachableDecisionBounds.byFundingSchedule[14].possibleMeanVsEarliestPercent,
    [0, 0]);
  const earlier = buildNqSouthernSample({ ...input, evidence, receiveMinutesBeforeCutoff: 5, minimumQuoteDelayMinutes: 10 });
  const used = earlier.plans.find((row) => row.date === date);
  assert.equal(used.snapshot.observedFrom, snapshot.observedFrom);
  assert.equal(used.snapshot.observedThrough, snapshot.observedThrough);
  assert.equal(used.snapshot.availableThrough, date + "T05:25:00.000Z");
  assert.equal(latestInWindow([{ ...exact, availableAt: date + "T05:25:00.000000001Z" }], used.snapshot, 10), undefined);
});
