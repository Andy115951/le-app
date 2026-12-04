const { join } = require("node:path");
const { isDate } = require("./drawdown-vxn-study");
const { buildTopUpForward, completedCloseThrough, parseFredNdxCsv, digest } = require("./top-up-forward");
const { fetchFredCsv, FredUnavailableError } = require("../scripts/study-top-up-forward-refresh");
const { archivePublicBytes, readSourcePrefix } = require("./qdii-forward-sources");
const { extractSouthernStatus, buildSouthernPreflight, SOURCE: STATUS_SOURCE } = require("./qdii-southern-preflight");
const { checkSouthernNav, southernDistributionsAsOf, fetchSouthernNav, validateSouthernNavRequest,
  SOURCE: NAV_SOURCE } = require("./qdii-southern-nav-check");
const { fetchNasdaqNdxEod, readNasdaqNdxEod, SOURCE: NASDAQ_EOD_SOURCE } = require("./nasdaq-ndx-eod");
const { saveSouthernOpenDraft } = require("./qdii-southern-open-draft");
const { FRED_SOURCE, checkPriorClose } = require("./qdii-prior-close");

const MAX_BYTES = 2 * 1024 * 1024;
const json = (buffer) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
const CHINA_CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function assertOpenDraftReview({ review, protocol, today, nowLocal, startedAt, calendar }) {
  const cutoff = review?.cutoffLocal;
  if (review?.date !== today || review.shareCode !== protocol.shareCode || review.channel !== protocol.channel ||
      review.confirmedJointOpen !== true || typeof cutoff !== "string" || !CHINA_CLOCK.test(cutoff) || cutoff > "15:00" ||
      !Number.isSafeInteger(review.minOrderCents) || review.minOrderCents <= 0) {
    throw new Error("A draft needs the same-day 021000 direct review, verified joint opening, cutoff and minimum order");
  }
  if (today < protocol.start || today > calendar.calendarVerifiedThrough || [0, 6].includes(new Date(today).getUTCDay()) ||
      calendar.closedDates.includes(today)) throw new Error("No eligible draft collection date on the verified calendar");
  if (nowLocal >= cutoff) throw new Error("The reviewed channel cutoff has passed; do not prepare an open draft");
  if (checkPriorClose({ date: today, asOf: startedAt, calendar }).status === "awaiting_prior_us_close") {
    throw new Error("Wait until the required prior US session has closed before preparing an open draft");
  }
}

function openArchiveBlock(archive, date) {
  if (archive.firstUnarchived) return "source_archive_incomplete";
  const existing = archive.receipts.find(({ entry }) => entry.date === date && entry.kind !== "nav");
  return existing?.entry.kind === "closed" ? "closed_or_no_session" :
    existing ? "availability_already_recorded" : null;
}

