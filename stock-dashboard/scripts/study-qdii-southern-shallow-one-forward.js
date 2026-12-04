const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildSouthernShallowOneForward } = require("../lib/qdii-southern-shallow-one-forward");
const { implementationDigest: parentImplementation } = require("./study-qdii-forward-shadow");
const { implementationDigest: depthImplementation } = require("./study-qdii-southern-pullback-forward");

const root = join(__dirname, ".."), local = join(root, ".local-research");
const name = "qdii-southern-shallow-one-shadow-v1";
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const config = (id) => read(join(root, "research-protocols", id + ".json"));
const fingerprint = (file) => digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"));
const pinned = ["lib/qdii-southern-shallow-one-forward.js", "lib/top-up-capture-lineage.js",
  "lib/top-up-local-forward.js", "scripts/study-qdii-southern-shallow-one-forward.js"];
const implementationDigest = () => digest(JSON.stringify(pinned.map((file) => [file, fingerprint(file)])));

function main() {
  if (process.argv.length !== 2) throw new Error("This shadow uses the verified local archives only");
  const protocol = config(name), southern = config("qdii-southern-i-forward-shadow-v1");
  const feed = config("top-up-forward-v1"), localDip = config("top-up-local-forward-v2");
  const depth = config("qdii-southern-pullback-forward-v1");
  const parentPin = digest(JSON.stringify([parentImplementation(), fingerprint("lib/qdii-southern-shadow.js")]));
  if (protocol.implementationSha256 !== implementationDigest() ||
      protocol.depthProtocolSha256 !== digest(JSON.stringify(depth)) || depth.implementationSha256 !== depthImplementation() ||
      southern.implementationSha256 !== parentPin || southern.feedProtocolSha256 !== digest(JSON.stringify(feed))) {
    throw new Error("A shadow dependency does not match its frozen fingerprint");
  }
  const asOf = new Date().toISOString();
  const journal = read(join(local, "top-up-forward-v1.journal.json"));
  const directory = join(local, "forward-evidence");
  const { market, calendarExtension, ...verifiedArchive } = readForwardArchive({ directory, journal, feed, localDip });
  if (!market) throw new Error("Use the verified market archive before scoring");
  const captures = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive }).filter(
    ({ status }) => status === "verified_saved_inputs").map(({ captureSha256, ...row }) => ({ ...row, hash: captureSha256 }));
  const checkedMarket = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  const archive = readSourcePrefix({ directory: join(local, "qdii-southern-i-forward-shadow-v1"), protocol: southern, asOf });
  const report = buildSouthernShallowOneForward({ protocol, southern, archive, market, checkedMarket, captures, asOf });
  console.log(JSON.stringify({ ...report, asOf, checkedSavedCaptures: captures.length }, null, 2));
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    console.error("Southern shallow-one shadow failed:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { implementationDigest };
