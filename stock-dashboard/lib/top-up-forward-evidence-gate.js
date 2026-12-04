const { isDate } = require("./drawdown-vxn-study");

const PRIMARY_MONTHS = 60;
const MIN_EDGE_PERCENT = 0.5;
const REVIEW = "candidate_for_independent_validation";
const EPS = 1e-8;
const PULLBACK_LEVELS = [7.5, 10], PULLBACK_DAYS = [1, 14, 28];

const INDEX_REVIEW = ["review15And20", "review10To20", "monthly10"];
const SPECS = {
  indexReview: { sourceGroup: "ndx_close_archive", baseline: "arrival", candidates: ["calendarReserve", ...INDEX_REVIEW] },
  indexDip: { sourceGroup: "ndx_close_archive", baseline: "arrival", fixed: "fixedWait22", candidates: ["localDip3"] },
  cathay: { sourceGroup: "cathay_rmb_archive", baseline: "earliest", fixed: "fixedSplit22", candidates: ["localDip3"] },
  southern: { sourceGroup: "southern_i_rmb_archive", baseline: "earliest", fixed: "fixedSplit22", candidates: ["localDip3"] },
  southernPostDrop: { sourceGroup: "southern_i_rmb_archive", baseline: "earliest", fixed: "fixedWaitOne", candidates: ["postDropWaitOne"] },
  southernNormalized: { sourceGroup: "southern_i_rmb_archive", baseline: "earliest", fixed: "fixedWaitOne",
    extraControl: "matchedFrequencyDrop", candidates: ["normalizedDrop"] }
};

function evidenceCohort(key, { protocolId, report, start = report?.start, sourceVerified, sourceGap = null }) {
  const { sourceGroup, baseline, fixed, extraControl, candidates } = SPECS[key];
  const primary = report?.horizons.find(({ months }) => months === PRIMARY_MONTHS);
  const mark = primary?.asOfMark ?? primary?.markDate ?? null;
  const result = candidates.map((candidate) => {
    const fixedControl = key === "indexReview" && INDEX_REVIEW.includes(candidate) ? "calendarReserve" : fixed ?? null;
    const status = (state, fields = {}) => ({ candidate, baseline, fixedControl,
      ...(extraControl ? { extraControl } : {}), state, ...fields });
    if (!sourceVerified || (sourceGap && (!isDate(sourceGap.date) || !mark || sourceGap.date <= mark))) {
      return status("source_verification_pending");
    }
    if (primary?.status === "unmatched_principal") return status("unmatched_principal");
    if (primary?.status !== "mature") return status("awaiting_mature_window");
    if (primary.fundedMonths !== PRIMARY_MONTHS || !isDate(mark) || !isDate(report.through) || mark > report.through ||
        (start && (!isDate(start) || start >= mark || (report.start && report.start !== start)))) {
      return status("invalid_primary_mark");
    }
    const arms = primary.outcomes ?? primary.policies;
    const armKeys = [baseline, candidate, ...(fixedControl ? [fixedControl] : []), ...(extraControl ? [extraControl] : [])];
    const paired = armKeys.map((name) => {
      const row = arms?.[name];
      return { capital: row?.principalCents ?? row?.contributions, invested: row?.investedCents,
        value: row?.valueCents ?? row?.endingValueCents };
    });
    const [reference, challenger, control, extra] = paired;
    if (!Number.isSafeInteger(reference.capital) || reference.capital <= 0 || paired.some(({ capital, invested }) =>
      capital !== reference.capital || invested !== capital)) return status("unmatched_principal");
    if (paired.some(({ value }) => !Number.isFinite(value) || value <= 0)) return status("invalid_primary_mark");
    const edgeVsEarliestPercent = (challenger.value / reference.value - 1) * 100;
    const edgeVsFixedPercent = control ? (challenger.value / control.value - 1) * 100 : null;
    const edgeVsExtraControlPercent = extra ? (challenger.value / extra.value - 1) * 100 : null;
    const frozenScreen = primary.outcomes ? primary.review : arms[candidate].review;
    const qualifies = frozenScreen === REVIEW && edgeVsEarliestPercent + EPS >= MIN_EDGE_PERCENT &&
      (edgeVsFixedPercent === null || edgeVsFixedPercent > EPS) && (!extra || edgeVsExtraControlPercent > EPS);
    return status(qualifies ? REVIEW : "did_not_clear_screen", { edgeVsEarliestPercent, edgeVsFixedPercent,
      ...(extra ? { edgeVsExtraControlPercent } : {}) });
  });
  return { key, protocolId, sourceGroup, primaryMonths: PRIMARY_MONTHS, fundedMonths: primary?.fundedMonths ?? 0,
    sampleStart: isDate(start) ? start : null, primaryMark: mark, sourceGap, candidates: result };
}

