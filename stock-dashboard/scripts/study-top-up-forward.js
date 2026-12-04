const { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildTopUpForward, parseFredNdxCsv, digest } = require("../lib/top-up-forward");

const root = join(__dirname, "..");
const local = join(root, ".local-research");
const journalPath = join(local, "top-up-forward-v1.journal.json");
const lockPath = journalPath + ".lock";
const temporaryPath = journalPath + ".tmp";
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

function implementationDigest() {
  const files = ["lib/drawdown-vxn-study.js", "lib/extra-allocation-study.js", "lib/qdii-top-up-study.js",
    "lib/top-up-forward.js", "lib/top-up-trend-study.js", "scripts/study-top-up-forward.js"];
  return digest(JSON.stringify(files.map((file) => [file, digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"))])));
}

function run() {
  const [csvPath, extensionPath, ...extra] = process.argv.slice(2);
  if (!csvPath || extra.length) throw new Error("Usage: npm run study:top-up-forward -- <FRED-NASDAQ100.csv> [calendar-extension.json]");
  const protocol = json(join(root, "research-protocols", "top-up-forward-v1.json"));
  if (protocol.implementationSha256 !== implementationDigest()) throw new Error("Implementation differs from the frozen protocol");
  const market = parseFredNdxCsv(readFileSync(csvPath, "utf8"));
  const calendarExtension = extensionPath ? json(extensionPath) : undefined;
  mkdirSync(local, { recursive: true, mode: 0o700 });
  const lock = openSync(lockPath, "wx", 0o600);
  try {
    const previous = existsSync(journalPath) ? json(journalPath) : undefined;
    const { report, journal } = buildTopUpForward({ protocol, market, calendarExtension, journal: previous,
      capturedAt: new Date().toISOString() });
    const changed = journal.captures.length !== previous?.captures.length;
    if (changed) {
      writeFileSync(temporaryPath, JSON.stringify(journal, null, 2) + "\n", { mode: 0o600 });
      renameSync(temporaryPath, journalPath);
    }
    console.log(JSON.stringify({ ...report, appendedCapture: changed }, null, 2));
  } finally {
    closeSync(lock);
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    unlinkSync(lockPath);
  }
}

try { run(); }
catch (error) {
  console.error("Forward top-up check failed:", error.message);
  process.exitCode = 1;
}
