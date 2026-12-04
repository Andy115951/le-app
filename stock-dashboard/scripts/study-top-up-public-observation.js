const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { auditPublicObservations, auditPublicObservationRange } = require("../lib/top-up-public-observation");
const { capturePublicObservation } = require("../lib/top-up-public-observation-capture");
const feed = require("../research-protocols/top-up-forward-v1.json");
const localDip = require("../research-protocols/top-up-local-forward-v2.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

async function main() {
  const args = process.argv.slice(2), [date, from, through] = args, asOf = new Date().toISOString();
  const range = date === "--range";
  if (args.length !== (range ? 3 : 1) || (!range && date.startsWith("--") && date !== "--capture")) {
    throw new Error("Usage: npm run study:top-up-public-observation -- YYYY-MM-DD | --capture | --range FROM THROUGH");
  }
  const local = join(__dirname, "..", ".local-research");
  const directory = join(local, "forward-evidence");
  const journal = JSON.parse(readFileSync(join(local, "top-up-forward-v1.journal.json"), "utf8"));
  const verifiedArchive = readForwardArchive({ directory, journal, feed, localDip });
  const extension = verifiedArchive.calendarExtension;
  if (verifiedArchive.status !== "verified_offline_replay" || !extension) throw new Error("Use the verified market archive and calendar");
  const calendar = { calendarVerifiedThrough: extension.verifiedThrough, closedDates: [...feed.calendar.closedDates, ...extension.closedDates] };
  const observations = join(local, "forward-source-observations");
  if (date === "--capture") {
    const report = await capturePublicObservation({ directory: observations, calendar, from: southern.start });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const captures = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive });
  const { receipts } = readSourcePrefix({ directory: join(local, southern.id), protocol: southern, asOf });
  const inputs = { directory: observations, asOf, calendar, market: verifiedArchive.market, captures, receipts };
  const report = range ? auditPublicObservationRange({ ...inputs, from, through }) : auditPublicObservations({ ...inputs, date });
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error("Public forward observation check failed:", error.message);
  process.exitCode = 1;
});
