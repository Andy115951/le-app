const { buildTopUpForward } = require("./top-up-forward");
const { buildTopUpLocalForward } = require("./top-up-local-forward");
const { summarizeSettledIndexLots } = require("./top-up-settled-dip");
const { buildEvidenceGate, evidenceCohort } = require("./top-up-forward-evidence-gate");
const { buildIndexSettlementTimeline } = require("./top-up-forward-timeline");

const chinaClock = (asOf) => new Date(Date.parse(asOf) + 8 * 3600000).toISOString();
const weekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());
const primary = (report) => {
  const row = report?.horizons.find(({ months }) => months === 60);
  return row ? { months: row.months, fundedMonths: row.fundedMonths, status: row.status } : null;
};

function qdiiReadiness({ protocol, archive, asOf, market, checked, captureHistory, includeReport = false }) {
  const { buildQdiiForwardShadow } = require("./qdii-forward-shadow");
  const { buildSouthernShadow } = require("./qdii-southern-shadow");
  const { checkPriorClose } = require("./qdii-prior-close");
  const { nasdaqEodReconciliation } = require("./qdii-nasdaq-eod-reconciliation");
  const { buildQdiiCollectionChain } = require("./qdii-collection-chain");
  const now = chinaClock(asOf), today = now.slice(0, 10);
  const { receipts, ...sourceArchive } = archive;
  const build = protocol.shareCode === "021000" ? buildSouthernShadow : buildQdiiForwardShadow;
  const report = build({ protocol, receipts, asOf, market, marketCalendarThrough: checked.calendarVerifiedThrough,
    missingMarketCloses: checked.waitingForConfirmedCloses });
  const states = new Map(), navDates = new Set();
  for (const { entry } of receipts) {
    if (entry.kind === "nav") navDates.add(entry.date);
    else states.set(entry.date, entry.kind);
  }

  let firstPastAvailabilityGap = null;
  for (let t = Date.parse(protocol.start); t < Date.parse(today); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (weekday(date) && !states.has(date)) { firstPastAvailabilityGap = date; break; }
  }
  const pendingPublishedNav = [...states.entries()].filter(([date, state]) => state === "open" && date < today && !navDates.has(date))
    .map(([date]) => date).sort();
  const eod = nasdaqEodReconciliation({ receipts, nasdaqEodDates: sourceArchive.nasdaqEodDates, market });
  const hasToday = states.get(today);
  const priorClose = today >= protocol.start && weekday(today)
    ? checkPriorClose({ date: today, asOf, calendar: checked, actualDate: market.findLast(({ date }) => date < today)?.date })
    : null;
  const todayAction = sourceArchive.firstUnarchived ? "archive_prefix_unverified" :
    today < protocol.start ? "awaiting_start" : !weekday(today) ? "weekend" :
      hasToday === "closed" ? "verified_closed" : hasToday === "open" ? "availability_recorded" :
        now.slice(11, 16) >= "15:00" ? "pre_cutoff_evidence_window_elapsed" :
          priorClose?.status === "awaiting_prior_us_close" ? "awaiting_prior_us_close" : "check_channel_cutoff_and_capture";
  return { protocolId: protocol.id, shareCode: protocol.shareCode, start: protocol.start, status: report.status,
    through: report.through, validationDealingDays: report.validationDealingDays, todayAction,
    firstMissingForValuation: report.firstMissing, firstPastAvailabilityGap,
    pendingPublishedNav, priorClose, nasdaqEodReconciliation: eod, primary: primary(report), archive: sourceArchive,
    collectionChain: buildQdiiCollectionChain({ protocol, archive, market, checked, today, nowLocal: now.slice(11, 16),
      priorClose, todayAction, captureHistory }),
    ...(includeReport ? { report } : {}) };
}

