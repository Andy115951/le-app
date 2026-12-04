const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, parseFredNdxCsv } = require("../lib/top-up-forward");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { buildSouthernPreflight } = require("../lib/qdii-southern-preflight");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { downloadPublicStatus } = require("../lib/qdii-southern-status-probe");
const { buildSouthernMonthCoverage } = require("../lib/qdii-southern-month-coverage");
const { defaultPriorCloseCalendar } = require("../lib/qdii-prior-close");

const root = join(__dirname, "..");
const read = (path) => readFileSync(path, "utf8");
const json = (path) => JSON.parse(read(path));

async function main() {
  const args = process.argv.slice(2);
  const probe = args.length === 1 && args[0] === "--probe-public-status";
  const month = args.length === 2 && args[0] === "--month" ? args[1] : null;
  const [snapshotPath, csvPath, reviewPath, calendarPath, ...extra] = args;
  if (!probe && !month && (!snapshotPath || !csvPath || extra.length || args.some((arg) => arg.startsWith("--")))) {
    throw new Error("Usage: npm run study:qdii-southern-preflight -- --month YYYY-MM, --probe-public-status, or <public-status.json> <NASDAQ100.csv> [review.json] [calendar-extension.json]");
  }
  const protocol = json(join(root, "research-protocols", "qdii-southern-i-forward-shadow-v1.json"));
  const feed = json(join(root, "research-protocols", "top-up-forward-v1.json"));
  const local = join(root, ".local-research");
  if (month) {
    const asOf = new Date().toISOString();
    const archive = readSourcePrefix({ directory: join(local, protocol.id), protocol, asOf });
    console.log(JSON.stringify(buildSouthernMonthCoverage({ month, asOf, protocol, calendar: defaultPriorCloseCalendar, archive }), null, 2));
    return;
  }
  let market, calendar, journal;
  if (probe) {
    const localDip = json(join(root, "research-protocols", "top-up-local-forward-v2.json"));
    journal = json(join(local, "top-up-forward-v1.journal.json"));
    const archive = readForwardArchive({ directory: join(local, "forward-evidence"), journal, feed, localDip });
    if (archive.status !== "verified_offline_replay" || !archive.market) throw new Error("Use the verified local Nasdaq archive");
    market = archive.market;
    calendar = archive.calendarExtension;
  } else {
    market = parseFredNdxCsv(read(csvPath));
    calendar = json(calendarPath ?? join(root, "research-protocols", "nasdaq-calendar-extension-2027.json"));
  }
  const snapshot = probe ? await downloadPublicStatus() : json(snapshotPath);
  const asOf = new Date().toISOString();
  const checked = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension: calendar }).report;
  const { receipts } = readSourcePrefix({ directory: join(local, protocol.id), protocol, asOf });
  const confirmedClosures = receipts.filter(({ entry }) => entry.kind === "closed").map(({ entry }) => entry.date);
  const result = buildSouthernPreflight({ protocol, asOf, snapshot, market,
    checkedMarket: { ...checked, closedDates: [...feed.calendar.closedDates, ...(calendar?.closedDates ?? [])] },
    review: reviewPath ? json(reviewPath) : null, confirmedClosures });
  console.log(JSON.stringify(probe ? { ...result, scope: "public_status_probe_no_review_no_persistent_snapshot", asOf } : result, null, 2));
}

main().catch((error) => {
  console.error("Southern QDII preflight failed:", error.message);
  process.exitCode = 1;
});
