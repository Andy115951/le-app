import { execFileSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkFiveDayCollection, previewFiveDaySourceFiles } from "../lib/top-up-five-day-collection.mjs";
import { captureCheckedFiveDayPair } from "../lib/top-up-five-day-checked-capture.mjs";
import { probeFiveDayFredPair } from "../lib/top-up-five-day-fred-pair.mjs";
import { assessFiveDayResearchRights } from "../lib/top-up-five-day-research-rights.mjs";
import { localEvidencePath, readPairedMarket } from "../lib/vxn-paired-market.mjs";
import availability from "../lib/qdii-prior-close.js";
import sources from "../lib/qdii-forward-sources.js";

const require = createRequire(import.meta.url);
const usage = "Use no arguments, --probe-fred, --source-readiness --vxn FILE --vix FILE, --check-rights FILE, or --vxn FILE --vix FILE --cutoff-local HH:MM [--record-pair --allow-local-retention --research-rights FILE]";

function readBounded(file, limit = 512 * 1024) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const { size } = stat;
    if (!stat.isFile() || size < 1 || size > limit) throw new Error("Use regular nonempty files within the input size limit");
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset);
      if (!n) break;
      offset += n;
    }
    if (offset !== size) throw new Error("An input changed size during preview");
    return bytes.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

const localDay = (now = Date.now()) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
const readRights = (file) => file ? JSON.parse(readBounded(file, 4096).toString("utf8")) : null;

async function main() {
  const { values } = parseArgs({ options: { vxn: { type: "string" }, vix: { type: "string" }, "cutoff-local": { type: "string" },
    "source-readiness": { type: "boolean" }, "record-pair": { type: "boolean" }, "allow-local-retention": { type: "boolean" },
    "probe-fred": { type: "boolean" }, "check-rights": { type: "string" }, "research-rights": { type: "string" } } });
  const { vxn, vix, "source-readiness": readiness, "cutoff-local": cutoff, "record-pair": record,
    "allow-local-retention": retain, "probe-fred": probe, "check-rights": checkRights, "research-rights": rightsFile } = values;
  const argCount = Object.keys(values).length;
  if ((probe || checkRights ? argCount !== 1 : argCount > 0 && (!vxn || !vix || (readiness ? cutoff || record || retain : !cutoff))) ||
      Boolean(record) !== Boolean(retain) || rightsFile && !record) throw new Error(usage);
  const rightsDay = localDay();
  const rights = (checkRights || record) ? assessFiveDayResearchRights(readRights(checkRights ?? rightsFile), rightsDay) : null;
  if (checkRights || (record && rights.status !== "research_rights_confirmed_by_operator")) {
    console.log(JSON.stringify(rights, null, 2));
    if (rights.status !== "research_rights_confirmed_by_operator") process.exitCode = 1;
    return;
  }
  const runtime = fileURLToPath(new URL("study-top-up-five-day-runtime.mjs", import.meta.url));
  const observation = JSON.parse(execFileSync(process.execPath, [runtime, "replay"], {
    encoding: "utf8", timeout: 30_000, maxBuffer: 512 * 1024, stdio: ["ignore", "pipe", "pipe"]
  }));
  const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
  const candidate = vxn ? { vxn: readBounded(vxn), vix: readBounded(vix), cutoffLocal: cutoff } : null;
  const calendar = availability.defaultPriorCloseCalendar;
  const pairDirectory = localEvidencePath("paired-volatility-cutoff-captures");
  const inspectAt = (asOf, inputs) => {
    if (record && localDay(Date.parse(asOf)) !== rightsDay) return { ...rights, asOf, status: "capture_day_changed" };
    return checkFiveDayCollection({ asOf, observation, protocol, candidate: inputs, calendar, pairDirectory,
      fundArchive: sources.readSourcePrefix({ directory: localEvidencePath(protocol.id), protocol, asOf }), market: readPairedMarket(asOf) });
  };
  const asOf = new Date().toISOString();
  const result = probe ? await probeFiveDayFredPair({
    window: inspectAt(asOf, null), readiness: { asOf, observation, protocol, calendar, market: readPairedMarket(asOf) }
  }) : readiness ? previewFiveDaySourceFiles({ asOf, observation, protocol, calendar, candidate, market: readPairedMarket(asOf) }) :
    record ? captureCheckedFiveDayPair({ directory: pairDirectory, candidate, protocol, calendar, inspectAt, allowLocalRetention: retain }) :
      inspectAt(asOf, candidate);
  console.log(JSON.stringify(result, null, 2));
  if (record && !result.pairArchived && result.status !== "eligible_pair_already_archived") process.exitCode = 1;
}

main().catch((error) => {
  console.error("Five-day collection check failed:",
    error.code?.startsWith("ERR_PARSE_ARGS") ? usage : error instanceof SyntaxError || error.syscall || "status" in error ?
      "Could not read bounded local evidence or verify the frozen runtime" : error.message);
  process.exitCode = 1;
});
