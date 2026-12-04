import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { executionManifest } from "../lib/top-up-five-day-execution-lock.mjs";
import { replayRuntime, snapshotRuntime } from "../lib/top-up-five-day-runtime-copy.mjs";

const require = createRequire(import.meta.url);
const project = fileURLToPath(new URL("../", import.meta.url)), evidenceDir = join(project, ".local-research");
const id = "qdii-southern-five-day-checkpoint-observer-v1";
const directory = join(evidenceDir, "five-day-runtime-copies"), copy = join(directory, id);

function reproduceManifest() {
  // Verify this independently reconstructed list against the pre-start registration before creating a copy.
  const roots = ["top-up-five-day-model-lock", "top-up-five-day-observe", "qdii-forward-sources", "qdii-prior-close",
    "top-up-relative-volatility", "qdii-southern-open-draft", "top-up-forward-archive", "top-up-capture-lineage-audit", "top-up-forward",
    "drawdown-vxn-study"].map((name) => {
    const path = require.resolve("../lib/" + name + ".js");
    require(path);
    return require.cache[path];
  });
  return executionManifest({ root: project, modules: roots,
    fixedFiles: ["scripts/study-top-up-five-day-observe.mjs", "scripts/study-top-up-five-day-lock.mjs", "scripts/capture-vxn-paired-evidence.mjs",
      "lib/top-up-five-day-execution-lock.mjs", "lib/vxn-paired-market.mjs", "lib/vxn-paired-evidence.mjs", "lib/vxn-local-evidence.mjs",
      "lib/vxn-local-rank.mjs", "lib/vxn-trend.mjs", ...[id, "qdii-southern-i-forward-shadow-v1",
        "top-up-forward-v1", "top-up-local-forward-v2", "nasdaq-calendar-extension-2027",
        ...[2024, 2025, 2026].map((year) => "southern-i-announced-terms-" + year)].map((name) => "research-protocols/" + name + ".json")] });
}

try {
  const [action, ...args] = process.argv.slice(2);
  if (!["snapshot", "replay"].includes(action) || args.length) throw new Error("Usage: study:top-up-five-day-runtime -- snapshot | replay");
  const opts = { project, copy, evidenceDir, id, asOf: new Date().toISOString() };
  let result;
  if (action === "snapshot") {
    mkdirSync(directory, { mode: 0o700, recursive: true });
    result = snapshotRuntime({ ...opts, entries: reproduceManifest() });
  } else result = replayRuntime(opts);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("Five-day runtime:", error.code === "EEXIST" ? "The source-only copy already exists and will not be overwritten" :
    error.syscall ? "Could not access the original local evidence or source-only copy" : error.message);
  process.exitCode = 1;
}
