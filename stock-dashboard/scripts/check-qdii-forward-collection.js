const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildReviewCollection } = require("../lib/qdii-review-collection");
const { buildSouthernReviewForward } = require("../lib/qdii-southern-review-forward");
const { buildSouthernPullbackForward } = require("../lib/qdii-southern-pullback-forward");
const { implementationDigest: parentImplementation } = require("./study-qdii-forward-shadow");
const { implementationDigest: reviewImplementation } = require("./study-qdii-southern-review-forward");
const { implementationDigest: pullbackImplementation } = require("./study-qdii-southern-pullback-forward");

const root = join(__dirname, "..");
const json = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));
const fingerprint = (file) => digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"));

try {
  if (process.argv.length !== 2) throw new Error("This read-only command accepts no arguments");
  const configuration = (name) => json("research-protocols", name + ".json");
  const protocol = configuration("qdii-southern-review-forward-v1");
  const pullbackProtocol = configuration("qdii-southern-pullback-forward-v1");
  const southern = configuration("qdii-southern-i-forward-shadow-v1");
  const feed = configuration("top-up-forward-v1");
  const localDip = configuration("top-up-local-forward-v2");
  const parentPin = digest(JSON.stringify([parentImplementation(), fingerprint("lib/qdii-southern-shadow.js")]));
  if (protocol.implementationSha256 !== reviewImplementation() || pullbackProtocol.implementationSha256 !== pullbackImplementation() ||
      southern.implementationSha256 !== parentPin || southern.feedProtocolSha256 !== digest(JSON.stringify(feed))) {
    throw new Error("A frozen trial or its market/receipt dependencies fail fingerprint verification");
  }
  const asOf = new Date().toISOString(), local = join(root, ".local-research");
  const journal = json(".local-research", "top-up-forward-v1.journal.json");
  const directory = join(local, "forward-evidence");
  const { market, calendarExtension, ...verifiedArchive } = readForwardArchive({ directory, journal, feed, localDip });
  if (!market) throw new Error("Use the source-verified forward archive");
  const captureHistory = auditSavedCaptureInputs({ directory, journal, feed, localDip,
    verifiedArchive: { ...verifiedArchive, calendarExtension } });
  const captures = captureHistory.filter(({ status }) => status === "verified_saved_inputs")
    .map(({ capturedAt, through, captureSha256 }) => ({ capturedAt, through, hash: captureSha256 }));
  const checkedMarket = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  const archive = readSourcePrefix({ directory: join(local, "qdii-southern-i-forward-shadow-v1"), protocol: southern, asOf });
  const inputs = { southern, archive, market, checkedMarket, captures, asOf };
  const forward = buildSouthernReviewForward({ ...inputs, protocol });
  const pullback = buildSouthernPullbackForward({ ...inputs, protocol: pullbackProtocol });
  const calendar = { calendarVerifiedThrough: checkedMarket.calendarVerifiedThrough,
    closedDates: [...feed.calendar.closedDates, ...(calendarExtension?.closedDates ?? [])] };
  const report = buildReviewCollection({ ...inputs, calendar, protocol, forward, pullback, receipts: archive.receipts, captureHistory,
    nasdaqEodDates: archive.nasdaqEodDates });
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("QDII forward collection check failed:", error.message);
  process.exitCode = 1;
}
