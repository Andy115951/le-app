const { existsSync, readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, digest } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildSouthernOnshoreObserver } = require("../lib/qdii-southern-onshore-observer");
const { buildOnshoreCollection } = require("../lib/qdii-southern-onshore-collection");
const { implementationDigest } = require("./study-qdii-forward-shadow");

const root = join(__dirname, "..");
const json = (...path) => JSON.parse(readFileSync(join(root, ...path), "utf8"));
const configuration = (name) => json("research-protocols", name + ".json");

function readLocalOnshoreEvidence({ asOf = new Date().toISOString() } = {}) {
  const feed = configuration("top-up-forward-v1"), localDip = configuration("top-up-local-forward-v2");
  const southern = configuration("qdii-southern-i-forward-shadow-v1");
  const parentCode = readFileSync(join(root, "lib/qdii-southern-shadow.js"), "utf8").replace(/\r\n/g, "\n");
  if (southern.implementationSha256 !== digest(JSON.stringify([implementationDigest(), digest(parentCode)])) ||
      southern.feedProtocolSha256 !== digest(JSON.stringify(feed))) throw new Error("Southern parent does not match its frozen pins");
  const local = ".local-research";
  const journal = json(local, "top-up-forward-v1.journal.json");
  const { market, calendarExtension } = readForwardArchive({
    directory: join(root, local, "forward-evidence"), journal, feed, localDip
  });
  if (!market) throw new Error("Use the verified read-only market archive before comparing");
  const checkedMarket = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension }).report;
  const archive = readSourcePrefix({ directory: join(root, local, southern.id), protocol: southern, asOf });
  const quoteFolder = join(local, "szse-onshore-cutoff");
  const rawQuotes = ["within_research_window", "outside_research_window", "stale_or_future_quote", "no_recent_completed_trade_bar"]
    .flatMap((folder) => {
      const path = join(root, quoteFolder, folder);
      return existsSync(path) ? readdirSync(path).filter((name) => name.endsWith(".json")).map((name) => json(quoteFolder, folder, name)) : [];
    });
  const inputs = { southern, archive, market, checkedMarket, rawQuotes, asOf };
  const calendar = { calendarVerifiedThrough: checkedMarket.calendarVerifiedThrough,
    closedDates: [...feed.calendar.closedDates, ...(calendarExtension?.closedDates ?? [])] };
  return { ...inputs, calendar };
}

function main() {
  const args = process.argv.slice(2), collectionOnly = args.length === 1 && args[0] === "--collection";
  if (args.length && !collectionOnly) throw new Error("Usage: study-qdii-southern-onshore-observer.js [--collection]");
  const inputs = readLocalOnshoreEvidence();
  const report = collectionOnly ? buildOnshoreCollection(inputs) : buildSouthernOnshoreObserver(inputs);
  console.log(JSON.stringify(report, null, 2));
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    console.error("Southern ETF evidence report failed:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { readLocalOnshoreEvidence };
