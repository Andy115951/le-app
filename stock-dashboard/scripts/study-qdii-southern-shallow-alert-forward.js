const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildShallowAlertForward } = require("../lib/qdii-southern-shallow-alert-forward");
const { implementationDigest: parentImplementation } = require("./study-qdii-forward-shadow");

const root = join(__dirname, ".."), local = join(root, ".local-research");
const json = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));
const config = (name) => json("research-protocols", name + ".json");
const fingerprint = (path) => digest(readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n"));
const pinned = ["lib/qdii-southern-shallow-alert-forward.js", "lib/qdii-shallow-alert-transfer.js",
  "lib/top-up-alert-split.js", "lib/qdii-southern-terms-replay.js", "lib/top-up-burst-study.js",
  "lib/top-up-joint-friction.js", "lib/top-up-capture-lineage-audit.js", "lib/top-up-forward-archive.js",
  "lib/top-up-local-forward.js", "lib/top-up-forward.js", "lib/qdii-forward-sources.js", "lib/qdii-prior-close.js",
  "scripts/study-qdii-southern-shallow-alert-forward.js"];
const implementationDigest = () => digest(JSON.stringify(pinned.map((path) => [path, fingerprint(path)])));

function main() {
  if (process.argv.length !== 2) throw new Error("Use the verified local archives only; no arguments or writes");
  const protocol = config("qdii-southern-shallow-alert-shadow-v1");
  const southern = config("qdii-southern-i-forward-shadow-v1");
  const feed = config("top-up-forward-v1"), localDip = config("top-up-local-forward-v2");
  const parentPin = digest(JSON.stringify([parentImplementation(), fingerprint("lib/qdii-southern-shadow.js")]));
  if (protocol.implementationSha256 !== implementationDigest() || southern.implementationSha256 !== parentPin ||
      southern.feedProtocolSha256 !== digest(JSON.stringify(feed))) throw new Error("A frozen source or scoring fingerprint changed");
  const asOf = new Date().toISOString(), directory = join(local, "forward-evidence");
  const journal = json(".local-research", "top-up-forward-v1.journal.json");
  const { market, calendarExtension, ...verifiedArchive } = readForwardArchive({ directory, journal, feed, localDip });
  if (!market) throw new Error("Reconcile the original local index archive before checking the shallow-alert protocol");
  const captureHistory = auditSavedCaptureInputs({ directory, journal, feed, localDip,
    verifiedArchive: { ...verifiedArchive, calendarExtension } });
  const archive = readSourcePrefix({ directory: join(local, southern.id), protocol: southern, asOf });
  const checked = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  console.log(JSON.stringify(buildShallowAlertForward({ protocol, southern, archive, market, checked, captureHistory, asOf }), null, 2));
}

if (require.main === module) {
  try { main(); }
  catch (error) { console.error("Southern shallow-alert forward check failed:", error.message); process.exitCode = 1; }
}

module.exports = { implementationDigest };
