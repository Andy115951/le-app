const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { previewShallowFirstFills } = require("../lib/qdii-shallow-first-fill");
const { buildTopUpForward } = require("../lib/top-up-forward");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const rule = require("../research-protocols/qdii-southern-shallow-one-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const feed = require("../research-protocols/top-up-forward-v1.json");
const localDip = require("../research-protocols/top-up-local-forward-v2.json");

try {
  if (process.argv.length !== 2) throw new Error("This read-only preview accepts no arguments");
  const { asOf } = JSON.parse(execFileSync(process.execPath, [join(__dirname, "study-qdii-southern-shallow-one-forward.js")], {
    encoding: "utf8", timeout: 30_000, maxBuffer: 512 * 1024, stdio: ["ignore", "pipe", "pipe"]
  }));
  const local = join(__dirname, "..", ".local-research"), directory = join(local, "forward-evidence");
  const journal = JSON.parse(readFileSync(join(local, "top-up-forward-v1.journal.json"), "utf8"));
  const verified = readForwardArchive({ directory, journal, feed, localDip });
  const { market, calendarExtension } = verified;
  if (verified.status !== "verified_offline_replay" || !market) throw new Error("Use the verified local market archive");
  const { report } = buildTopUpForward({ protocol: feed, market, journal, capturedAt: asOf, calendarExtension });
  const archive = readSourcePrefix({ directory: join(local, southern.id), protocol: southern, asOf });
  const captures = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: verified })
    .filter(({ status }) => status === "verified_saved_inputs").map(({ captureSha256, ...row }) => ({ ...row, hash: captureSha256 }));
  const calendar = { calendarVerifiedThrough: report.calendarVerifiedThrough,
    closedDates: [...feed.calendar.closedDates, ...(calendarExtension?.closedDates ?? [])] };
  console.log(JSON.stringify(previewShallowFirstFills({ rule, southern, archive, market, calendar, captures, asOf,
    marketGaps: report.waitingForConfirmedCloses }), null, 2));
} catch (error) {
  console.error("Shallow first-fill preview failed:", error.message);
  process.exitCode = 1;
}