function pullbackCohort({ protocolId, report, start = report?.start, sourceVerified, sourceGap = null }) {
  const { candidateStatus } = require("./qdii-southern-pullback-forward");
  const primary = report?.horizons.find(({ months }) => months === PRIMARY_MONTHS);
  const mark = primary?.mark ?? null;
  const phases = PULLBACK_DAYS.map((day) => primary?.paydays?.[day]);
  const fundedMonths = Math.min(...phases.map((phase) => phase?.fundedMonths ?? 0));
  const candidates = PULLBACK_LEVELS.map((level) => {
    const info = { candidate: "pullback" + level, baseline: "earliest", fixedControl: "fixedWait22", extraControl: "bestNeutralRotation" };
    const result = (state, metrics = {}) => ({ ...info, state, ...metrics });
    if (!sourceVerified || (sourceGap && (!isDate(sourceGap.date) || !mark || sourceGap.date <= mark))) {
      return result("source_verification_pending");
    }
    if (primary?.maturity !== "ended") return result("awaiting_mature_window");
    if (!isDate(mark) || !isDate(report.through) || mark > report.through || !isDate(start) || start !== report.start || start >= mark) {
      return result("invalid_primary_mark");
    }
    const principal = phases[0]?.principalCents;
    const values = phases.map((phase) => phase?.thresholds?.[level]);
    if (!Number.isSafeInteger(principal) || principal <= 0 || phases.some((phase, i) => phase?.status !== "mature" ||
        phase.fundedMonths !== PRIMARY_MONTHS || phase.principalCents !== principal || values[i]?.investedCents !== principal)) {
      return result("unmatched_principal");
    }
    if (values.some((row) => !Number.isFinite(row.versusEarliestPercent) || !Number.isFinite(row.versusFixedPercent))) {
      return result("invalid_primary_mark");
    }
    const qualifies = values.every((row) => Number.isFinite(row.versusBestNeutralPercent) &&
      Number.isFinite(row.worstSingleCancellationPercent)) &&
      primary.candidates?.[level] === REVIEW && candidateStatus(primary.paydays, level, PRIMARY_MONTHS) === REVIEW;
    const weakest = (metric) => values.every((row) => Number.isFinite(row[metric]))
      ? Math.min(...values.map((row) => row[metric])) : null;
    return result(qualifies ? REVIEW : "did_not_clear_screen", {
      edgeVsEarliestPercent: weakest("versusEarliestPercent"), edgeVsFixedPercent: weakest("versusFixedPercent"),
      edgeVsExtraControlPercent: weakest("versusBestNeutralPercent"), aggregation: "weakest_funding_phase"
    });
  });
  return { key: "southernPullback", protocolId, sourceGroup: "southern_i_rmb_archive", primaryMonths: PRIMARY_MONTHS,
    fundedMonths, sampleStart: isDate(start) ? start : null, primaryMark: mark, sourceGap, candidates };
}

function nominationLineage(nominees, cohorts) {
  const byKey = new Map(cohorts.map((row) => [row.key, row]));
  const dates = [...new Set(cohorts.map(({ sampleStart }) => sampleStart).filter(Boolean))].sort();
  const archiveGroups = Object.fromEntries([...new Set(cohorts.map(({ sourceGroup }) => sourceGroup))].map((group) =>
    [group, cohorts.filter(({ sourceGroup }) => sourceGroup === group).map(({ key }) => key)]));
  return { scope: "archive_and_window_coverage_not_independent_validation", distinctKnownStarts: dates, archiveGroups,
    cohortsWithUnknownStart: cohorts.filter(({ sampleStart }) => !sampleStart).map(({ key }) => key),
    distinctUnderlyingMarkets: 1, nominations: nominees.map((candidate) => {
      const origin = byKey.get(candidate.cohort);
      const known = isDate(origin.sampleStart) && isDate(origin.primaryMark) && origin.sampleStart <= origin.primaryMark;
      return { ...candidate, from: origin.sampleStart, mark: origin.primaryMark,
        nextWindowMustStartAfter: known ? origin.primaryMark : null, requiresProspectiveLock: true,
        peers: nominees.filter((peer) => peer !== candidate).map((peer) => {
          const row = byKey.get(peer.cohort);
          const ready = known && isDate(row.sampleStart) && isDate(row.primaryMark) && row.sampleStart <= row.primaryMark;
          return { cohort: peer.cohort, candidate: peer.candidate,
            sameArchive: row.sourceGroup === origin.sourceGroup,
            outcomeWindow: !ready ? "unknown" : row.sampleStart <= origin.primaryMark && origin.sampleStart <= row.primaryMark
              ? "overlap" : "disjoint_not_independent_confirmation" };
        }) };
    }) };
}

function buildEvidenceGate(input) {
  const cohorts = Object.keys(SPECS).filter((key) => key !== "southernNormalized" || input[key])
    .map((key) => evidenceCohort(key, input[key]));
  if (input.southernPullback) cohorts.push(pullbackCohort(input.southernPullback));
  const nominees = cohorts.flatMap(({ key, protocolId, sourceGroup, candidates }) => candidates
    .filter(({ state }) => state === REVIEW).map(({ candidate }) => ({ cohort: key, protocolId, sourceGroup, candidate })));
  return { scope: "verified_forward_evidence_only_no_orders", baseline: "earliest_eligible_extra_execution",
    thresholdPercent: MIN_EDGE_PERCENT, state: nominees.length ? "independent_validation_required" : "keep_benchmark",
    productionChangeAuthorized: false, independentValidation: "not_assessed",
    sharedUnderlying: "NDX", nominees, lineage: nominationLineage(nominees, cohorts), cohorts };
}

module.exports = { buildEvidenceGate, evidenceCohort };
