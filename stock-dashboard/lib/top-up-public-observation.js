const { readFileSync, readdirSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { isDate } = require("./drawdown-vxn-study");
const { digest, parseFredNdxCsv } = require("./top-up-forward");
const { checkPriorClose } = require("./qdii-prior-close");
const { readNasdaqNdxEod } = require("./nasdaq-ndx-eod");
const { readSouthernStatusBytes } = require("./qdii-southern-preflight");
const { auditCaptureCutoffTiming } = require("./top-up-capture-cutoff-timing");

const HASH = /^[a-f0-9]{64}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const KIND = "public_source_reference_not_cutoff_evidence";
const SUFFIX = ".observation.json";
const iso = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const localDay = (value) => new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0, 10);

function readChecked(directory, hash, suffix) {
  if (!HASH.test(hash ?? "")) throw new Error("Invalid public observation artifact hash");
  const file = join(directory, hash + suffix), stats = statSync(file);
  if (!stats.isFile() || !stats.size || stats.size > MAX_BYTES) throw new Error("Invalid public observation artifact size");
  const bytes = readFileSync(file);
  if (bytes.length !== stats.size || digest(bytes) !== hash) throw new Error("Public observation artifact hash mismatch");
  return bytes;
}

function readReference(directory, hash, { asOf, calendar, fredCloses }) {
  const o = JSON.parse(readChecked(directory, hash, SUFFIX).toString("utf8"));
  if (o?.kind !== KIND || !isDate(o.date) || !isDate(o.expectedDate) || !iso(o.startedAt) || !iso(o.observedAt) ||
      o.startedAt > o.observedAt || o.observedAt > asOf || localDay(o.startedAt) !== o.date ||
      localDay(o.observedAt) !== o.date || o.observedAt >= new Date(o.date + "T15:00:00+08:00").toISOString() ||
      o.scoringJournalWritten !== false || o.receiptWritten !== false || o.canBackdate !== false) {
    throw new Error("Invalid public observation time or scope");
  }
  const bytes = (role, suffix) => readChecked(directory, o.rawSha256?.[role], suffix);
  const ndx = readNasdaqNdxEod(bytes("ndx", ".nasdaq-ndx-eod.json"), o.expectedDate);
  const dealing = readSouthernStatusBytes(bytes("dealing", ".southern-status.json"));
  const fredHash = o.rawSha256?.fred;
  if (!fredCloses.has(fredHash)) {
    fredCloses.set(fredHash, parseFredNdxCsv(bytes("fred", ".fred-ndx.csv").toString("utf8")).at(-1));
  }
  const fred = fredCloses.get(fredHash);
  const fredThrough = fred?.date;
  const prior = checkPriorClose({ date: o.date, asOf: o.startedAt, calendar, actualDate: fredThrough });
  if (!fredThrough || fredThrough > o.expectedDate || dealing.publishedOn !== o.date || prior.expectedDate !== o.expectedDate ||
      !["available", "prior_close_not_available"].includes(prior.status) || !isDeepStrictEqual(prior, o.fredPriorStatus) ||
      !isDeepStrictEqual(ndx, o.officialEod) || !isDeepStrictEqual(dealing, o.officialPublicStatus)) {
    throw new Error("Public observation does not reconcile to its date and original sources");
  }
  const pairedFred = fredThrough !== ndx.date ? "missing" : fred.adjustedClose === ndx.adjustedClose ? "matched" : "mismatch";
  return { date: o.date, observedAt: o.observedAt, hash, ndx, ndxHash: o.rawSha256.ndx, dealing, fredThrough, pairedFred };
}

function readReferences(directory, asOf, calendar) {
  let names;
  try { names = readdirSync(directory); }
  catch (error) { if (error.code !== "ENOENT") throw error; names = []; }
  const fredCloses = new Map();
  return names.filter((name) => name.endsWith(SUFFIX))
    .map((name) => readReference(directory, name.slice(0, -SUFFIX.length), { asOf, calendar, fredCloses }))
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt) || a.hash.localeCompare(b.hash));
}

function auditPublicObservations({ directory, date, asOf, calendar, market, captures, receipts }) {
  if (!isDate(date) || !iso(asOf) || date > localDay(asOf)) throw new Error("Use a non-future Shanghai observation date");
  const timeAudit = auditCaptureCutoffTiming({ from: date, through: date, asOf, calendar, market, captures, receipts });
  const references = readReferences(directory, asOf, calendar).filter((o) => o.date === date);
  const timing = timeAudit.observations[0] ?? null;
  const priorDate = references[0]?.ndx.date ?? timing?.expectedUsClose;
  const close = market.find(({ date: day }) => day === priorDate);
  const observations = references.map(({ observedAt, hash, ndx, dealing, fredThrough }) => ({
    observedAt, sha256: hash, priorCloseDate: ndx.date, nasdaqEod: ndx.adjustedClose, fredThroughAtObservation: fredThrough,
    publicAvailability: dealing.availability, publicLimitCents: dealing.publicLimitCents,
    fredStatus: !close ? "waiting_for_verified_fred" : close.adjustedClose === ndx.adjustedClose ? "matched" : "fred_mismatch"
  }));
  return { scope: "read_only_public_reference_vs_verified_local_archive_not_scoring", date, asOf,
    status: observations.length ? "verified_reference_artifacts" : "no_public_reference", observations, cutoffTiming: timing,
    verifiedFredClose: close?.adjustedClose ?? null, authorizesChange: false, canBackdate: false, createsCutoffEvidence: false };
}

