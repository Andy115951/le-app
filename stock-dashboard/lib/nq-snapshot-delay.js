const { buildNqSouthernSample, timingEnvelope } = require("./nq-southern-sample-plan");

const DELAY_MINUTES = [0, 5, 10, 15, 20];
const RECEIPT_LEADS = [0, 5, 10, 15];

function restrictedBounds(plans, impossibleDates) {
  const forced = plans.filter(({ date, fixedEdgePercent }) => impossibleDates.has(date) && Number.isFinite(fixedEdgePercent));
  if (forced.some(({ scored }) => scored)) throw new Error("An impossible quote window cannot supply a measured decision");
  const revised = plans.map((plan) => impossibleDates.has(plan.date) ? { ...plan, scored: true, policyEdgePercent: 0 } : plan);
  const { pairedDates, knownDecisions, missingDecisions, possibleMeanVsEarliestPercent, possibleMeanVsFixedWaitPoints,
    possibleMeanVsPriorCloseDropPoints } = timingEnvelope(revised);
  return { pairedDates, measuredDecisions: knownDecisions - forced.length, forcedEarliestDates: forced.length,
    unknownReachableDates: missingDecisions, possibleMeanVsEarliestPercent, possibleMeanVsFixedWaitPoints, possibleMeanVsPriorCloseDropPoints };
}

function auditNqSnapshotDelay(inputs) {
  const scenarios = RECEIPT_LEADS.map((receiveMinutesBeforeCutoff) => {
    const reports = DELAY_MINUTES.map((delayMinutes) => {
      const sampled = buildNqSouthernSample({ ...inputs, minimumQuoteDelayMinutes: delayMinutes, receiveMinutesBeforeCutoff });
      const widths = sampled.plans.map(({ snapshot }) => {
        const start = Date.parse(snapshot.observedFrom);
        const end = Math.min(Date.parse(snapshot.observedThrough), Date.parse(snapshot.availableThrough) - delayMinutes * 60_000);
        return (end - start) / 1000;
      });
      const impossible = new Set(sampled.plans.flatMap(({ date }, i) => widths[i] < 0 ? [date] : []));
      const bounds = (plans) => restrictedBounds(plans, impossible);
      return { delayMinutes, plannedDates: widths.length, positiveWidthDates: widths.filter((s) => s > 0).length,
        boundaryOnlyDates: widths.filter((s) => s === 0).length, impossibleDates: impossible.size,
        maxIntersectionSeconds: Math.max(0, ...widths), observedDecisions: sampled.coverage.scored,
        reachableDecisionBounds: { allUniqueDates: bounds(sampled.plans),
          byFundingSchedule: Object.fromEntries([1, 14, 28].map((day) =>
            [day, bounds(sampled.plans.filter(({ schedules }) => schedules.includes(day)))])) } };
    });
    if (reports.some((row, i) => i && row.observedDecisions > reports[i - 1].observedDecisions)) {
      throw new Error("Additional quote delay cannot create previously unavailable decisions");
    }
    return { receiveMinutesBeforeCutoff, reports };
  });
  return { scope: "hypothetical_minimum_latency_on_original_windows_not_delivery_or_license_proof",
    usesProvidedEvidence: inputs.evidence !== undefined, authorizesChange: false,
    reports: scenarios[0].reports, earlierReceiptScenarios: scenarios.slice(1) };
}

module.exports = { auditNqSnapshotDelay };
