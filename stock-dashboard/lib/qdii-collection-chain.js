const { auditCaptureLineage } = require("./top-up-capture-lineage-audit");

const CLOCK_LIMIT = "15:00";

function buildQdiiCollectionChain({ protocol, archive, market, checked, today, nowLocal, priorClose, todayAction, captureHistory }) {
  const current = archive.receipts.find(({ entry }) => entry.date === today && (entry.kind === "open" || entry.kind === "closed"));
  const sourceUnverified = Boolean(archive.firstUnarchived);
  const canAudit = !sourceUnverified && Array.isArray(captureHistory) && captureHistory.length > 0;
  const lineage = canAudit ? auditCaptureLineage({ market, captureHistory, qdiiArchives: [{ protocol, archive }] }).cohorts[0] : null;
  const openLink = current?.entry.kind === "open" ? lineage?.opens.find(({ date }) => date === today) : null;
  const firstGap = lineage?.opens.find(({ status }) => status !== "linked_to_saved_inputs");
  const cutoff = current?.entry.kind === "open" ? current.entry.cutoffLocal : null;
  const priorDate = priorClose?.expectedDate ?? null;
  const missingDate = priorDate ? checked.waitingForConfirmedCloses.find((date) => date <= priorDate) ?? null : null;
  const witnessed = canAudit && !!priorDate && captureHistory.some(({ through, status }) =>
    through >= priorDate && status === "verified_saved_inputs");

  let status = todayAction;
  if (todayAction === "availability_recorded") {
    status = !openLink ? "opening_fred_link_unverified" : openLink.status !== "linked_to_saved_inputs" ?
      "recorded_opening_has_fred_link_gap" : priorClose?.status !== "available" || missingDate || openLink.priorCloseDate !== priorDate ?
        "opening_prior_calendar_not_reconciled" : "opening_linked_to_fred_inputs";
  } else if (todayAction === "check_channel_cutoff_and_capture") {
    status = priorClose?.status === "calendar_unverified" ? "verify_calendar" : !canAudit ? "verify_saved_market_inputs" :
      priorClose?.status !== "available" || missingDate || !witnessed ? "archive_prior_close_before_opening_receipt" :
        "verify_fund_availability_and_actual_cutoff";
  }
  return { status, expectedPriorCloseDate: priorDate, earlierCloseGap: missingDate,
    confirmedChannelCutoffLocal: cutoff, protocolLatestCutoffLocal: CLOCK_LIMIT,
    channelCutoffElapsed: cutoff ? nowLocal >= cutoff : null,
    currentAvailability: sourceUnverified ? "unverified" : current?.entry.kind ?? "not_recorded",
    openFredLinkStatus: current?.entry.kind === "open" ? openLink?.status ?? "verification_unavailable" : null,
    firstOpenFredLinkGap: firstGap ? { date: firstGap.date, reason: firstGap.status } : null,
    fredLinkAuditAvailable: Boolean(lineage),
    canBackdateOpening: false, createsScore: false };
}

module.exports = { buildQdiiCollectionChain };
