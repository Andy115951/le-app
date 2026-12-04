const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildCapacityCollection } = require("../lib/qdii-southern-capacity-collection");
const { implementationDigest } = require("./study-qdii-southern-capacity-forward");
const { implementationDigest: parentImplementation } = require("./study-qdii-forward-shadow");

const root = join(__dirname, ".."), local = join(root, ".local-research");
const json = (...parts) => JSON.parse(readFileSync(join(root, ...parts), "utf8"));
const config = (name) => json("research-protocols", name + ".json");
const hash = (v) => digest(JSON.stringify(v));

try {
  if (process.argv.length !== 2) throw new Error("Use the verified local archive only; no arguments or writes");
  const protocol = config("qdii-southern-capacity-forward-v1");
  const southern = config("qdii-southern-i-forward-shadow-v1"), feed = config("top-up-forward-v1");
  const localDip = config("top-up-local-forward-v2");
  const parentSource = readFileSync(join(root, "lib", "qdii-southern-shadow.js"), "utf8").replace(/\r\n/g, "\n");
  if (protocol.parentProtocolSha256 !== hash(southern) || protocol.implementationSha256 !== implementationDigest() ||
      southern.implementationSha256 !== hash([parentImplementation(), digest(parentSource)]) || southern.feedProtocolSha256 !== hash(feed)) {
    throw new Error("A frozen trial or source dependency fails fingerprint verification");
  }
  const asOf = new Date().toISOString(), directory = join(local, "forward-evidence");
  const journal = json(".local-research", "top-up-forward-v1.journal.json");
  const verifiedArchive = readForwardArchive({ directory, journal, feed, localDip });
  const { market, calendarExtension } = verifiedArchive;
  if (!market || verifiedArchive.status !== "verified_offline_replay") throw new Error("Use the verified market archive");
  const captures = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive })
    .filter(({ status }) => status === "verified_saved_inputs");
  const marketStatus = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  const archive = readSourcePrefix({ directory: join(local, southern.id), protocol: southern, asOf });
  const calendar = { calendarVerifiedThrough: marketStatus.calendarVerifiedThrough,
    closedDates: [...feed.calendar.closedDates, ...(calendarExtension?.closedDates ?? [])] };
  console.log(JSON.stringify({ asOf, ...buildCapacityCollection({ protocol, southern, archive, market, captures, asOf,
    calendar, missingMarketCloses: marketStatus.waitingForConfirmedCloses }) }, null, 2));
} catch (error) {
  console.error("Capacity trial collection check failed:", error.message);
  process.exitCode = 1;
}
