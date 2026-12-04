const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { studyQdiiShallowAlertTransfer } = require("./qdii-shallow-alert-transfer");
const { scanShallowEpisodes } = require("./top-up-alert-split");
const { digest } = require("./top-up-forward");

const iso = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const shanghaiDay = (value) => new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);
const sha = (obj) => digest(JSON.stringify(obj));

function buildShallowAlertForward({ protocol, southern, archive, market, checked, captureHistory, asOf }) {
  if (protocol?.version !== 1 || protocol.id !== "qdii-southern-shallow-alert-shadow-v1" ||
      protocol.parentProtocolSha256 !== sha(southern) || southern.shareCode !== "021000" ||
      protocol.start !== southern.start || protocol.firstUsTriggerDate !== protocol.start ||
      !iso(asOf) || !iso(protocol.frozenAt) || asOf < protocol.frozenAt || protocol.frozenAt < southern.frozenAt ||
      shanghaiDay(protocol.frozenAt) >= protocol.start || protocol.entryThreshold !== 7.5 || protocol.releaseThreshold !== 10 ||
      protocol.principalCents !== 4000 || protocol.tailPercent !== 50 || protocol.waitDealingDays !== 22 ||
      protocol.settlementDays !== 5 || protocol.shiftPremiumBps !== 10 ||
      protocol.authorizesChange !== false || !Array.isArray(archive?.receipts) || !Array.isArray(captureHistory) ||
      !Array.isArray(checked?.waitingForConfirmedCloses) || !market?.length ||
      checked.through !== market.at(-1).date) throw new Error("Use the frozen shallow-alert protocol and source-verified archive");
  const base = { scope: "prospective_funded_at_shallow_alert_diagnostic_no_adoption", asOf, start: protocol.start,
    protocolSha256: sha(protocol), verifiedDealingDays: 0, observedNewAlerts: 0, scoredWindows: 0, authorizesChange: false };
  if (shanghaiDay(asOf) < protocol.start) return { ...base, status: "awaiting_start" };
  if (archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length) {
    return { ...base, status: "source_archive_incomplete", firstGap: archive.firstUnarchived ?? null };
  }
  const observations = scanShallowEpisodes(market).flatMap(({ hits }) => {
    const first = market[hits.get(protocol.entryThreshold)]?.date;
    return first >= protocol.firstUsTriggerDate &&
      !checked.waitingForConfirmedCloses.some((missing) => missing <= first) ? [first] : [];
  });
  const parent = buildSouthernShadow({ protocol: southern, receipts: archive.receipts, asOf, market,
    marketCalendarThrough: checked.calendarVerifiedThrough, missingMarketCloses: checked.waitingForConfirmedCloses });
  const navs = new Map(archive.receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const opens = archive.receipts.filter(({ entry }) => entry.kind === "open" && parent.through && entry.date <= parent.through);
  const usable = captureHistory.filter(({ status, capturedAt }) => status === "verified_saved_inputs" && iso(capturedAt) && capturedAt <= asOf);
  const rows = [];
  let priorMonth = "", firstGap = parent.firstMissing ?? null;
  for (const { entry, recordedAt } of opens) {
    const witness = usable.find(({ through, capturedAt }) => through >= entry.priorCloseDate && capturedAt <= recordedAt);
    if (!witness) { firstGap = { date: entry.date, reason: "missing_original_pre_receipt_index_capture" }; break; }
    const month = entry.date.slice(0, 7);
    rows.push({ date: entry.date, nav: navs.get(entry.date), grossCents: entry.limitCents,
      priorCloseDate: entry.priorCloseDate, minOrderCents: entry.minOrderCents, deposit: priorMonth !== month });
    priorMonth = month;
  }
  const report = rows.length ? studyQdiiShallowAlertTransfer({ market, rows, protocol: southern,
    from: protocol.start, capacityMode: "announced", lotSizes: [protocol.principalCents] }) : null;
  const lot = report?.lots[protocol.principalCents];
  const scoredWindows = lot?.pairedAcrossCapacity ?? 0;
  return { ...base, observedNewAlerts: observations.length, verifiedDealingDays: rows.length, scoredWindows,
    status: firstGap ? "evidence_prefix_incomplete" : !observations.length ? "awaiting_new_shallow_alert" :
      scoredWindows ? "has_matched_diagnostics" : "awaiting_matched_settlement",
    firstGap, verifiedThrough: rows.at(-1)?.date ?? null, pending: report?.pending ?? observations.map((alert) => ({ alert, firstOpen: null })),
    modeledComparisons: lot?.summary.announced ?? null };
}

module.exports = { buildShallowAlertForward };
