const { readFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { buildTopUpForward, digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildQdiiForwardShadow } = require("../lib/qdii-forward-shadow");
const { buildSouthernShadow } = require("../lib/qdii-southern-shadow");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");
const { recordCathayOpenWithCheckedClose, verifyCathayWriteArchive } = require("../lib/qdii-cathay-close-audit");
const { implementationDigest } = require("./study-qdii-forward-shadow");
const { useSouthernOpenDraft } = require("../lib/qdii-southern-open-draft");
const { useSouthernNavQueue } = require("../lib/qdii-southern-nav-queue");
const { assertSouthernOpenRecordingDate, verifyReviewWriteArchive, reviewRecordingClock } = require("../lib/qdii-review-write-guard");
const { implementationDigest: reviewImplementationDigest } = require("./study-qdii-southern-review-forward");

const root = join(__dirname, "..");
const json = (p) => JSON.parse(readFileSync(p, "utf8"));

try {
  const args = process.argv.slice(2);
  const southern = args[0] === "--southern-i";
  if (southern) args.shift();
  const forReview = args[0] === "--for-review";
  if (forReview) args.shift();
  const [action, path, sidecarPath, ...rest] = args;
  const navDraft = ["inspect-nav-draft", "record-nav-draft"].includes(action);
  const draft = navDraft || ["inspect-draft", "record-draft"].includes(action);
  if (!path || rest.length || (!draft && !["record", "report"].includes(action)) ||
      (action === "record" && !sidecarPath) || (draft && (!southern || sidecarPath)) ||
      (forReview && (!southern || !["record", "record-draft", "inspect-draft"].includes(action)))) {
    throw new Error("Usage: study:qdii-shadow-sources -- [--southern-i [--for-review]] record <entry.json> <sources.json> | report <NASDAQ100.csv> [calendar-extension.json]; Southern only: --southern-i [--for-review] inspect-draft|record-draft <draft-id>, or inspect-nav-draft|record-nav-draft <nav-draft-id>");
  }
  const cohort = southern ? "qdii-southern-i-forward-shadow-v1" : "qdii-forward-shadow-v1";
  const directory = join(root, ".local-research", cohort);
  const protocol = json(join(root, "research-protocols", cohort + ".json"));
  const feed = json(join(root, "research-protocols", "top-up-forward-v1.json"));
  const base = implementationDigest();
  const pinned = southern ? digest(JSON.stringify([base,
    digest(readFileSync(join(root, "lib", "qdii-southern-shadow.js"), "utf8").replace(/\r\n/g, "\n"))])) : base;
  if (protocol.implementationSha256 !== pinned || protocol.feedProtocolSha256 !== digest(JSON.stringify(feed))) {
    throw new Error("Implementation or market feed differs from the frozen QDII shadow protocol");
  }
  const asOf = new Date().toISOString();
  const review = forReview ? json(join(root, "research-protocols", "qdii-southern-review-forward-v1.json")) : null;
  if (review && review.implementationSha256 !== reviewImplementationDigest()) {
    throw new Error("The frozen Southern review implementation does not match its protocol");
  }
  const archivedMarketInputs = () => ({ feed,
    directory: join(root, ".local-research", "forward-evidence"),
    journal: json(join(root, ".local-research", "top-up-forward-v1.journal.json")),
    localDip: json(join(root, "research-protocols", "top-up-local-forward-v2.json")) });
  const reviewEvidence = (entry, recordedAt) => verifyReviewWriteArchive({ entry, recordedAt, start: review.start, ...archivedMarketInputs() });
  const recordClock = (entry) => reviewRecordingClock({ entry, start: review.start, verify: (when) => reviewEvidence(entry, when) });
  if (draft) {
    const use = navDraft ? useSouthernNavQueue : useSouthernOpenDraft;
    const opts = { directory, protocol, asOf, id: path };
    let result;
    if (navDraft) result = use({ ...opts, record: action === "record-nav-draft" });
    else {
      const inspected = use(opts);
      assertSouthernOpenRecordingDate(inspected.entry);
      if (action === "record-draft") {
        result = use({ ...opts, record: true, ...(review ? { clock: recordClock(inspected.entry) } : {}) });
      } else {
        result = review ? { ...inspected, reviewWriteEvidence: reviewEvidence(inspected.entry, asOf) } : inspected;
      }
    }
    console.log(JSON.stringify(result, null, 2));
  } else if (action === "record") {
    let entry, manifest;
    try { entry = json(path); manifest = json(sidecarPath); } catch { throw new Error("Could not read entry and source manifests"); }
    if (southern) assertSouthernOpenRecordingDate(entry);
    const cathayOpen = !southern && entry?.kind === "open";
    const record = cathayOpen ? recordCathayOpenWithCheckedClose : recordWithSources;
    console.log(JSON.stringify(record({ directory, protocol, entry, manifest,
      ...(review ? { clock: recordClock(entry) } : {}),
      ...(cathayOpen ? { verifyPriorCapture: (recordedAt) => verifyCathayWriteArchive({ entry, protocol, recordedAt,
        ...archivedMarketInputs() }) } : {}),
      resolveFile: (file) => resolve(dirname(sidecarPath), file) }), null, 2));
  } else {
    const { receipts, ...archive } = readSourcePrefix({ directory, protocol, asOf });
    const market = parseFredNdxCsv(readFileSync(path, "utf8"));
    const calendarExtension = json(sidecarPath ?? join(root, "research-protocols", "nasdaq-calendar-extension-2027.json"));
    const checkedMarket = buildTopUpForward({ protocol: feed, market, capturedAt: asOf, calendarExtension }).report;
    const build = southern ? buildSouthernShadow : buildQdiiForwardShadow;
    const report = build({ protocol, receipts, asOf, market, marketCalendarThrough: checkedMarket.calendarVerifiedThrough,
      missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
    console.log(JSON.stringify({ ...report, archive }, null, 2));
  }
} catch (error) {
  console.error("QDII source archive failed:", error.message);
  process.exitCode = 1;
}
