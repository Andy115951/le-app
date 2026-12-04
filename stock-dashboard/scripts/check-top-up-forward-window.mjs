import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { summarizeForwardWindow } from "../lib/top-up-forward-window.mjs";
import { bindCandidateNdxProbe, probeCandidateNdx } from "../lib/top-up-ndx-window-probe.mjs";
import nasdaq from "../lib/nasdaq-ndx-eod.js";

const collection = "check-top-up-five-day-collection.mjs";
const usage = "Use no arguments, [--vxn FILE --vix FILE | --probe-fred], [--probe-ndx [--probe-ndx-eod]], and/or [--rights FILE]. Only the probe flags use the network; nothing is archived.";

function verify(script, args = [], rightsCheck = false) {
  const url = new URL(script, import.meta.url);
  const child = spawnSync(process.execPath, [fileURLToPath(url), ...args], {
    encoding: "utf8", timeout: 40_000, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"]
  });
  if (child.error || child.status !== 0 && !(rightsCheck && child.status === 1)) return null;
  try { return JSON.parse(child.stdout); } catch { return null; }
}

try {
  const { values } = parseArgs({ options: { vxn: { type: "string" }, vix: { type: "string" },
    "probe-fred": { type: "boolean" }, "probe-ndx": { type: "boolean" }, "probe-ndx-eod": { type: "boolean" },
    rights: { type: "string" } } });
  const { vxn, vix, rights, "probe-fred": probe, "probe-ndx": probeNdx, "probe-ndx-eod": probeEod } = values;
  if (Boolean(vxn) !== Boolean(vix) || probe && (vxn || vix) || probeEod && !probeNdx ||
      [vxn, vix, rights].some((value) => value !== undefined && (!value || value.startsWith("-")))) throw new Error(usage);
  const reports = {
    fund: verify("check-qdii-forward-collection.js"),
    shallow: verify("study-qdii-southern-shallow-one-forward.js"),
    five: verify(collection),
    primary: verify("study-top-up-forward-readiness.js"),
    ...(vxn ? { source: verify(collection, ["--source-readiness", "--vxn", vxn, "--vix", vix]) } : {}),
    ...(probe ? { fred: verify(collection, ["--probe-fred"]) } : {}),
    ...(rights ? { rights: verify(collection, ["--check-rights", rights], true) } : {}),
    shallowAlert: verify("study-qdii-southern-shallow-alert-forward.js")
  };
  const initial = summarizeForwardWindow(reports);
  const ndxProbe = probeNdx ? await probeCandidateNdx(initial, probeEod ? { fetchEod: nasdaq.fetchNasdaqNdxEod } : {}) : null;
  const result = ndxProbe ? bindCandidateNdxProbe(summarizeForwardWindow(reports), ndxProbe) : initial;
  console.log(JSON.stringify(result, null, 2));
  if (result.unavailableChecks.length || result.alignment !== "reports_current") process.exitCode = 1;
} catch {
  console.error(usage);
  process.exitCode = 1;
}
