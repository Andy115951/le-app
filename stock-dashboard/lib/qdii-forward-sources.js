const { randomUUID } = require("node:crypto");
const { closeSync, constants, existsSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync,
  writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { digest, completedCloseThrough, parseFredNdxCsv } = require("./top-up-forward");
const { SOURCE: NASDAQ_EOD_SOURCE, readNasdaqNdxEod } = require("./nasdaq-ndx-eod");
const { FRED_SOURCE, defaultPriorCloseCalendar, checkPriorClose } = require("./qdii-prior-close");
const { SOURCE: SOUTHERN_STATUS, readSouthernStatusBytes, assertSouthernOpenQuota } = require("./qdii-southern-preflight");
const { SOURCE: SOUTHERN_NAV, checkSouthernNav, southernDistributionsAsOf } = require("./qdii-southern-nav-check");
const cathayEvidence = require("./qdii-forward-shadow");
const southernEvidence = require("./qdii-southern-shadow");

const MAX_BYTES = 20 * 1024 * 1024;
const hashPattern = /^[0-9a-f]{64}$/;
const fund = ["www.gtfund.com", "e.gtfund.com", "st.gtfund.com", "gtfund.com", "static.cninfo.com.cn"];
const southern = ["www.nffund.com", "nffund.com"];
const nasdaq = ["nasdaq.com", "www.nasdaq.com", "www.nasdaqtrader.com", "nasdaqtrader.com"];
const MARKET_DOMAINS = { exchange: nasdaq, ndx: [...nasdaq, "fred.stlouisfed.org"] };
const ROLES = { open: ["dealing", "ndx"], closed: ["dealing"], nav: ["nav"] };
const ordinal = (i) => String(i + 1).padStart(8, "0") + ".json";
const json = (bytes) => Buffer.from(JSON.stringify(bytes) + "\n");

function checkUrl(raw, role, protocol) {
  const domains = ["dealing", "nav", "distribution"].includes(role) ? (protocol.shareCode === "021000" ? southern : fund) : MARKET_DOMAINS[role];
  let url;
  try { url = new URL(raw); } catch { throw new Error("Source must use a public HTTPS URL"); }
  if (protocol.shareCode === "021000" && role === "ndx" && url.href === NASDAQ_EOD_SOURCE) return url.href;
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
      !domains?.includes(url.hostname)) throw new Error("Source URL is not a credential-free official endpoint for this role");
  return url.href;
}

function checkNasdaqEod(bytes, { entry, recordedAt }) {
  if (entry.kind !== "open" || entry.priorCloseDate > completedCloseThrough(recordedAt) ||
      readNasdaqNdxEod(bytes, entry.priorCloseDate).adjustedClose !== entry.priorClose) {
    throw new Error("The Nasdaq EOD source does not match the prior close of the pre-cutoff receipt");
  }
}

function southernOpenStatusSource(sources) {
  const status = sources.filter(({ role }) => role === "dealing");
  if (status.length !== 1 || status[0].url !== SOUTHERN_STATUS) {
    throw new Error("Southern open evidence requires exactly one official public status response");
  }
  return status[0];
}

function checkRoles(items, kind, protocol) {
  const required = ROLES[kind];
  if (!required || !Array.isArray(items) || !items.length || items.length > 8) throw new Error("Supply source files for this receipt kind");
  const roles = items.map((item) => item?.role);
  if (required.some((role) => !roles.includes(role)) || roles.some((role) =>
    !required.includes(role) && !(kind === "closed" && role === "exchange") &&
      !(kind === "nav" && protocol.shareCode === "021000" && role === "distribution"))) {
    throw new Error("Source roles do not match the availability or NAV receipt");
  }
}