function auditPublicObservationRange({ directory, from, through, asOf, calendar, market, captures, receipts }) {
  const timing = auditCaptureCutoffTiming({ from, through, asOf, calendar, market, captures, receipts });
  const references = Map.groupBy(readReferences(directory, asOf, calendar).filter(({ date }) => date >= from && date <= through), ({ date }) => date);
  const closes = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const openReceipts = new Map(receipts.filter(({ entry }) => entry.kind === "open").map((row) => [row.entry.date, row]));
  const observations = timing.observations.map((t) => {
    const { date, expectedUsClose, fundReceiptVerified } = t;
    const packets = references.get(date) ?? [];
    const first = (predicate) => packets.find(predicate)?.observedAt ?? null;
    const officialEodAt = packets[0]?.observedAt ?? null;
    const pairedFredMissingAt = first(({ pairedFred }) => pairedFred === "missing");
    const pairedFredMatchedAt = first(({ pairedFred }) => pairedFred === "matched");
    const officialValues = new Set(packets.map(({ ndx }) => ndx.adjustedClose));
    const received = closes.get(expectedUsClose);
    const mismatch = officialValues.size > 1 || packets.some(({ ndx, pairedFred }) =>
      ndx.date !== expectedUsClose || pairedFred === "mismatch" || (received != null && ndx.adjustedClose !== received));
    const reconciliation = !packets.length ? "no_public_reference" : mismatch ? "conflict" :
      received == null ? "waiting_for_verified_fred" : "matched_verified_fred";
    const receipt = openReceipts.get(date);
    const actualCutoff = fundReceiptVerified ? new Date(date + "T" + t.cutoffLocal + ":00+08:00").toISOString() : null;
    const timely = !actualCutoff || mismatch ? [] : packets.filter(({ ndx, observedAt }) =>
      observedAt < actualCutoff && observedAt <= receipt.recordedAt && ndx.date === receipt.entry.priorCloseDate &&
      ndx.adjustedClose === receipt.entry.priorClose);
    return { date, expectedUsClose, publicPackets: packets.length, officialEodAt, pairedFredMissingAt, pairedFredMatchedAt, reconciliation,
      verifiedFredAt: t.firstVerifiedCaptureAt, cutoffBasis: t.cutoffBasis, cutoffTiming: t.status,
      fundReceiptVerified, publicReferenceBeforeReceiptAndCutoff: timely.length > 0,
      pairedFredMissingBeforeReceiptAndCutoff: timely.some(({ pairedFred }) => pairedFred === "missing") };
  });
  const included = new Set(observations.map(({ date }) => date));
  const count = (test) => observations.filter(test).length;
  return { scope: "read_only_public_source_comparison_not_fund_access_or_scoring", from, through, asOf, observations,
    excludedReferenceDates: [...references.keys()].filter((date) => !included.has(date)),
    counts: { assessedDates: observations.length, publicReferenceDates: count((o) => !!o.publicPackets),
      pairedFredMissingDates: count((o) => !!o.pairedFredMissingAt), pairedFredMatchedDates: count((o) => !!o.pairedFredMatchedAt),
      sourceConflictDates: count((o) => o.reconciliation === "conflict"), verifiedOpenReceiptDates: count((o) => o.fundReceiptVerified),
      publicReferenceBeforeReceiptAndCutoffDates: count((o) => o.publicReferenceBeforeReceiptAndCutoff),
      pairedFredMissingBeforeReceiptAndCutoffDates: count((o) => o.pairedFredMissingBeforeReceiptAndCutoff) },
    authorizesChange: false, canBackdate: false, createsCutoffEvidence: false };
}

function findObservedNasdaqEod({ directory, date, expectedDate, asOf, calendar }) {
  if (!iso(asOf) || !isDate(date) || !isDate(expectedDate) || date !== localDay(asOf) ||
      checkPriorClose({ date, asOf, calendar, actualDate: expectedDate }).status !== "available") {
    throw new Error("Use an exact completed prior close for today's observed Nasdaq EOD");
  }
  const references = readReferences(directory, asOf, calendar).filter((o) => o.date === date);
  if (!references.length) return null;
  const first = references[0];
  if (references.some(({ ndx, pairedFred }) =>
    ndx.date !== expectedDate || ndx.adjustedClose !== first.ndx.adjustedClose || pairedFred === "mismatch")) {
    throw new Error("Stored public observations conflict for today's prior close");
  }
  return { bytes: readChecked(directory, first.ndxHash, ".nasdaq-ndx-eod.json"),
    observedAt: first.observedAt, observationSha256: first.hash };
}

module.exports = { auditPublicObservations, auditPublicObservationRange, findObservedNasdaqEod };
