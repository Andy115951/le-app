const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildShortWaitReplication } = require("../lib/top-up-short-wait-replication");

function run(name, args) {
  const child = spawnSync(process.execPath, [join(__dirname, name + ".js"), ...args], {
    encoding: "utf8", maxBuffer: 8 * 1024 * 1024
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${name}: ${child.stderr.trim() || "study did not complete"}`);
  return JSON.parse(child.stdout);
}

try {
  const [through, ndx, gross, cathay, southern, ...extra] = process.argv.slice(2);
  if (!through || !ndx || !gross || !cathay || !southern || extra.length) {
    throw new Error("Usage: study:top-up-short-wait-replication -- <through> <NASDAQ100.csv> <NASDAQXNDX.csv> <cathay-nav.json> <southern-i-nav.json>");
  }
  const inputs = { ndx, gross, cathay, southern };
  const report = buildShortWaitReplication({
    vintage: run("study-top-up-sequential-vintages", [ndx, gross, cathay, "--depth-conditioning"]),
    recent: run("study-top-up-sequential-stop", [through, ndx, cathay, southern, "--depth-conditioning"])
  });
  report.inputDigests = Object.fromEntries(Object.entries(inputs).map(([key, file]) =>
    [key, createHash("sha256").update(readFileSync(file)).digest("hex")]));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Short-wait replication failed:", error.message);
  process.exitCode = 1;
}