function southernNavEvidence(sources, claims = []) {
  const nav = sources.filter(({ role }) => role === "nav");
  if (nav.length !== 1 || nav[0].url !== SOUTHERN_NAV) {
    throw new Error("Southern NAV evidence requires exactly one original public NAV response");
  }
  const notices = new Set(sources.filter(({ role }) => role === "distribution").map(({ sha256 }) => sha256));
  if (!Array.isArray(claims) || claims.length > 32 || claims.some((row) => !row ||
      Object.keys(row).some((key) => !["date", "cashPerUnit", "reportedReturnPercent", "announcementSha256"].includes(key)) ||
      !notices.has(row.announcementSha256)) ||
      [...notices].some((id) => !claims.some(({ announcementSha256 }) => announcementSha256 === id))) {
    throw new Error("Each declared Southern distribution needs its archived issuer announcement SHA-256");
  }
  return { source: nav[0], claims };
}

function combinedSouthernDistributions(verified, claims, date) {
  const prior = new Map(verified.map((claim) => [claim.date, claim]));
  for (const claim of claims) {
    const previous = prior.get(claim.date);
    if (previous && previous.announcementSha256 !== claim.announcementSha256) {
      throw new Error("A verified Southern distribution announcement cannot be replaced");
    }
  }
  return southernDistributionsAsOf(verified, date, claims.map(({ announcementSha256, ...claim }) => claim));
}

function assertSouthernNavEvidence({ snapshot, distributions, receipt, receipts, protocol }) {
  const { recordedAt, entry } = receipt;
  const checked = checkSouthernNav({ protocol, snapshot, receipts, asOf: recordedAt, targetDate: entry.date, distributions });
  const expected = checked.candidateNavEntry?.reinvestedNav;
  if (expected === undefined || Math.abs(expected - entry.reinvestedNav) > 1e-9 * expected) {
    throw new Error("Southern NAV receipt does not match the published reinvested basis and verified open date");
  }
}

function southernNavSnapshot(bytes) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new Error("Southern NAV evidence must be the original public NAV JSON"); }
}

function assertDistributionPdf(bytes) {
  if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new Error("Archive the official Southern distribution announcement PDF");
  }
}

function readBounded(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const dataInfo = fstatSync(fd);
    if (!dataInfo.isFile() || dataInfo.size < 1 || dataInfo.size > MAX_BYTES) throw new Error("Source must be a bounded nonempty regular file");
    const bytes = readFileSync(fd);
    if (!bytes.length || bytes.length > MAX_BYTES) throw new Error("Source size changed beyond the supported range");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function publish(directory, name, bytes, reuse = true) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, ".pending-" + randomUUID());
  writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
  try {
    linkSync(temporary, join(directory, name));
  } catch (error) {
    if (!reuse || error.code !== "EEXIST" || !readBounded(join(directory, name)).equals(bytes)) {
      throw new Error("An existing QDII evidence file cannot be replaced", { cause: error });
    }
  } finally {
    unlinkSync(temporary);
  }
}

function readShadowReceipts(directory) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter((name) => /^\d{8}\.json$/.test(name)).sort().map((name, i) => {
    if (name !== ordinal(i)) throw new Error("QDII receipt sequence has a gap");
    return JSON.parse(readBounded(join(directory, name)));
  });
}

function archivePublicBytes(directory, bytes, suffix) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES ||
      typeof suffix !== "string" || !/^[a-z0-9.-]{1,40}$/.test(suffix)) throw new Error("Invalid bounded public artifact");
  const sha256 = digest(bytes);
  const name = sha256 + "." + suffix;
  publish(directory, name, bytes);
  return { sha256, path: join(directory, name) };
}

function sourcePayload(receipt, sources, distributions) {
  const { hash: receiptSha256, recordedAt, entry: { kind, date } } = receipt;
  return { version: 1, receiptSha256, recordedAt, kind, date, sources,
    ...(distributions?.length ? { distributions } : {}) };
}