function checkMarketForward({ feed, localDip, journal, market, calendarExtension, asOf }) {
  const check = (series, history) => buildTopUpForward({ protocol: feed, market: series, journal: history,
    capturedAt: asOf, calendarExtension });
  const proposed = check(market, journal);
  const captured = journal?.captures?.at(-1);
  const capturedMarket = captured ? market.filter(({ date }) => date <= captured.through) : [];
  const availableButUncaptured = market.length - capturedMarket.length;
  const saved = captured && (availableButUncaptured === 0 ? proposed.report : check(capturedMarket, journal).report);
  const v2 = captured && buildTopUpLocalForward({ protocol: localDip, feedProtocol: feed, feedJournal: journal,
    market: capturedMarket, capturedAt: asOf, calendarExtension });
  if (saved && (saved.through !== v2.through || saved.validationSessions !== v2.validationSessions || captured.hash !== v2.feedCaptureSha256)) {
    throw new Error("Frozen market reports disagree on captured evidence");
  }
  const { calendarVerifiedThrough, calendarNeedsExtension, waitingForConfirmedCloses, through } = proposed.report;
  const checked = { ...proposed.report, closedDates: [...feed.calendar.closedDates, ...(calendarExtension?.closedDates ?? [])] };
  const status = !captured ? "journal_not_initialized" : calendarNeedsExtension ? "calendar_extension_required" :
    availableButUncaptured ? "capture_pending" : waitingForConfirmedCloses.length ? "waiting_for_official_closes" :
      saved.validationSessions ? "captured" : "awaiting_start";
  return { captured, saved, v2, checked, availableButUncaptured,
    marketView: { start: feed.start, inputThrough: through, capturedThrough: captured?.through ?? null,
      status, validationSessions: saved?.validationSessions ?? 0, availableButUncaptured,
      calendarVerifiedThrough, calendarNeedsExtension, waitingForConfirmedCloses,
      v1Primary: primary(saved), v2Primary: primary(v2) } };
}

function buildMarketForwardReadiness(input) {
  const { marketView, captured, saved, v2, checked } = checkMarketForward(input);
  if (!captured || marketView.availableButUncaptured) throw new Error("Market-only readiness needs the latest verified archive");
  const studies = [["indexReview", saved], ["indexDip", v2]].map(([key, report]) => {
    const gate = evidenceCohort(key, { protocolId: report.protocolId, report, sourceVerified: true });
    return {
      protocolId: report.protocolId, protocolSha256: report.protocolSha256,
      horizons: report.horizons.map(({ months, status, fundedMonths, asOfMark, policies }) => ({
        months, status, fundedMonths, asOfMark: asOfMark ?? null,
        matureOutcomes: status === "mature" ? Object.fromEntries(Object.entries(policies).map(([name, score]) => {
          const candidate = gate.candidates.find(({ candidate }) => candidate === name);
          const control = candidate?.fixedControl ? policies[candidate.fixedControl] : null;
          const endValueDeltaVsFixedPercent = score.endValueDeltaVsFixedPercent ?? (control?.endingValueCents > 0
            ? (score.endingValueCents / control.endingValueCents - 1) * 100 : null);
          const review = months === gate.primaryMonths && candidate?.state === "candidate_for_independent_validation"
            ? candidate.state : "no_adoption";
          return [name, { endValueDeltaPercent: score.endValueDeltaPercent, endValueDeltaVsFixedPercent,
            drawdownDeltaPoints: score.drawdownDeltaPoints, review }];
        })) : null
      }))
    };
  });
  return { version: "top-up-market-forward-readiness-v1", scope: "unlimited_index_shadow_only",
    asOf: input.asOf, captureSha256: captured.hash, market: marketView, studies,
    settlementTimeline: buildIndexSettlementTimeline({
      market: input.market, start: input.feed.start, calendarVerifiedThrough: checked.calendarVerifiedThrough,
      closedDates: checked.closedDates, reviewWait: input.feed.settings.waitSessions,
      dipWait: input.localDip.rule.waitSessions, primaryMonths: input.feed.gate.primaryMonths
    }),
    ...summarizeSettledIndexLots(input) };
}

