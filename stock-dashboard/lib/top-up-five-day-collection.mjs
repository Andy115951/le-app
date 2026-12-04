import { buildVxnCapture } from "./vxn-local-evidence.mjs";
import { rankCapturedVxn } from "./vxn-local-rank.mjs";
import { parseVxnCsv } from "./vxn-trend.mjs";
import volatility from "./top-up-relative-volatility.js";
import availability from "./qdii-prior-close.js";
import forward from "./top-up-forward.js";
import { checkExistingFiveDayPair } from "./top-up-five-day-existing-pair.mjs";

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const shanghai = (iso) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString();
const decode = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const eligibleExchangeDay = (date, calendar) =>
  [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay()) && !calendar.closedDates.includes(date);

function checkScope({ asOf, observation, protocol }) {
  if (!Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString() !== asOf ||
      observation.start !== protocol.start || observation.scoringRegistration?.status !== "verified_pre_start_scoring") {
    throw new Error("Use the verified frozen observation and a canonical inspection time");
  }
}

function expectedVolatilityDay(priorDate, asOf, calendar) {
  return priorDate ? availability.checkPriorClose({ date: priorDate, asOf, calendar }).expectedDate : null;
}

export function previewFiveDaySourceFiles({ asOf, observation, protocol, calendar, market, candidate }) {
  checkScope({ asOf, observation, protocol });
  const today = shanghai(asOf).slice(0, 10), date = today < observation.start ? observation.start : today;
  const prior = availability.checkPriorClose({ date, asOf, calendar });
  const expectedBufferedDay = expectedVolatilityDay(prior.expectedDate, asOf, calendar);
  const result = (status, details = {}) => ({ scope: "read_only_historical_input_readiness_not_cutoff_evidence", status, asOf, date,
    expectedNdxCloseDate: prior.expectedDate, expectedBufferedDay, verifiedMarketThrough: market.marketThrough ?? null,
    ...details, authorizesChange: false });
  if (!expectedBufferedDay) return result("calendar_unverified");
  if (!eligibleExchangeDay(date, calendar)) return result("exchange_not_eligible");
  const vxn = parseVxnCsv(decode(candidate.vxn)), vix = volatility.parseVixCsv(decode(candidate.vix));
  const latest = { vxn: vxn.at(-1)?.date ?? null, vix: vix.at(-1)?.date ?? null };
  const vixDates = new Set(vix.map((row) => row.date));
  const common = vxn.filter((row) => row.date <= expectedBufferedDay && vixDates.has(row.date));
  const base = { latest, latestCommonThroughBuffer: common.at(-1)?.date ?? null };
  if (base.latestCommonThroughBuffer !== expectedBufferedDay) return result("required_buffered_session_missing", base);
  if (market.marketArchiveStatus !== "verified_offline_replay" || !market.marketInput) {
    return result("awaiting_verified_ndx_history", base);
  }
  // Only assess history up to the required buffer. The next NDX close is still needed for the live gate.
  const rank = rankCapturedVxn({ ...market.marketInput, observations: common, expectedDate: expectedBufferedDay });
  return result(rank.status === "ranked_from_cutoff_snapshot" ? "buffered_history_ready_preflight_only" : "buffered_history_not_verified",
    { ...base, rankStatus: rank.status, pairedLookbackObservations: rank.observations ?? null });
}

