import refresh from "../scripts/study-top-up-forward-refresh.js";
import forward from "./top-up-forward.js";
import dates from "./drawdown-vxn-study.js";

const SHANGHAI_OFFSET = 8 * 3600000;
const localDay = (time) => new Date(time + SHANGHAI_OFFSET).toISOString().slice(0, 10);

const eodReference = (status, close = null) => ({ status, close, countsAsPreReceiptFred: false,
  requiresIndependentFredReconciliation: true, requiresSameDayFundEvidence: true });

export async function probeCandidateNdx(window, { clock = Date.now, fetchCsv = refresh.fetchFredCsv, fetchEod } = {}) {
  const { nextCandidate: candidate, candidateClose } = window ?? {};
  const required = candidate?.expectedUsCloseDate ?? null;
  const result = (status, latest = null) => ({ status, candidateDate: candidate?.date ?? null,
    requiredCloseDate: required, latestSourceDate: latest, writesEvidence: false, countsAsCutoffEvidence: false,
    confirmsFundAvailability: false });
  const start = clock();
  const scheduled = Date.parse(candidate?.scheduledUsCloseShanghai), cutoff = Date.parse(candidate?.protocolLatestCutoffShanghai);
  if (window?.alignment !== "reports_current" || !dates.isDate(required) || candidateClose?.expectedDate !== required ||
      !dates.isDate(candidate?.date) || required >= candidate.date || !Number.isFinite(start) ||
      !Number.isFinite(scheduled) || !Number.isFinite(cutoff) || scheduled >= cutoff) {
    return result("candidate_window_unverified");
  }
  if (candidate.date !== localDay(start) || start >= cutoff) return result("not_in_same_day_collection_window");
  if (start < scheduled) return result("awaiting_prior_us_close");
  if (candidateClose.status === "verified_prior_close_archived") return result("already_verified_no_probe_needed");
  if (candidateClose.status !== "awaiting_verified_archive") return result("candidate_window_unverified");

  let status, latest = null;
  try {
    const bytes = await fetchCsv(required);
    latest = forward.parseFredNdxCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).at(-1)?.date ?? null;
    status = latest === required ? "source_contains_required_close" :
      latest && latest < required ? "source_missing_required_close" : "unverified_source_response";
    if (status === "unverified_source_response") latest = null;
  } catch (error) {
    status = error instanceof refresh.FredUnavailableError ? "source_unreachable" : "unverified_source_response";
  }
  const inside = (time, since) => Number.isFinite(time) && time >= since && time < cutoff && localDay(time) === candidate.date;
  const afterFred = clock();
  if (!inside(afterFred, start)) {
    return result("recheck_after_window_boundary");
  }
  if (!fetchEod || !["source_missing_required_close", "source_unreachable"].includes(status)) return result(status, latest);
  if (!dates.isDate(candidateClose.archivedThrough) || candidateClose.earlierGap !== null ||
      latest && latest !== candidateClose.archivedThrough) {
    return { ...result(status, latest), officialEodReference: eodReference("not_a_verified_single_close_gap") };
  }
  let fallback;
  try {
    const { close } = await fetchEod(required);
    fallback = close?.date === required && Number.isFinite(close.adjustedClose) && close.adjustedClose > 0 ?
      eodReference("official_eod_reference_only", { date: close.date, adjustedClose: close.adjustedClose }) :
      eodReference("official_eod_unverified");
  } catch {
    fallback = eodReference("official_eod_unverified");
  }
  if (!inside(clock(), afterFred)) return result("recheck_after_window_boundary");
  return { ...result(status, latest), officialEodReference: fallback };
}

export function bindCandidateNdxProbe(window, probe) {
  if (window.alignment === "reports_current" && window.nextCandidate?.date === probe.candidateDate &&
      window.nextCandidate?.expectedUsCloseDate === probe.requiredCloseDate) return { ...window, ndxProbe: probe };
  const { officialEodReference, ...rest } = probe;
  return { ...window, ndxProbe: { ...rest, status: "candidate_window_unverified", latestSourceDate: null,
    ...(officialEodReference ? { officialEodReference: eodReference("candidate_window_unverified") } : {}) } };
}
