const { readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");
const { buildArchiveJointCeiling } = require("../lib/nq-archive-joint-ceiling");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { readSzseOpeningBars } = require("../lib/nq-onshore-opening-control");
const { readNikkeiDailyCsv } = require("../lib/nq-nikkei-morning-control");
const { parseSafeParityCsv } = require("../lib/nq-cfets-parity-control");
const { readNasdaqMarketBreadth } = require("../lib/nq-market-breadth-control");
const { parseJpxMorningReport } = require("../lib/nq-jpx-morning-fund-control");

const periods = [require("../research-protocols/southern-i-announced-terms-2024.json"),
  require("../research-protocols/southern-i-announced-terms-2025.json"), require("../research-protocols/southern-i-announced-terms-2026.json")];
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const read = (file) => readFileSync(file, "utf8");

try {
  const [marketFile, navFile, onshoreFile, nikkeiFile, parityFile, breadthFile, jpxDir, ...extra] = process.argv.slice(2);
  if (!breadthFile || extra.length) {
    throw new Error("Usage: node scripts/study-nq-archive-joint-ceiling.js NDX.csv SOUTHERN.json SZSE.json NIKKEI.csv SAFE.csv NASDAQ_DAILY.txt [JPX_TEXT_DIR]");
  }
  if (jpxDir && !statSync(jpxDir).isDirectory()) throw new Error("JPX text input must be a directory");
  const quoteJpxAt = jpxDir ? (date) => {
    let text;
    try {
      text = read(join(jpxDir, `stq_${date.replaceAll("-", "")}.txt`));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    return parseJpxMorningReport(text, date);
  } : null;
  const raw = extractSouthernNav(JSON.parse(read(navFile)));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= periods.at(-1).through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile distributions before comparing delayed purchases");
  }
  const report = buildArchiveJointCeiling({ periods, protocol, market: parseFredNdxCsv(read(marketFile)),
    nav: raw.map(({ date, unitNav: nav }) => ({ date, nav })), onshore: readSzseOpeningBars(JSON.parse(read(onshoreFile))),
    nikkei: readNikkeiDailyCsv(read(nikkeiFile)), parity: parseSafeParityCsv(read(parityFile)), breadth: readNasdaqMarketBreadth(read(breadthFile)),
    quoteJpxAt });
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Joint archive study failed:", error.message);
  process.exitCode = 1;
}