function recordWithSources({ directory, protocol, asOf, entry, manifest, resolveFile = (path) => path,
  clock = () => new Date().toISOString(), priorCloseCalendar = defaultPriorCloseCalendar }) {
  const receipts = readShadowReceipts(directory);
  const { makeReceipt } = protocol.shareCode === "021000" ? southernEvidence : cathayEvidence;
  checkRoles(manifest?.items, entry?.kind, protocol);
  const inputs = manifest.items.map(({ role, url, file, sha256: expected }) => {
    const safeUrl = checkUrl(url, role, protocol);
    if (typeof file !== "string" || !file.length) throw new Error("Each public source needs a saved file");
    let bytes;
    try { bytes = readBounded(resolveFile(file)); } catch { throw new Error("Could not read a nonempty bounded source file"); }
    const sha256 = digest(bytes);
    if (expected !== undefined && (!hashPattern.test(expected) || expected !== sha256)) {
      throw new Error("Public evidence no longer matches its expected hash");
    }
    return { role, url: safeUrl, sha256, size: bytes.length, bytes };
  });
  if (new Set(inputs.map(({ role, sha256 }) => role + ":" + sha256)).size !== inputs.length) {
    throw new Error("Duplicate artifact for a source role");
  }
  const receipt = makeReceipt({ protocol, receipts, entry, recordedAt: asOf ?? clock() });
  if (protocol.shareCode === "021000" && receipt.entry.kind === "open") {
    const { date, priorCloseDate, priorClose } = receipt.entry;
    const checked = checkPriorClose({ date, asOf: receipt.recordedAt, calendar: priorCloseCalendar, actualDate: priorCloseDate });
    if (checked.status !== "available") throw new Error("Record the expected completed Nasdaq close, not an earlier market session");
    assertSouthernOpenQuota(readSouthernStatusBytes(southernOpenStatusSource(inputs).bytes), receipt.entry);
    const quotes = inputs.filter(({ role }) => role === "ndx");
    if (quotes.length !== 1 || ![FRED_SOURCE, NASDAQ_EOD_SOURCE].includes(quotes[0].url)) {
      throw new Error("Southern open evidence requires exactly one official FRED or Nasdaq EOD source");
    }
    if (quotes[0].url === FRED_SOURCE) {
      const latest = parseFredNdxCsv(quotes[0].bytes.toString("utf8")).at(-1);
      if (latest?.date !== priorCloseDate || latest.adjustedClose !== priorClose) {
        throw new Error("The FRED source does not match the prior close of the pre-cutoff receipt");
      }
    }
  }
  for (const { url, bytes } of inputs) if (url === NASDAQ_EOD_SOURCE) checkNasdaqEod(bytes, receipt);
  const useSouthernNav = protocol.shareCode === "021000" && receipt.entry.kind === "nav";
  if (!useSouthernNav && manifest.distributions !== undefined) throw new Error("Distribution claims are only accepted for Southern NAV");
  if (useSouthernNav) {
    const { source, claims } = southernNavEvidence(inputs, manifest.distributions);
    for (const { role, bytes } of inputs) if (role === "distribution") assertDistributionPdf(bytes);
    const archive = readSourcePrefix({ directory, protocol, asOf: receipt.recordedAt });
    if (archive.firstUnarchived) throw new Error("Southern NAV requires a complete source-verified receipt prefix");
    const distributions = combinedSouthernDistributions(archive.southernDistributions ?? [], claims, receipt.entry.date);
    assertSouthernNavEvidence({ snapshot: southernNavSnapshot(source.bytes), distributions, receipt, receipts: archive.receipts, protocol });
  }
  const ins = join(directory, "source-objects");
  const records = join(directory, "source-receipts");
  for (const { sha256, bytes } of inputs) publish(ins, sha256, bytes);
  const payload = sourcePayload(receipt, inputs.map(({ bytes, ...source }) => source), manifest.distributions);
  const sha256 = digest(json(payload));
  // Commit source payload first so a seen numeric receipt always has its archived bytes.
  publish(records, receipt.hash + ".json", json({ ...payload, sha256 }));
  publish(directory, ordinal(receipts.length), json(receipt), false);
  return { receiptSha256: receipt.hash, sourceReceiptSha256: sha256, date: receipt.entry.date, kind: receipt.entry.kind,
    recordedAt: receipt.recordedAt, artifacts: inputs.length };
}

