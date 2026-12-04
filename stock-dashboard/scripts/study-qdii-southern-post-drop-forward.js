const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildSouthernPostDropForward } = require("../lib/qdii-southern-post-drop-forward");
const { implementationDigest: originalImplementation } = require("./study-qdii-forward-shadow");

const root = join(__dirname, "..");
const json = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));
const fingerprint = (file) => digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"));
const pinned = ["lib/qdii-southern-post-drop-forward.js", "lib/top-up-burst-study.js",
  "scripts/study-qdii-southern-post-drop-forward.js"];
const implementationDigest = () => digest(JSON.stringify(pinned.map((file) => [file, fingerprint(file)])));

function main() {
  if (process.argv.length !== 2) throw new Error("This read-only report takes no arguments");
  const configuration = (name) => json("research-protocols", name + ".json");
  const protocol = configuration("qdii-southern-post-drop-forward-v1");
  const southern = configuration("qdii-southern-i-forward-shadow-v1");
  const feed = configuration("top-up-forward-v1");
  const localDip = configuration("top-up-local-forward-v2");
  const parentPin = digest(JSON.stringify([originalImplementation(), fingerprint("lib/qdii-southern-shadow.js")]));
  if (protocol.implementationSha256 !== implementationDigest() || southern.implementationSha256 !== parentPin ||
      southern.feedProtocolSha256 !== digest(JSON.stringify(feed))) {
    throw new Error("Post-drop, Southern parent or market feed differs from the frozen implementation");
  }
  const asOf = new Date().toISOString(), location = join(root, ".local-research");
  const journal = json(".local-research", "top-up-forward-v1.journal.json");
  const { market, calendarExtension } = readForwardArchive({
    directory: join(location, "forward-evidence"), journal, feed, localDip
  });
  if (!market) throw new Error("Use the verified read-only forward archive before scoring");
  const checkedMarket = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  const archive = readSourcePrefix({ directory: join(location, "qdii-southern-i-forward-shadow-v1"), protocol: southern, asOf });
  const result = buildSouthernPostDropForward({ protocol, southern, archive, market, checkedMarket, asOf });
  console.log(JSON.stringify({ ...result, asOf, feedCaptureSha256: journal.captures.at(-1).hash }, null, 2));
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    console.error("Southern post-drop shadow failed:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { implementationDigest };