async function fetchSouthernStatus(fetcher = fetch) {
  const response = await fetcher(STATUS_SOURCE, { method: "POST", credentials: "omit", redirect: "error",
    headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.body) throw new Error("Southern status download failed");
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error("Southern status response exceeded the size limit");
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  extractSouthernStatus(json(raw));
  return raw;
}

async function prepareSouthernDailyPacket({ ledgerDir, protocol, feed, calendarBytes, review, navDate, distributions,
  localMarket, readArchivedMarket, archiveFreshMarket, findCurrentMarket, findObservedEod, permitNasdaqEod = false, saveOpenDraft = false,
  clock = () => new Date().toISOString(), fetcher = fetch,
  verifyMarket = (args) => buildTopUpForward(args).report }) {
  if (archiveFreshMarket && (!review || !saveOpenDraft || localMarket)) {
    throw new Error("Only archive a fresh FRED download for a reviewed open draft");
  }
  if (findCurrentMarket && !archiveFreshMarket) throw new Error("Prefer verified FRED only on the archive-before-open path");
  if (findObservedEod && (!permitNasdaqEod || !saveOpenDraft || !review)) {
    throw new Error("Observed Nasdaq EOD requires the Nasdaq fallback on a reviewed open draft");
  }
  const startedAt = clock(), calendar = json(calendarBytes);
  if (!isDate(calendar.verifiedThrough)) throw new Error("Missing verified-through date on the market calendar");
  if (navDate !== undefined) validateSouthernNavRequest(navDate, startedAt);
  const upper = completedCloseThrough(startedAt);
  const through = upper < calendar.verifiedThrough ? upper : calendar.verifiedThrough;
  const closedDates = [...feed.calendar.closedDates, ...calendar.closedDates];
  const local = new Date(Date.parse(startedAt) + 8 * 3600000).toISOString(), today = local.slice(0, 10);
  const readArchive = (asOf) => readSourcePrefix({ directory: ledgerDir, protocol, asOf });
  if (saveOpenDraft) {
    assertOpenDraftReview({ review, protocol, today, nowLocal: local.slice(11, 16), startedAt,
      calendar: { calendarVerifiedThrough: calendar.verifiedThrough, closedDates } });
    const block = openArchiveBlock(readArchive(startedAt), today);
    if (block) throw new Error("Open draft cannot start: " + block);
  }
  let usedArchivedMarketAfterOutage = false, retained = null;
  const loadMarket = async () => {
    if (localMarket) return localMarket;
    if (findCurrentMarket && review.date === today && today >= protocol.start && local.slice(11, 16) < "15:00") {
      const prior = checkPriorClose({ date: today, asOf: startedAt,
        calendar: { calendarVerifiedThrough: calendar.verifiedThrough, closedDates } });
      if (prior.expectedDate && prior.expectedDate <= through && prior.status !== "awaiting_prior_us_close") {
        retained = await findCurrentMarket({ asOf: startedAt, through: prior.expectedDate });
        if (retained && (retained.through !== prior.expectedDate || retained.capturedAt > startedAt ||
            !Number.isFinite(Date.parse(retained.capturedAt)) || !Buffer.isBuffer(retained.bytes) ||
            !/^[a-f0-9]{64}$/.test(retained.archivedEvidenceSha256 ?? ""))) {
          throw new Error("A reused archive must cover the exact completed prior close with its original timestamp");
        }
        if (retained) return retained.bytes;
      }
    }
    try { return await fetchFredCsv(through, fetcher); }
    catch (error) {
      if (!(error instanceof FredUnavailableError) || !permitNasdaqEod || !review || !readArchivedMarket) throw error;
      const saved = readArchivedMarket({ asOf: startedAt, through });
      usedArchivedMarketAfterOutage = true;
      return saved;
    }
  };
  const [statusBytes, marketBytes] = await Promise.all([fetchSouthernStatus(fetcher), loadMarket()]);
  let asOf = clock();
  if (asOf < startedAt) throw new Error("Local clock moved backward during evidence capture");
  const market = parseFredNdxCsv(new TextDecoder("utf-8", { fatal: true }).decode(marketBytes));
  const checkedMarket = verifyMarket({ protocol: feed, market, capturedAt: asOf, calendarExtension: calendar });
  if (retained && (market.at(-1)?.date !== retained.through || checkedMarket.through !== retained.through)) {
    throw new Error("The reused archive's bytes do not cover the exact completed prior close");
  }
  let archive = readArchive(asOf);
  const checked = { ...checkedMarket, closedDates };
  const snapshot = json(statusBytes);
  let nasdaqFile = null, eodStatus = null, reusedObservation = null;
  const preflight = () => {
    const confirmedClosures = archive.receipts.filter(({ entry }) => entry.kind === "closed").map(({ entry }) => entry.date);
    const report = nasdaqFile ? { ...checked, waitingForConfirmedCloses: checked.waitingForConfirmedCloses
      .filter((date) => date !== nasdaqFile.close.date) } : checked;
    const prices = nasdaqFile ? [...market, nasdaqFile.close] : market;
    const draft = buildSouthernPreflight({ protocol, asOf, snapshot, market: prices, review, confirmedClosures, checkedMarket: report });
    const block = openArchiveBlock(archive, draft.localDate);
    return block ? { ...draft, status: block, candidateOpenEntry: null } : draft;
  };
  let status = preflight();
  const priorMissing = checked.waitingForConfirmedCloses.filter((date) => date < status.localDate);
  const target = priorMissing[0];
  if (permitNasdaqEod && status.status === "needs_verified_inputs" && status.gaps.length === 1 &&
      status.gaps[0] === "prior_official_close_not_verified" && priorMissing.length === 1 &&
      target === status.priorCloseStatus.expectedDate &&
      target > market.at(-1)?.date && target <= completedCloseThrough(asOf) &&
      status.localDate <= checked.calendarVerifiedThrough) {
    const observed = findObservedEod?.({ date: status.localDate, expectedDate: target, asOf,
      calendar: { closedDates, calendarVerifiedThrough: calendar.verifiedThrough } });
    if (observed) {
      const { bytes, observedAt, observationSha256 } = observed;
      const stamp = Date.parse(observedAt);
      if (!Number.isFinite(stamp) || new Date(stamp).toISOString() !== observedAt || observedAt > asOf ||
          new Date(stamp + 8 * 3600000).toISOString().slice(0, 10) !== status.localDate ||
          !/^[a-f0-9]{64}$/.test(observationSha256 ?? "")) {
        throw new Error("Use a same-day original Nasdaq observation captured no later than this check");
      }
      nasdaqFile = { bytes, close: readNasdaqNdxEod(bytes, target) };
      reusedObservation = { observedAt, observationSha256 };
    } else {
      try { nasdaqFile = await fetchNasdaqNdxEod(target, fetcher); } catch { eodStatus = "public_eod_unavailable"; }
    }
    const nextTime = clock();
    if (nextTime < asOf) throw new Error("Local clock moved backward during EOD capture");
    asOf = nextTime;
    archive = readArchive(asOf);
    status = preflight();
  }
  let nav = null, navBytes = null;
  if (navDate !== undefined) {
    const openWindow = review?.date === status.localDate && ["draft_only", "needs_verified_inputs"].includes(status.status);
    // A prior valuation is retryable; today's availability evidence expires at the cutoff.
    if (openWindow) {
      nav = { status: "deferred_for_open_evidence", date: navDate, candidateNavEntry: null, writesReceipt: false };
    } else {
      navBytes = await fetchSouthernNav(navDate, startedAt, fetcher);
      const nextTime = clock();
      if (nextTime < asOf) throw new Error("Local clock moved backward during NAV capture");
      asOf = nextTime;
      archive = readArchive(asOf);
      status = preflight();
      nav = checkSouthernNav({ protocol, snapshot: json(navBytes), receipts: archive.receipts, asOf,
        targetDate: navDate, distributions: southernDistributionsAsOf(archive.southernDistributions, navDate, distributions) });
    }
  }

  const directory = join(ledgerDir, "daily-public-inputs");
  const dealing = archivePublicBytes(directory, statusBytes, "southern-status.json");
  const ndx = archivePublicBytes(directory, marketBytes, "ndx.csv");
  const exchange = archivePublicBytes(directory, calendarBytes, "calendar.json");
  const savedNav = navBytes ? archivePublicBytes(directory, navBytes, "southern-nav.json") : null;
  const savedNasdaq = nasdaqFile ? archivePublicBytes(directory, nasdaqFile.bytes, "nasdaq-ndx-eod.json") : null;
  const inputs = { dealingSha256: dealing.sha256, ndxSha256: ndx.sha256, calendarSha256: exchange.sha256,
    navSha256: savedNav?.sha256 ?? null, nasdaqEodSha256: savedNasdaq?.sha256 ?? null };
  let marketArchive;
  if (archiveFreshMarket) {
    if (status.status !== "draft_only") marketArchive = { status: "no_eligible_open_draft" };
    else if (retained) marketArchive = { status: "market_archive_reused_original_capture", through: retained.through,
      capturedAt: retained.capturedAt, archivedEvidenceSha256: retained.archivedEvidenceSha256 };
    else if (nasdaqFile || usedArchivedMarketAfterOutage) marketArchive = { status: "not_archived_nasdaq_fallback" };
    else {
      const saved = await archiveFreshMarket({ data: marketBytes, calendar: calendarBytes });
      if (saved?.inputSha256?.csv !== ndx.sha256 || saved.inputSha256.calendar !== exchange.sha256 ||
          saved.through !== status.candidateOpenEntry?.priorCloseDate ||
          !/^[a-f0-9]{64}$/.test(saved.archivedEvidenceSha256 ?? "")) {
        throw new Error("The archived market did not match today's downloaded FRED input and prior close");
      }
      marketArchive = { status: saved.v1?.appendedCapture ? "market_archive_appended" : "market_archive_already_verified",
        through: saved.through, archivedEvidenceSha256: saved.archivedEvidenceSha256 };
      const finishedAt = clock();
      if (finishedAt < asOf) throw new Error("Local clock moved backward during forward archive storage");
      asOf = finishedAt;
      archive = readArchive(asOf);
      status = preflight();
    }
  }
  if (nasdaqFile) eodStatus = status.status === "draft_only" ? "draft_pending_fred_reconciliation" : "reference_only";
  const candidateEntry = status.candidateOpenEntry;
  const metadata = { startedAt, capturedAt: asOf, shareCode: "021000", protocolId: protocol.id, status: status.status,
    localMarketFile: Boolean(localMarket), marketThrough: checkedMarket.through, navDate: navDate ?? null,
    navStatus: nav?.status ?? null, firstUnarchived: archive.firstUnarchived, inputs,
    ...(marketArchive ? { marketArchive } : {}),
    ...(usedArchivedMarketAfterOutage ? { marketArchiveUse: "reused_verified_fred_bytes_after_outage_not_new_capture" } : {}),
    ...(candidateEntry ? { openEntrySha256: digest(JSON.stringify(candidateEntry)) } : {}),
    ...(eodStatus ? { nasdaqEod: { requestedDate: target, status: eodStatus,
      ...(reusedObservation ? { retainedPublicObservation: reusedObservation } : {}) } } : {}), writesReceipt: false };
  const packet = archivePublicBytes(directory, Buffer.from(JSON.stringify(metadata) + "\n"), "packet.json");
  const dealingSource = { role: "dealing", url: STATUS_SOURCE, file: dealing.path };
  const fredSource = { role: "ndx", url: FRED_SOURCE, file: ndx.path };
  const fallbackSource = savedNasdaq && { role: "ndx", url: NASDAQ_EOD_SOURCE, file: savedNasdaq.path };
  const openDraftId = saveOpenDraft && candidateEntry ?
    saveSouthernOpenDraft({ directory: ledgerDir, protocol, entry: candidateEntry, packetSha256: packet.sha256 }) : null;
  return { ...metadata, packetSha256: packet.sha256, statusCheck: status, navCheck: nav, openDraftId,
    candidateOpenSources: candidateEntry ? { items: [dealingSource, fallbackSource ?? fredSource] } : null,
    sourceFilesForReview: { dealing: dealingSource, ndx: fredSource,
      ...(fallbackSource ? { nasdaqEod: fallbackSource } : {}),
      ...(savedNav ? { nav: { role: "nav", url: NAV_SOURCE, file: savedNav.path } } : {}) } };
}

module.exports = { fetchSouthernStatus, prepareSouthernDailyPacket };
