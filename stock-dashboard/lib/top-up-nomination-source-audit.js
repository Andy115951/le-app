const { isDate } = require("./drawdown-vxn-study");
const { auditCaptureLineage } = require("./top-up-capture-lineage-audit");

const DAY = 86400000;
const DATES = { cathay_rmb_archive: "160213", southern_i_rmb_archive: "021000" };
const FRED_ONLY = new Set(["southernPullback"]);

function auditFundWindow({ archive, start, mark, links, requireFred }) {
  const counts = { openings: 0, closures: 0, priorFred: 0, reconciledNasdaqEod: 0 };
  let firstSourceIssue = null, firstPendingReconciliation = null, firstNonBackfillableTimingGap = null,
    firstMissingPublishedNav = null;
  const result = (status, gap = null) => ({ status, counts, firstGap: gap,
    firstSourceGap: firstSourceIssue?.gap ?? null, firstPendingReconciliation, firstNonBackfillableTimingGap, firstMissingPublishedNav });
  if (!Array.isArray(archive?.receipts) || !isDate(start) || !isDate(mark) || mark < start) return result("verification_unavailable");
  const sourceGap = archive.firstUnarchived;
  if (sourceGap && !isDate(sourceGap.date)) return result("verification_unavailable");
  const valuations = new Set(), availability = new Map();
  for (const { entry } of archive.receipts) {
    if (entry.kind === "nav") valuations.add(entry.date);
    if (entry.kind === "open" || entry.kind === "closed") availability.set(entry.date, entry.kind);
  }
  const byOpen = new Map(links?.map((link) => [link.date, link]));
  const recordSourceIssue = (status, date, reason) => {
    const gap = { date, reason };
    firstSourceIssue ??= { status, gap };
    if (reason === "missing_open_or_closed_receipt" || reason === "no_pre_receipt_capture") {
      firstNonBackfillableTimingGap ??= gap;
    }
  };
  for (let t = Date.parse(start); t <= Date.parse(mark); t += DAY) {
    const day = new Date(t), week = day.getUTCDay();
    const date = day.toISOString().slice(0, 10), state = availability.get(date);
    if (sourceGap && sourceGap.date <= date) {
      recordSourceIssue("source_gap", sourceGap.date, "source_archive_prefix_incomplete");
      break;
    }
    if (week === 0 || week === 6) continue;
    if (!state) { recordSourceIssue("source_gap", date, "missing_open_or_closed_receipt"); continue; }
    if (state === "closed") { counts.closures++; continue; }
    counts.openings++;
    if (!valuations.has(date)) firstMissingPublishedNav ??= { date, reason: "published_nav_missing" };
    const link = byOpen.get(date);
    if (link?.status === "linked_to_saved_inputs") { counts.priorFred++; continue; }
    if (!link) { recordSourceIssue("verification_unavailable", date, "prior_market_lineage_unavailable"); continue; }
    if (!requireFred && link.nasdaqEod?.sourceVerified) {
      if (link.nasdaqEod.fredStatus === "matched") { counts.reconciledNasdaqEod++; continue; }
      if (link.nasdaqEod.fredStatus === "waiting_for_fred") {
        firstPendingReconciliation ??= { date, reason: "nasdaq_eod_awaiting_reconciliation" };
        continue;
      }
      if (link.nasdaqEod.fredStatus === "fred_mismatch") {
        recordSourceIssue("source_gap", date, "nasdaq_eod_not_reconciled");
        continue;
      }
    }
    recordSourceIssue("source_gap", date, link.status);
  }
  if (firstSourceIssue) return result(firstSourceIssue.status, firstSourceIssue.gap);
  if (firstPendingReconciliation) return result("market_reconciliation_pending", firstPendingReconciliation);
  if (firstMissingPublishedNav) return result("valuation_pending", firstMissingPublishedNav);
  return counts.openings ? result("sample_sources_verified_not_independent_confirmation") : result("verification_unavailable");
}

function auditTopUpObservedFundSources({ asOf, archiveVerified, qdiiArchives, captureHistory, market }) {
  const scope = "read_only_observed_fund_source_coverage_not_forward_scores";
  const reports = (status, funds = []) => ({ scope, status, funds, createsScore: false, authorizesChange: false });
  if (!archiveVerified || !Array.isArray(qdiiArchives) || !Array.isArray(market) || !market.length) {
    return reports("verification_unavailable");
  }
  const shanghai = Date.parse(asOf) + 8 * 3600000;
  if (!Number.isFinite(shanghai)) return reports("verification_unavailable");
  const through = new Date(shanghai - DAY).toISOString().slice(0, 10);
  const lineage = captureHistory?.length ? auditCaptureLineage({ captureHistory, qdiiArchives, market }).cohorts : [];
  const funds = qdiiArchives.flatMap(({ protocol, archive }) => {
    const links = lineage.find(({ protocolId }) => protocolId === protocol.id)?.opens;
    return (protocol.shareCode === "021000" ? ["ordinary", "pre_receipt_fred_only"] : ["ordinary"]).map((requirements) => {
      const identity = { shareCode: protocol.shareCode, requirements, start: protocol.start, through: null };
      if (through < protocol.start) return { ...identity, status: "awaiting_completed_trial_day" };
      return { ...identity, through, ...auditFundWindow({ archive, start: protocol.start, mark: through, links,
        requireFred: requirements === "pre_receipt_fred_only" }) };
    });
  });
  return reports(funds.some((row) => row.through) ? "checked_completed_days" : "awaiting_completed_trial_day", funds);
}

function auditTopUpNominationSources({ gate, qdiiArchives, captureHistory, market }) {
  const status = (nominees, verified) => ({ scope: "read_only_nomination_source_audit_not_independent_validation",
    state: nominees.length ? "review_required" : "no_nominations_to_audit", nominees, nomineesWithVerifiedFundSources: verified,
    authorizesChange: false, createsScore: false });
  if (!gate.nominees.length) return status([], 0);
  const history = Array.isArray(captureHistory) && captureHistory.length ?
    auditCaptureLineage({ captureHistory, qdiiArchives, market }).cohorts : [];
  const nominees = gate.nominees.map(({ cohort, candidate, sourceGroup }) => {
    const shareCode = DATES[sourceGroup] ?? null;
    const window = gate.cohorts.find((row) => row.key === cohort && row.sourceGroup === sourceGroup);
    const details = { cohort, candidate, shareCode, start: window?.sampleStart ?? null, mark: window?.primaryMark ?? null };
    if (sourceGroup === "ndx_close_archive") return { ...details, status: "fund_receipt_audit_not_applicable" };
    const fund = qdiiArchives.find(({ protocol }) => protocol.shareCode === shareCode);
    const link = history.find(({ protocolId }) => protocolId === fund?.protocol.id);
    return { ...details, ...auditFundWindow({ archive: fund?.archive, start: details.start, mark: details.mark,
      links: link?.opens, requireFred: FRED_ONLY.has(cohort) }) };
  });
  return status(nominees, nominees.filter(({ status }) => status === "sample_sources_verified_not_independent_confirmation").length);
}

module.exports = { auditFundWindow, auditTopUpNominationSources, auditTopUpObservedFundSources };
