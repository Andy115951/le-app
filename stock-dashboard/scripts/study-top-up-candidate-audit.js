const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { join } = require("node:path");
const { buildCandidateAudit } = require("../lib/top-up-candidate-audit");

function run(name, args) {
  const child = spawnSync(process.execPath, [join(__dirname, name + ".js"), ...args], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${name}: ${child.stderr.trim() || "study did not complete"}`);
  return JSON.parse(child.stdout);
}

try {
  const [ndx, xndx, cathay, southern, fx, vxn, ndxe, ...extra] = process.argv.slice(2);
  if (extra.length || [ndx, xndx, cathay, southern, fx, vxn, ndxe].some((x) => !x)) {
    throw new Error("Usage: study:top-up-candidate-audit -- <NASDAQ100.csv> <NASDAQXNDX.csv> <cathay-nav.json> <southern-i-nav.json> <DEXCHUS.csv> <VXNCLS.csv> <NASDAQNDXE.csv>");
  }
  const through = "2026-11-25";
  const prices = [through, ndx, cathay, southern];
  const report = buildCandidateAudit({
    paired: run("study-top-up-normalized-drop-basis", ["2015-01-01", "2025-01-02", ndx, xndx, cathay, "2019-04-19", "--vxn-five-day", vxn]),
    transfer: run("study-top-up-five-day-transfer", [...prices, fx, vxn, "--ndxe", ndxe, "--tracking", xndx, "--tracking-backcast"]),
    fomc: run("study-top-up-fomc", prices), nq: run("study-nq-southern-history-bound", [ndx, southern]),
    readiness: run("study-top-up-forward-readiness", [])
  });
  const inputs = { ndx, xndx, cathay, southern, fx, vxn, ndxe };
  report.inputDigests = Object.fromEntries(Object.entries(inputs).map(([key, file]) =>
    [key, createHash("sha256").update(readFileSync(file)).digest("hex")]));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Candidate audit failed:", error.message);
  process.exitCode = 1;
}