export function checkFiveDayCollection({ asOf, observation, protocol, calendar, market, fundArchive, candidate, pairDirectory }) {
  checkScope({ asOf, observation, protocol });
  if (candidate && (!TIME.test(candidate.cutoffLocal) || candidate.cutoffLocal > "15:00")) {
    throw new Error("Provide a stated channel cutoff no later than 15:00 Shanghai");
  }
  const local = shanghai(asOf), today = local.slice(0, 10), date = today < observation.start ? observation.start : today;
  const archivedOpen = fundArchive.receipts.find((r) => r.entry.date === date && r.entry.kind === "open");
  const archivedClosed = fundArchive.receipts.some((r) => r.entry.date === date && r.entry.kind === "closed");
  const cutoff = archivedOpen?.entry.cutoffLocal ?? candidate?.cutoffLocal ?? null;
  const prior = availability.checkPriorClose({ date, asOf, calendar, actualDate: market.marketThrough });
  const result = (status, details = {}) => ({
    scope: "read_only_collection_check_not_evidence_or_authorization", status, date, asOf,
    expectedNdxCloseDate: prior.expectedDate, expectedBufferedDay: expectedVolatilityDay(prior.expectedDate, asOf, calendar),
    verifiedMarketThrough: market.marketThrough ?? null,
    archivedChannelCutoffLocal: archivedOpen?.entry.cutoffLocal ?? null, declaredCutoffLocal: candidate?.cutoffLocal ?? null,
    marketArchiveStatus: market.marketArchiveStatus, observationStatus: observation.status, scoredSchedules: observation.scoredSchedules,
    verifiedScoringFiles: observation.scoringRegistration.files, ...details, authorizesChange: false
  });
  if (today < observation.start) return result("awaiting_start");
  if (fundArchive.firstUnarchived) return result("verify_fund_source_prefix");
  if (observation.firstOpeningGap) return result("earlier_opening_gap_not_repaired_here", { firstOpeningGap: observation.firstOpeningGap });
  if (archivedClosed) return result("archived_channel_closed");
  if (prior.status === "calendar_unverified") return result("calendar_unverified");
  if (!eligibleExchangeDay(date, calendar)) return result("exchange_not_eligible");
  if (candidate && archivedOpen && candidate.cutoffLocal !== cutoff) return result("declared_cutoff_conflicts_with_archived_receipt");
  if (local.slice(11, 16) >= (cutoff ?? "15:00")) return result("cutoff_passed", { cutoffBasis: cutoff ? "archived_or_declared" : "protocol_latest_not_channel" });
  if (prior.status === "awaiting_prior_us_close") return result("awaiting_prior_us_close");

  const dailyClose = market.marketInput?.market.find((row) => row.date === prior.expectedDate);
  const captureBefore = archivedOpen?.recordedAt ?? asOf;
  if (!dailyClose || market.marketArchiveStatus !== "verified_offline_replay" ||
      !market.checkedMarket || date > market.checkedMarket.calendarVerifiedThrough ||
      market.checkedMarket.waitingForConfirmedCloses.some((missing) => missing < date) ||
      !market.captureHistory?.some(({ status, through, capturedAt }) =>
        status === "verified_saved_inputs" && through >= prior.expectedDate && capturedAt <= captureBefore) ||
      (archivedOpen && (archivedOpen.entry.priorCloseDate !== prior.expectedDate ||
        archivedOpen.entry.priorClose !== dailyClose.adjustedClose))) {
    return result(archivedOpen ? "archived_open_without_verified_pre_receipt_ndx" : "awaiting_verified_ndx_archive");
  }
  if (pairDirectory && cutoff) {
    const existing = checkExistingFiveDayPair({ directory: pairDirectory, date, expectedDate: prior.expectedDate,
      cutoffLocal: cutoff, protocol, calendar, marketInput: market.marketInput, asOf });
    if (existing) return result(existing.eligible ? "eligible_pair_already_archived" : "earlier_pair_blocks_eligible_replacement",
      { existingPair: existing, pairArchived: false });
  }
  if (!candidate) return result("verified_ndx_preview_pair_next");

  const vxn = parseVxnCsv(decode(candidate.vxn)), vix = volatility.parseVixCsv(decode(candidate.vix));
  const latestVxn = vxn.at(-1)?.date ?? null, latestVix = vix.at(-1)?.date ?? null;
  if (!latestVxn || !latestVix || latestVix > prior.expectedDate || latestVxn > prior.expectedDate) {
    return result("volatility_session_not_eligible");
  }
  try {
    buildVxnCapture({ protocol, calendar, format: "fred", capturedAt: asOf, cutoffLocal: cutoff,
      snapshotSha256: forward.digest(candidate.vxn), bytes: candidate.vxn });
  } catch {
    return result("pair_capture_clock_or_calendar_not_eligible");
  }
  const matching = new Set(vix.map(({ date }) => date));
  // The frozen scorer uses the common session one trading day behind the expected US close.
  const observations = vxn.filter(({ date: day }) => day < prior.expectedDate && matching.has(day));
  const { status, observedOn, observations: count, lagSessions } = rankCapturedVxn({
    ...market.marketInput, observations, expectedDate: prior.expectedDate
  });
  return result(status === "ranked_from_cutoff_snapshot" && lagSessions === 1 ?
    "eligible_pair_preview_not_archived" : "ineligible_conservative_pair", {
    pair: { status, observedOn: observedOn ?? observations.at(-1)?.date ?? null, pairedLookbackObservations: count ?? null }
  });
}
