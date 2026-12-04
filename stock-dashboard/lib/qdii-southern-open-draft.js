const { closeSync, constants, fstatSync, openSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { digest, parseFredNdxCsv } = require("./top-up-forward");
const { archivePublicBytes, readSourcePrefix, recordWithSources } = require("./qdii-forward-sources");
const { SOURCE: STATUS_SOURCE, readSouthernStatusBytes, assertSouthernOpenQuota } = require("./qdii-southern-preflight");
const { SOURCE: NASDAQ_EOD_SOURCE, readNasdaqNdxEod } = require("./nasdaq-ndx-eod");
const { makeReceipt } = require("./qdii-southern-shadow");
const { FRED_SOURCE, priorCloseCalendar, checkPriorClose } = require("./qdii-prior-close");

const SHA = /^[a-f0-9]{64}$/;
const parse = (bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
const hash = (value) => digest(JSON.stringify(value));
const archivePath = (directory, sha256, type) => {
  if (!SHA.test(sha256 ?? "")) throw new Error("Use an exact SHA-256 identifier");
  return join(directory, sha256 + "." + type);
};

function readPinned(directory, sha256, type, maxSize = 2 * 1024 * 1024) {
  const file = archivePath(directory, sha256, type);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > maxSize) throw new Error("Draft inputs must be bounded regular files");
    const bytes = readFileSync(fd);
    if (bytes.length !== info.size || digest(bytes) !== sha256) throw new Error("A local draft or source no longer matches its hash");
    return { bytes, file, sha256 };
  } finally {
    closeSync(fd);
  }
}

function saveSouthernOpenDraft({ directory, protocol, entry, packetSha256 }) {
  if (protocol.shareCode !== "021000" || entry?.kind !== "open" || !SHA.test(packetSha256 ?? "")) {
    throw new Error("Only a reviewed-input Southern I open candidate can be saved as a draft");
  }
  const body = { version: 1, protocolSha256: hash(protocol), packetSha256, entry };
  return archivePublicBytes(join(directory, "open-drafts"), Buffer.from(JSON.stringify(body) + "\n"), "southern-open-draft.json").sha256;
}

function useSouthernOpenDraft({ directory, protocol, id, asOf, record = false, clock = () => new Date().toISOString() }) {
  const draft = parse(readPinned(join(directory, "open-drafts"), id, "southern-open-draft.json", 4096).bytes);
  const { entry, packetSha256 } = draft;
  if (draft.version !== 1 || protocol.shareCode !== "021000" || draft.protocolSha256 !== hash(protocol) ||
      entry?.kind !== "open" || entry.shareCode !== protocol.shareCode) {
    throw new Error("Open draft does not belong to the frozen Southern I protocol");
  }
  const inputsDir = join(directory, "daily-public-inputs");
  const packet = parse(readPinned(inputsDir, packetSha256, "packet.json", 8192).bytes);
  if (packet.status !== "draft_only" || packet.shareCode !== protocol.shareCode || packet.protocolId !== protocol.id ||
      packet.firstUnarchived || packet.openEntrySha256 !== hash(entry) || packet.capturedAt > asOf) {
    throw new Error("Draft does not match a usable source packet and original entry");
  }
  makeReceipt({ protocol, receipts: [], entry, recordedAt: packet.capturedAt });
  const calendar = priorCloseCalendar(parse(readPinned(inputsDir, packet.inputs.calendarSha256, "calendar.json").bytes));
  const closeCheck = checkPriorClose({ date: entry.date, asOf: packet.capturedAt, calendar, actualDate: entry.priorCloseDate });
  if (closeCheck.status !== "available") throw new Error("The draft does not have the expected completed Nasdaq close");
  const dealing = readPinned(inputsDir, packet.inputs.dealingSha256, "southern-status.json");
  assertSouthernOpenQuota(readSouthernStatusBytes(dealing.bytes), entry);
  const eod = packet.nasdaqEod?.status === "draft_pending_fred_reconciliation";
  const ndx = eod ? readPinned(inputsDir, packet.inputs.nasdaqEodSha256, "nasdaq-ndx-eod.json", 65536) :
    readPinned(inputsDir, packet.inputs.ndxSha256, "ndx.csv");
  const prior = eod ? readNasdaqNdxEod(ndx.bytes, entry.priorCloseDate) :
    parseFredNdxCsv(ndx.bytes.toString("utf8")).findLast(({ date }) => date < entry.date);
  if (prior?.date !== entry.priorCloseDate || prior.adjustedClose !== entry.priorClose) {
    throw new Error("The raw market source does not match the draft prior close");
  }
  const archive = readSourcePrefix({ directory, protocol, asOf });
  if (archive.firstUnarchived) throw new Error("The strict source archive already has an unverified receipt");
  const local = new Date(Date.parse(asOf) + 8 * 3600000).toISOString();
  const already = archive.receipts.some(({ entry: saved }) => saved.date === entry.date && saved.kind !== "nav");
  const expired = local.slice(0, 10) !== entry.date || local.slice(11, 16) >= entry.cutoffLocal;
  const status = already ? "availability_already_recorded" : expired ? "expired" : "review_before_recording";
  if (!record) return { status, draftId: id, capturedAt: packet.capturedAt,
    source: eod ? "nasdaq_eod_pending_fred" : "fred", entry, writesReceipt: false };
  if (status !== "review_before_recording") throw new Error("Draft cannot be recorded: " + status);
  const items = [
    { role: "dealing", url: STATUS_SOURCE, file: dealing.file, sha256: dealing.sha256 },
    { role: "ndx", url: eod ? NASDAQ_EOD_SOURCE : FRED_SOURCE, file: ndx.file, sha256: ndx.sha256 }
  ];
  return recordWithSources({ directory, protocol, entry, manifest: { items }, priorCloseCalendar: calendar, clock: () => {
    const recordedAt = clock();
    if (recordedAt < asOf) throw new Error("Local clock moved backward during draft review");
    return recordedAt;
  } });
}

module.exports = { saveSouthernOpenDraft, useSouthernOpenDraft, readPinned };
