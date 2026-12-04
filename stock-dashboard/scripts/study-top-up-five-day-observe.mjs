import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import locked from "../lib/top-up-five-day-model-lock.js";
import observation from "../lib/top-up-five-day-observe.js";
import sources from "../lib/qdii-forward-sources.js";
import availability from "../lib/qdii-prior-close.js";
import { summarizePairedVolatility } from "../lib/vxn-paired-evidence.mjs";
import { localEvidencePath, readPairedMarket } from "../lib/vxn-paired-market.mjs";
import { executionManifest, createExecutionLock, readExecutionLock } from "../lib/top-up-five-day-execution-lock.mjs";

const require = createRequire(import.meta.url);
try {
  const [flag, ...extra] = process.argv.slice(2);
  if ((flag && flag !== "--register") || extra.length) throw new Error("Use no arguments to observe, or --register once before the start");
  const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
  const spec = require("../research-protocols/qdii-southern-five-day-checkpoint-observer-v1.json");
  const asOf = new Date().toISOString();
  const implementationSha256 = locked.fingerprint((path) => readFileSync(new URL("../" + path, import.meta.url), "utf8"));
  const lock = locked.readLock(localEvidencePath(spec.id + ".model.json"), { spec, protocol, asOf, implementationSha256 });
  const roots = ["top-up-five-day-model-lock", "top-up-five-day-observe", "qdii-forward-sources", "qdii-prior-close",
    "top-up-relative-volatility", "qdii-southern-open-draft", "top-up-forward-archive", "top-up-capture-lineage-audit", "top-up-forward",
    "drawdown-vxn-study"].map((name) => require.cache[require.resolve("../lib/" + name + ".js")]);
  const manifest = executionManifest({ root: fileURLToPath(new URL("../", import.meta.url)), modules: roots,
    fixedFiles: ["scripts/study-top-up-five-day-observe.mjs", "scripts/study-top-up-five-day-lock.mjs", "scripts/capture-vxn-paired-evidence.mjs",
      "lib/top-up-five-day-execution-lock.mjs", "lib/vxn-paired-market.mjs", "lib/vxn-paired-evidence.mjs", "lib/vxn-local-evidence.mjs",
      "lib/vxn-local-rank.mjs", "lib/vxn-trend.mjs", ...["qdii-southern-five-day-checkpoint-observer-v1", "qdii-southern-i-forward-shadow-v1",
        "top-up-forward-v1", "top-up-local-forward-v2", "nasdaq-calendar-extension-2027",
        ...[2024, 2025, 2026].map((year) => "southern-i-announced-terms-" + year)].map((name) => "research-protocols/" + name + ".json")] });
  const runtimeMajor = Number(process.versions.node.split(".")[0]);
  const executionPath = localEvidencePath(spec.id + ".scoring.json");
  if (flag === "--register") locked.recordOnce(executionPath,
    createExecutionLock({ model: lock, manifest, recordedAt: new Date().toISOString(), runtimeMajor }));
  const execution = readExecutionLock(executionPath, { model: lock, manifest, asOf: new Date().toISOString(), runtimeMajor });
  const scoringRegistration = { status: "verified_pre_start_scoring", recordedAt: execution.recordedAt,
    scoringLockSha256: execution.sha256, files: execution.fileCount, runtimeMajor };
  if (flag) {
    console.log(JSON.stringify({ modelSha256: lock.sha256, scoringRegistration, authorizesChange: false }, null, 2));
  } else {
    const fundArchive = sources.readSourcePrefix({ directory: localEvidencePath(protocol.id), protocol, asOf });
    const { marketInput, captureHistory, checkedMarket, marketArchiveStatus, marketThrough } = readPairedMarket(asOf);
    const paired = summarizePairedVolatility({ directory: localEvidencePath("paired-volatility-cutoff-captures"), protocol,
      calendar: availability.defaultPriorCloseCalendar, asOf, fundArchive, marketInput, captureHistory, includeConservative: true });
    const report = observation.buildCheckpointObservation({ lock, protocol, asOf, fundArchive, market: marketInput?.market,
      checked: checkedMarket, captureHistory, conservativeDetails: paired.conservativeDetails });
    console.log(JSON.stringify({ ...report, scoringRegistration, marketArchiveStatus, marketThrough: marketThrough ?? null,
      pairedLocalCaptures: paired.localCaptures }, null, 2));
  }
} catch (error) {
  console.error("Five-day observation check failed:", error.code === "ENOENT" ? "A verified pre-start model and scoring lock are required"
    : error.code === "EEXIST" ? "The pre-start scoring lock cannot be overwritten"
    : error.syscall ? "Could not read bounded local evidence files" : error.message);
  process.exitCode = 1;
}
