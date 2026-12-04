const { join } = require("node:path");
const { digest } = require("./top-up-forward");
const { archivePublicBytes, readSourcePrefix, recordWithSources } = require("./qdii-forward-sources");
const { SOURCE, extractSouthernNav, southernDistributionsAsOf, checkSouthernNav, fetchSouthernNav } = require("./qdii-southern-nav-check");
const { readPinned } = require("./qdii-southern-open-draft");

const DAY = 86400000;
const LIMIT = 10;
const NAV_FILE = "southern-nav.json";
const DRAFT_FILE = "southern-nav-draft.json";
const parse = (bytes) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
const hash = (value) => digest(JSON.stringify(value));

function identifyQueue({ protocol, archive, asOf }) {
  if (protocol.shareCode !== "021000" || archive.firstUnarchived) {
    throw new Error("Southern NAV queue needs a complete source-verified availability archive");
  }
  const states = new Map(), marks = new Map();
  for (const { entry } of archive.receipts) {
    if (entry.kind === "nav") marks.set(entry.date, entry);
    else states.set(entry.date, entry.kind);
  }
  const today = new Date(Date.parse(asOf) + 8 * 3600000).toISOString().slice(0, 10);
  let gap = null;
  const needed = [];
  for (let i = Date.parse(protocol.start); i < Date.parse(today); i += DAY) {
    const day = new Date(i);
    if ([0, 6].includes(day.getUTCDay())) continue;
    const date = day.toISOString().slice(0, 10);
    const state = states.get(date);
    if (!state) { gap = date; break; }
    if (state === "open" && !marks.has(date)) needed.push(date);
  }
  return { today, gap, needed, marks };
}

function scoreQueue({ protocol, archive, asOf, queue, snapshot }) {
  const sourceThrough = extractSouthernNav(snapshot).at(-1).date;
  // Check already recorded marks against the complete available snapshot before proposing new ones.
  checkQueuedNav({ protocol, archive, asOf, targetDate: sourceThrough, snapshot });
  const entries = [];
  let waitingForNav = null;
  for (const date of queue.needed.slice(0, LIMIT)) {
    const result = checkQueuedNav({ protocol, snapshot, archive, asOf, targetDate: date });
    if (!result.candidateNavEntry) { waitingForNav = date; break; }
    entries.push(result.candidateNavEntry);
  }
  return { sourceThrough, waitingForNav, entries };
}

function checkQueuedNav({ protocol, snapshot, archive, asOf, targetDate }) {
  return checkSouthernNav({ protocol, snapshot, receipts: archive.receipts, asOf, targetDate,
    distributions: southernDistributionsAsOf(archive.southernDistributions, targetDate) });
}
async function prepareSouthernNavQueue({ directory, protocol, asOf, fetcher = fetch, localNav }) {
  const archive = readSourcePrefix({ directory, protocol, asOf });
  const queue = identifyQueue({ protocol, archive, asOf });
  const common = { dateShanghai: queue.today, firstAvailabilityGap: queue.gap, pendingDates: queue.needed,
    maxBatch: LIMIT, writesReceipt: false };
  if (!queue.needed.length) return { ...common, status: queue.today < protocol.start ? "awaiting_start" :
    queue.gap ? "availability_gap" : "nothing_pending", draftId: null, entries: [] };
  const through = queue.needed[Math.min(queue.needed.length, LIMIT) - 1];
  const bytes = localNav ?? await fetchSouthernNav(through, asOf, fetcher);
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 2 * 1024 * 1024) {
    throw new Error("Provide a bounded public Southern NAV response");
  }
  const result = scoreQueue({ protocol, archive, asOf, queue, snapshot: parse(bytes) });
  if (!result.entries.length) return { ...common, ...result, status: "awaiting_published_nav", draftId: null };
  const source = archivePublicBytes(join(directory, "nav-drafts"), bytes, NAV_FILE);
  const body = { version: 1, protocolSha256: hash(protocol), preparedAt: asOf, sourceSha256: source.sha256,
    entries: result.entries };
  const draft = archivePublicBytes(join(directory, "nav-drafts"), Buffer.from(JSON.stringify(body) + "\n"), DRAFT_FILE);
  return { ...common, ...result, status: "draft_only", draftId: draft.sha256 };
}

function useSouthernNavQueue({ directory, protocol, asOf, id, record = false, clock = () => new Date().toISOString() }) {
  const path = join(directory, "nav-drafts");
  const draft = parse(readPinned(path, id, DRAFT_FILE, 8192).bytes);
  if (draft.version !== 1 || draft.protocolSha256 !== hash(protocol) || typeof draft.preparedAt !== "string" ||
      draft.preparedAt > asOf || !Array.isArray(draft.entries) || draft.entries.length < 1 || draft.entries.length > LIMIT ||
      draft.entries.some((entry, i) => entry.kind !== "nav" || entry.shareCode !== "021000" ||
        (i && draft.entries[i - 1].date >= entry.date))) throw new Error("NAV draft does not match the frozen Southern I protocol");
  const archive = readSourcePrefix({ directory, protocol, asOf });
  const queue = identifyQueue({ protocol, archive, asOf });
  const source = readPinned(path, draft.sourceSha256, NAV_FILE);
  const snapshot = parse(source.bytes);
  const sourceThrough = extractSouthernNav(snapshot).at(-1).date;
  checkQueuedNav({ protocol, snapshot, asOf, archive, targetDate: sourceThrough });
  const written = [], pending = [];
  for (const entry of draft.entries) {
    if (queue.gap && entry.date >= queue.gap) throw new Error("Draft extends past the first missing availability receipt");
    if (queue.marks.has(entry.date)) {
      if (hash(queue.marks.get(entry.date)) !== hash(entry)) throw new Error("Draft disagrees with an existing NAV receipt");
      written.push(entry.date);
    } else {
      const checked = checkQueuedNav({ protocol, snapshot, archive, asOf, targetDate: entry.date });
      if (!checked.candidateNavEntry || hash(entry) !== hash(checked.candidateNavEntry)) {
        throw new Error("Draft NAV no longer matches published evidence or the open receipt");
      }
      pending.push(entry);
    }
  }
  if (pending.some((entry, i) => entry.date !== queue.needed[i])) throw new Error("Record NAV drafts in the current queue order");
  if (!record) return { status: pending.length ? "review_before_recording" : "already_recorded",
    draftId: id, entries: draft.entries, alreadyRecorded: written, writesReceipt: false };
  const receipts = pending.map((entry) => recordWithSources({ directory, protocol, entry,
    manifest: { items: [{ role: "nav", url: SOURCE, file: source.file, sha256: source.sha256 }] },
    clock: () => {
      const now = clock();
      if (now < asOf) throw new Error("Local clock moved backward during NAV review");
      return now;
    } }));
  return { status: receipts.length ? "recorded" : "already_recorded", draftId: id, alreadyRecorded: written, receipts };
}

module.exports = { identifyQueue, prepareSouthernNavQueue, useSouthernNavQueue };
