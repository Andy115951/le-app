const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { digest } = require("../lib/top-up-forward");
const { evidenceCohort } = require("../lib/top-up-forward-evidence-gate");

const root = join(__dirname, "..");
const defaultCalendar = join(root, "research-protocols", "nasdaq-calendar-extension-2027.json");

function execute(script, args, scriptsDir = __dirname) {
  try {
    const output = execFileSync(process.execPath, [join(scriptsDir, script), ...args],
      { encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(output);
  } catch (error) {
    throw new Error(`${script}: ${error.stderr?.trim() || error.message}`);
  }
}

function screenReport(key, report) {
  const gate = evidenceCohort(key, { protocolId: report.protocolId, report, sourceVerified: true });
  const primaryCandidates = new Map(gate.candidates.map((result) => [result.candidate, result]));
  return { ...report, horizons: report.horizons.map((row) => row.policies ? {
    ...row, policies: Object.fromEntries(Object.entries(row.policies).map(([name, score]) => {
      const candidate = row.months === gate.primaryMonths ? primaryCandidates.get(name) : null;
      return [name, {
        ...score,
        ...(candidate?.fixedControl && Number.isFinite(candidate.edgeVsFixedPercent)
          ? { endValueDeltaVsFixedPercent: candidate.edgeVsFixedPercent } : {}),
        review: candidate?.state === "candidate_for_independent_validation" ? candidate.state : "no_adoption"
      }];
    }))
  } : row) };
}

function buildForwardBundle(csvPath, calendarPath = defaultCalendar, run) {
  if (typeof run !== "function") throw new Error("The bundled collectors must run against a staged journal");
  const csv = readFileSync(csvPath);
  const calendar = readFileSync(calendarPath);
  const scratch = mkdtempSync(join(tmpdir(), "ndx-forward-"));
  try {
    const args = [join(scratch, "NASDAQ100.csv"), join(scratch, "calendar.json")];
    writeFileSync(args[0], csv, { mode: 0o600, flag: "wx" });
    writeFileSync(args[1], calendar, { mode: 0o600, flag: "wx" });
    const v1 = run("study-top-up-forward.js", args);
    const v2 = run("study-top-up-local-forward.js", args);
    if (!v1.protocolSha256 || !v2.feedCaptureSha256 || v1.protocolSha256 !== v2.feedProtocolSha256 ||
        v1.through !== v2.through || v1.start !== v2.start || v1.validationSessions !== v2.validationSessions ||
        v1.calendarVerifiedThrough !== v2.calendarVerifiedThrough) {
      throw new Error("Frozen study reports disagree on their shared evidence or calendar");
    }
    const status = v2.calendarNeedsExtension ? "calendar_extension_required" :
      v2.waitingForConfirmedCloses.length ? "waiting_for_official_closes" :
        v2.validationSessions ? "captured" : "awaiting_start";
    return { status, through: v2.through, validationSessions: v2.validationSessions,
      calendarVerifiedThrough: v2.calendarVerifiedThrough, waitingForConfirmedCloses: v2.waitingForConfirmedCloses,
      inputSha256: { csv: digest(csv), calendar: digest(calendar) },
      v1: screenReport("indexReview", v1), v2: screenReport("indexDip", v2) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

module.exports = { buildForwardBundle, defaultCalendar, execute };

if (require.main === module) {
  try {
    const [csv, calendar, ...extra] = process.argv.slice(2);
    if (!csv || extra.length) throw new Error("Usage: npm run study:top-up-forward-bundle -- <FRED-NASDAQ100.csv> [calendar-extension.json]");
    // The public bundle command must archive instead of running the inner journal writer directly.
    const { captureForwardArchive } = require("./study-top-up-forward-archive");
    console.log(JSON.stringify(captureForwardArchive({ csvPath: csv, calendarPath: calendar ?? defaultCalendar }), null, 2));
  } catch (error) {
    console.error("Forward study bundle failed:", error.message);
    process.exitCode = 1;
  }
}