function buildForwardReadiness({ feed, localDip, journal, market, calendarExtension, qdiiArchives, asOf, screen, captureHistory }) {
  const { captured, saved, v2, checked, availableButUncaptured, marketView } =
    checkMarketForward({ feed, localDip, journal, market, calendarExtension, asOf });
  const qdii = qdiiArchives.map(({ protocol, archive }) =>
    qdiiReadiness({ protocol, archive, market, checked, asOf, captureHistory, includeReport: Boolean(screen) }));
  let evidenceGate, normalizedReport, nominationSourceAudit, observedFundSourceCoverage;
  if (screen) {
    const { buildSouthernPostDropForward } = require("./qdii-southern-post-drop-forward");
    const { buildSouthernNormalizedForward } = require("./qdii-southern-normalized-forward");
    const { buildSouthernPullbackForward } = require("./qdii-southern-pullback-forward");
    const { auditTopUpNominationSources, auditTopUpObservedFundSources } = require("./top-up-nomination-source-audit");
    const sourceVerified = Boolean(screen.archiveVerified && captured && !availableButUncaptured);
    const qdiiInput = (shareCode) => {
      const row = qdii.find((entry) => entry.shareCode === shareCode);
      if (!row) throw new Error("Both fund cohorts are required for the review screen");
      return { protocolId: row.protocolId, start: row.start, report: row.report, sourceVerified, sourceGap: row.archive.firstUnarchived };
    };
    const cathay = qdiiInput("160213"), southern = qdiiInput("021000");
    const parent = qdiiArchives.find(({ protocol }) => protocol.shareCode === "021000");
    const postDropReport = sourceVerified && !southern.sourceGap ?
      buildSouthernPostDropForward({ protocol: screen.postDrop, southern: parent.protocol, archive: parent.archive,
        market, checkedMarket: checked, asOf }) : null;
    normalizedReport = screen.normalized && sourceVerified && !southern.sourceGap ?
      buildSouthernNormalizedForward({ protocol: screen.normalized, southern: parent.protocol, archive: parent.archive,
        market, checkedMarket: checked, asOf }) : null;
    const pullbackReport = screen.pullback && sourceVerified && !southern.sourceGap ?
      buildSouthernPullbackForward({ protocol: screen.pullback, southern: parent.protocol, archive: parent.archive,
        market, checkedMarket: checked, captures: journal.captures, asOf }) : null;
    if ([postDropReport, normalizedReport].some((child) => child && (child.through !== southern.report.through ||
        child.validationDealingDays !== southern.report.validationDealingDays ||
        child.lastReceiptSha256 !== southern.report.lastReceiptSha256))) {
      throw new Error("Southern I cohorts must use the same verified receipt prefix");
    }
    if (pullbackReport && (pullbackReport.parentVerifiedDealingDays !== southern.report.validationDealingDays ||
        pullbackReport.cutoffVerifiedDealingDays > southern.report.validationDealingDays)) {
      throw new Error("Pullback must be scored from a stricter prefix of the verified Southern I archive");
    }
    evidenceGate = buildEvidenceGate({ indexReview: { protocolId: feed.id, start: feed.start, report: saved, sourceVerified },
      indexDip: { protocolId: localDip.id, start: localDip.start, report: v2, sourceVerified }, cathay, southern,
      southernPostDrop: { protocolId: screen.postDrop.id, start: screen.postDrop.start, report: postDropReport,
        sourceVerified, sourceGap: southern.sourceGap },
      ...(screen.normalized ? { southernNormalized: { protocolId: screen.normalized.id, start: screen.normalized.start,
        report: normalizedReport, sourceVerified, sourceGap: southern.sourceGap } } : {}),
      ...(screen.pullback ? { southernPullback: { protocolId: screen.pullback.id, start: screen.pullback.start, report: pullbackReport, sourceVerified,
        sourceGap: southern.sourceGap ?? pullbackReport?.firstMissing ?? null } } : {}) });
    nominationSourceAudit = auditTopUpNominationSources({ gate: evidenceGate, qdiiArchives, captureHistory, market });
    observedFundSourceCoverage = auditTopUpObservedFundSources({ asOf, archiveVerified: screen.archiveVerified,
      qdiiArchives, captureHistory, market });
  }
  return { version: "top-up-forward-readiness-v1", scope: "read_only_observation", asOf, dateShanghai: chinaClock(asOf).slice(0, 10),
    market: marketView,
    qdii: qdii.map(({ report, ...view }) => view), ...(evidenceGate ? { evidenceGate, nominationSourceAudit, observedFundSourceCoverage } : {}),
    ...(screen?.normalizedDetail ? { normalizedReport } : {}) };
}

module.exports = { buildForwardReadiness, buildMarketForwardReadiness, qdiiReadiness };
