const PAYDAYS = [1, 7, 14, 21, 28];
const EPS = 1e-8;
const edge = (policy) => policy?.edgeVsEarliestPercent;
const weakest = (ranges) => ranges.length && ranges.every(Number.isFinite) ? Math.min(...ranges) : null;

function classifyCandidate({ edges, omissions = [], earlierTrainingEdge = null }) {
  if (edges.length < 2 || !edges.every(Number.isFinite)) return "incomplete_history";
  if (edges.some((n) => n <= EPS)) return "not_positive_across_periods";
  const lower = weakest(omissions);
  if (earlierTrainingEdge !== null && !Number.isFinite(earlierTrainingEdge)) return "incomplete_earlier_training";
  if (earlierTrainingEdge !== null && earlierTrainingEdge <= EPS) return "earlier_training_did_not_transfer";
  if (lower === null) return "omission_check_incomplete";
  return lower <= EPS ? "fragile_to_one_decision" : "historical_shortlist_only";
}

function buildCandidateAudit({ paired, transfer, fomc, nq, readiness }) {
  if (paired.from !== "2015-01-01" || paired.through !== "2025-01-02" || transfer.trainingFrom !== "2015-01-01" ||
      transfer.trainingThrough !== "2019-12-31" || transfer.holdoutFrom !== "2025-01-01" ||
      transfer.through !== fomc.through || transfer.through !== nq.through ||
      readiness.evidenceGate?.scope !== "verified_forward_evidence_only_no_orders") throw new Error("Mismatched study periods or forward evidence");
  const candidates = PAYDAYS.flatMap((day) => {
    const t = transfer.paydays[day], profile = paired.paydays[day].bases.fundSameDates.fiveYearBlocks;
    const later = (key) => [edge(t.family.evaluation.cathay.policies[key]), edge(t.family.evaluation.southern.policies[key])];
    const make = (id, edges, omissions = [], earlierTrainingEdge = null) => {
      const worstOmissionPercent = weakest(omissions);
      return { id, day, edges, worstOmissionPercent,
        omissionReversesEdge: omissions.some((value) => Number.isFinite(value) && value <= EPS),
        earlierTrainingEdge, status: classifyCandidate({ edges, omissions, earlierTrainingEdge }) };
    };
    const normalized = make("normalized1", [...profile.map(edge), ...later("normalized1")], [
      ...profile.map((block) => weakest(block.omissions.map(edge))), null, null]);
    const vxn = [1, 3, 5].map((lag) => {
      const earlier = profile.map((b) => b.vxnShortSpan.spans.find((row) => row.lag === lag).conservativeLag1);
      return make(`vxn${lag}`, [...earlier.map(edge), ...later(`vxn${lag}`)], [...earlier.map((r) => r.omitOneRangePercent?.[0]), null, null]);
    });
    const regime = make("fiveDayDirection", [edge(t.family.ranking.full.policies.regime), ...later("regime")],
      [null, ...["cathay", "southern"].map((key) => t[key].policies.regime.omitOneWaitRangePercent?.[0])]);
    const conditional = ["fx", "leadership", "tracking"].flatMap((group) => Object.entries(t[group]).map(([lag, r]) => {
      const windows = [r.middleCathay, r.cathay, r.southern];
      const omits = windows.map((win) => {
        const omitted = win.omitOneChangeRangePoints?.[0];
        return Number.isFinite(omitted) ? edge(win.parent) + omitted : win.changed === 0 ? edge(win.augmented) : null;
      });
      const prior = group === "tracking" ? edge(r.olderFitForward.nextCathay.augmented) : null;
      return make(`${group}${lag}`, windows.map(({ augmented }) => edge(augmented)), omits, prior);
    }));
    const event = make("fomc1", [fomc.cathay2015to2019, fomc.cathay2020to2024, fomc.pairedFrom2025.cathay,
      fomc.pairedFrom2025.southern].map((r) => edge(r.paydays[day].event)));
    return [normalized, ...vxn, regime, ...conditional, event];
  });
  const allNq = nq.bases.announced.all;
  const screen = readiness.evidenceGate;
  return { scope: "bounded_historical_short_wait_registry_and_separate_forward_status", historicalThrough: transfer.through,
    baseline: screen.baseline, assessed: candidates.length,
    historyPositiveAcrossPeriods: candidates.filter(({ edges }) => edges.every((n) => Number.isFinite(n) && n > EPS)).length,
    historyShortlist: candidates.filter(({ status }) => status === "historical_shortlist_only").map(({ id, day }) => ({ id, day })),
    candidates, nq: { status: "no_intraday_evidence_in_nav_only_study", dates: allNq.allUniqueDates.pairedDates,
      historicalPerfectTimingCeilingPercent: Object.values(allNq.byFundingSchedule).map((r) => edge(r.sharedQueue?.policies?.allDatesBest)) },
    forward: { asOf: readiness.asOf, validationSessions: readiness.market.validationSessions,
      thresholdPercent: screen.thresholdPercent, state: screen.state, nominees: screen.nominees, cohorts: screen.cohorts.map((cohort) =>
        ({ key: cohort.key, fundedMonths: cohort.fundedMonths, candidates: cohort.candidates.map(({ candidate, state }) => ({ candidate, state })) })) },
    productionChangeAuthorized: false };
}

module.exports = { buildCandidateAudit, classifyCandidate };
