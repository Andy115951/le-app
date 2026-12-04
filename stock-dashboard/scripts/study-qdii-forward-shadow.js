const { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { join } = require("node:path");
const { buildTopUpForward, parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { buildQdiiForwardShadow, makeReceipt } = require("../lib/qdii-forward-shadow");

const root = join(__dirname, "..");
const ledger = join(root, ".local-research", "qdii-forward-shadow-v1");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const files = ["lib/drawdown-vxn-study.js", "lib/extra-allocation-study.js", "lib/qdii-top-up-study.js",
  "lib/top-up-forward.js", "lib/top-up-trend-study.js", "lib/top-up-policy-study.js",
  "lib/qdii-forward-shadow.js", "scripts/study-qdii-forward-shadow.js"];
const implementationDigest = () => digest(JSON.stringify(files.map((file) =>
  [file, digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"))])));
const name = (i) => String(i + 1).padStart(8, "0") + ".json";

function readReceipts() {
  if (!existsSync(ledger)) return [];
  return readdirSync(ledger).filter((file) => /^\d{8}\.json$/.test(file)).sort().map((file, i) => {
    if (file !== name(i)) throw new Error("QDII receipt sequence has a gap");
    return json(join(ledger, file));
  });
}

function appendReceipt(receipt, ordinal) {
  mkdirSync(ledger, { recursive: true, mode: 0o700 });
  const temporary = join(ledger, `.pending-${randomUUID()}`);
  writeFileSync(temporary, JSON.stringify(receipt) + "\n", { mode: 0o600, flag: "wx" });
  try {
    // Publish the complete receipt without replacing another process's append.
    linkSync(temporary, join(ledger, name(ordinal)));
  } finally {
    unlinkSync(temporary);
  }
}

if (require.main === module) {
  try {
    const [action, path, calendarPath, ...rest] = process.argv.slice(2);
    if (!path || rest.length || !["record", "report"].includes(action) || (action === "record" && calendarPath)) {
      throw new Error("Usage: study:qdii-shadow -- record <entry.json> | report <NASDAQ100.csv> [calendar-extension.json]");
    }
    const protocol = json(join(root, "research-protocols", "qdii-forward-shadow-v1.json"));
    const feed = json(join(root, "research-protocols", "top-up-forward-v1.json"));
    if (protocol.implementationSha256 !== implementationDigest() || protocol.feedProtocolSha256 !== digest(JSON.stringify(feed))) {
      throw new Error("Implementation or market feed differs from the frozen QDII shadow protocol");
    }
    const receipts = readReceipts();
    const asOf = new Date().toISOString();
    if (action === "record") {
      let entry;
      try { entry = json(path); } catch { throw new Error("Could not read a valid JSON receipt input"); }
      const receipt = makeReceipt({ protocol, receipts, entry, recordedAt: asOf });
      appendReceipt(receipt, receipts.length);
      console.log(JSON.stringify({ recordedAt: receipt.recordedAt, date: entry.date, kind: entry.kind, sha256: receipt.hash }));
    } else {
      const extension = json(calendarPath ?? join(root, "research-protocols", "nasdaq-calendar-extension-2027.json"));
      const market = parseFredNdxCsv(readFileSync(path, "utf8"));
      const feedCheck = buildTopUpForward({ protocol: feed, market, capturedAt: asOf, calendarExtension: extension }).report;
      console.log(JSON.stringify(buildQdiiForwardShadow({ protocol, receipts, asOf, market,
        marketCalendarThrough: feedCheck.calendarVerifiedThrough, missingMarketCloses: feedCheck.waitingForConfirmedCloses }), null, 2));
    }
  } catch (error) {
    console.error("QDII forward shadow failed:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { implementationDigest };