function readSourcePrefix({ directory, protocol, asOf }) {
  const receipts = readShadowReceipts(directory);
  const { indexEvidence } = protocol.shareCode === "021000" ? southernEvidence : cathayEvidence;
  indexEvidence(protocol, receipts, asOf);
  const checked = [];
  const verified = new Map();
  const southernStatuses = new Map();
  const southernNavs = new Map();
  const southernDistributions = new Map();
  const nasdaqEodDates = [];
  let firstUnarchived = null;
  for (const receipt of receipts) {
    const target = join(directory, "source-receipts", receipt.hash + ".json");
    if (!existsSync(target)) {
      firstUnarchived = { date: receipt.entry.date, kind: receipt.entry.kind };
      break;
    }
    const packet = JSON.parse(readBounded(target));
    checkRoles(packet.sources, receipt.entry.kind, protocol);
    const sources = packet.sources.map(({ role, url, sha256, size }) => {
      if (typeof sha256 !== "string" || !hashPattern.test(sha256) || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES) {
        throw new Error("Archived source reference is invalid");
      }
      return { role, url: checkUrl(url, role, protocol), sha256, size };
    });
    const useSouthernNav = protocol.shareCode === "021000" && receipt.entry.kind === "nav";
    if (!useSouthernNav && packet.distributions !== undefined) throw new Error("Distribution claims are only accepted for Southern NAV");
    const payload = sourcePayload(receipt, sources, packet.distributions);
    const sha256 = digest(json(payload));
    if (!json({ ...payload, sha256 }).equals(json(packet))) throw new Error("Source receipt no longer matches the frozen receipt or artifact list");
    const statusSource = protocol.shareCode === "021000" && receipt.entry.kind === "open"
      ? southernOpenStatusSource(sources) : null;
    const nav = useSouthernNav ? southernNavEvidence(sources, packet.distributions) : null;
    let hasNasdaqEod = false;
    for (const source of sources) {
      const { sha256: id, size, url } = source;
      const eod = url === NASDAQ_EOD_SOURCE;
      const readStatus = source === statusSource && !southernStatuses.has(id);
      const readNav = source === nav?.source && !southernNavs.has(id);
      if (!verified.has(id) || eod || readStatus || readNav || source.role === "distribution") {
        let bytes;
        try { bytes = readBounded(join(directory, "source-objects", id)); } catch { throw new Error("An archived public source is missing or unreadable"); }
        if (digest(bytes) !== id) throw new Error("An archived public source has changed");
        verified.set(id, bytes.length);
        if (eod) checkNasdaqEod(bytes, receipt);
        if (readStatus) southernStatuses.set(id, readSouthernStatusBytes(bytes));
        if (readNav) southernNavs.set(id, southernNavSnapshot(bytes));
        if (source.role === "distribution") assertDistributionPdf(bytes);
      }
      if (verified.get(id) !== size) throw new Error("An archived public source does not match its recorded size");
      if (source === statusSource) assertSouthernOpenQuota(southernStatuses.get(id), receipt.entry);
      hasNasdaqEod ||= eod;
    }
    if (nav) {
      const distributions = combinedSouthernDistributions([...southernDistributions.values()], nav.claims, receipt.entry.date);
      assertSouthernNavEvidence({ snapshot: southernNavs.get(nav.source.sha256), distributions, receipt, receipts: checked, protocol });
      for (const claim of nav.claims) southernDistributions.set(claim.date, claim);
    }
    if (hasNasdaqEod) nasdaqEodDates.push(receipt.entry.date);
    checked.push(receipt);
  }
  return { receipts: checked, archivedReceipts: checked.length, totalReceipts: receipts.length,
    distinctArtifacts: verified.size, firstUnarchived, nasdaqEodDates,
    ...(southernDistributions.size ? { southernDistributions: [...southernDistributions.values()].sort((a, b) => a.date.localeCompare(b.date)) } : {}) };
}

module.exports = { recordWithSources, readSourcePrefix, archivePublicBytes };
