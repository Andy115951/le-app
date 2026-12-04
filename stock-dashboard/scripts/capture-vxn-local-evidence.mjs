import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { captureLocalVxn, inspectLocalVxn, summarizeLocalVxn } from "../lib/vxn-local-evidence.mjs";
import sources from "../lib/qdii-forward-sources.js";
import availability from "../lib/qdii-prior-close.js";
import marketArchive from "../lib/top-up-forward-archive.js";
import forward from "../lib/top-up-forward.js";
import { buildVxnSouthernShadow } from "../lib/vxn-southern-shadow.mjs";
import { assertVxnMeasurement, vxnMeasurementHash } from "../lib/vxn-southern-measurement.mjs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const directory = fileURLToPath(new URL("../.local-research/vxn-cutoff-captures/", import.meta.url));
const fundDir = fileURLToPath(new URL("../.local-research/qdii-southern-i-forward-shadow-v1/", import.meta.url));
const usage = "Usage: vxn:local-evidence -- status | rank-status | shadow-status | inspect --id SHA256 | capture --file CSV --format fred|authorized --cutoff-local HH:MM --allow-local-retention";

function readRankInputs(asOf) {
  const feed = require("../research-protocols/top-up-forward-v1.json");
  const localDip = require("../research-protocols/top-up-local-forward-v2.json");
  const journalFile = new URL("../.local-research/top-up-forward-v1.journal.json", import.meta.url);
  let journal;
  try { journal = JSON.parse(readFileSync(journalFile, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const archive = marketArchive.readForwardArchive({ directory: fileURLToPath(new URL("../.local-research/forward-evidence/", import.meta.url)),
    journal, feed, localDip });
  if (archive.status !== "verified_offline_replay") return { archive };
  const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
  const checked = availability.priorCloseCalendar(archive.calendarExtension);
  const closedDates = [...new Set([...checked.closedDates, ...terms.flatMap((p) =>
    [...p.nasdaqCalendar.closedDates, ...(p.precedingClosures ?? []).map(({ date }) => date)])])];
  return { archive, input: { market: archive.market, calendar: { from: terms[0].from, through: checked.calendarVerifiedThrough, closedDates } },
    checkedMarket: forward.buildTopUpForward({ protocol: feed, market: archive.market, capturedAt: asOf, journal,
      calendarExtension: archive.calendarExtension }).report };
}

try {
  const [command, ...args] = process.argv.slice(2);
  const options = command === "capture" ? { file: { type: "string" }, format: { type: "string" },
    "cutoff-local": { type: "string" }, "allow-local-retention": { type: "boolean" } } :
    command === "inspect" ? { id: { type: "string" } } : {};
  const { values } = parseArgs({ args, options });
  const calendar = availability.defaultPriorCloseCalendar;
  const shared = { directory, protocol, calendar };
  const asOf = new Date().toISOString();
  let result;
  if (command === "capture" && values.file && values.format && values["cutoff-local"] && values["allow-local-retention"]) {
    result = captureLocalVxn({ ...shared, file: values.file, format: values.format, cutoffLocal: values["cutoff-local"] });
  } else if (command === "inspect" && values.id) {
    result = inspectLocalVxn({ ...shared, id: values.id, asOf });
  } else if (["status", "rank-status", "shadow-status"].includes(command)) {
    const archive = sources.readSourcePrefix({ directory: fundDir, protocol, asOf });
    const { receipts, firstUnarchived } = archive;
    const ranked = command !== "status" ? readRankInputs(asOf) : null;
    result = { ...summarizeLocalVxn({ ...shared, asOf, fundReceipts: receipts, rankInput: ranked?.input }),
      unverifiedFundReceipt: Boolean(firstUnarchived),
      ...(ranked ? { ndxArchiveStatus: ranked.archive.status, ndxArchiveThrough: ranked.archive.through ?? null } : {}) };
    if (command === "shadow-status") {
      const measurement = require("../research-protocols/qdii-southern-vxn-observation-v1.json");
      assertVxnMeasurement({ measurement, parent: protocol, asOf, implementationSha256: vxnMeasurementHash() });
      result.shadow = ranked?.input && !firstUnarchived ?
        { ...buildVxnSouthernShadow({ protocol, archive, market: ranked.input.market, rank: result.rank, checkedMarket: ranked.checkedMarket, asOf }),
          measurementId: measurement.id, measurementSha256: forward.digest(JSON.stringify(measurement)) } : null;
    }
  } else throw new Error(usage);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.code?.startsWith("ERR_PARSE_ARGS") ? usage : error.syscall ? "Could not read or write the bounded local evidence files" : error.message);
  process.exitCode = 1;
}
