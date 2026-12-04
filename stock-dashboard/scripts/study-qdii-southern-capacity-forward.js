const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildCapacityForward } = require("../lib/qdii-southern-capacity-forward");
const { implementationDigest: parentImplementation } = require("./study-qdii-forward-shadow");

const root = join(__dirname, ".."), local = join(root, ".local-research");
const json = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));
const config = (name) => json("research-protocols", name + ".json");
const fingerprint = (file) => digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"));
const pinned = ["lib/qdii-southern-capacity-forward.js", "lib/qdii-southern-capacity-sizing.js",
  "lib/qdii-southern-capacity-placebo.js", "lib/qdii-funded-depth-vxn.js", "lib/top-up-burst-study.js",
  "lib/top-up-capture-lineage-audit.js", "lib/top-up-forward-archive.js", "lib/top-up-local-forward.js",
  "lib/qdii-forward-sources.js", "lib/qdii-prior-close.js", "scripts/study-qdii-southern-capacity-forward.js"];
const implementationDigest = () => digest(JSON.stringify(pinned.map((file) => [file, fingerprint(file)])));

function main() {
  if (process.argv.length !== 2) throw new Error("Use the existing, local verified archive; no arguments or writes");
  const protocol = config("qdii-southern-capacity-forward-v1");
  const southern = config("qdii-southern-i-forward-shadow-v1");
  const feed = config("top-up-forward-v1"), localDip = config("top-up-local-forward-v2");
  const parentPin = digest(JSON.stringify([parentImplementation(), fingerprint("lib/qdii-southern-shadow.js")]));
  if (protocol.implementationSha256 !== implementationDigest() || southern.implementationSha256 !== parentPin ||
      southern.feedProtocolSha256 !== digest(JSON.stringify(feed))) throw new Error("A frozen source or scorer fingerprint changed");
  const asOf = new Date().toISOString();
  const directory = join(local, "forward-evidence");
  const journal = json(".local-research", "top-up-forward-v1.journal.json");
  const verifiedArchive = readForwardArchive({ directory, journal, feed, localDip });
  const { market, calendarExtension } = verifiedArchive;
  if (!market || verifiedArchive.status !== "verified_offline_replay") throw new Error("Use the verified market archive");
  const captures = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive })
    .filter(({ status }) => status === "verified_saved_inputs")
    .map(({ capturedAt, through, captureSha256 }) => ({ capturedAt, through, hash: captureSha256 }));
  const checkedMarket = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  const archive = readSourcePrefix({ directory: join(local, southern.id), protocol: southern, asOf });
  console.log(JSON.stringify({ asOf, ...buildCapacityForward({ protocol, southern, archive, market, checkedMarket, captures, asOf }) }, null, 2));
}

if (require.main === module) {
  try { main(); }
  catch (error) { console.error("Southern capacity forward shadow failed:", error.message); process.exitCode = 1; }
}

module.exports = { implementationDigest };
