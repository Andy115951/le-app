const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows } = require("../lib/qdii-southern-terms-replay");
const { parseJpxMorningReport, jpxFundingDates, replayJpxMorningFundControl } = require("../lib/nq-jpx-morning-fund-control");

const periods = [2024, 2025, 2026].map((y) => require(`../research-protocols/southern-i-announced-terms-${y}.json`));
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const read = (file) => readFileSync(file, "utf8");

try {
  const [marketFile, navFile, directory, ...extra] = process.argv.slice(2);
  if (!directory || extra.length) throw new Error("Usage: study-nq-jpx-morning-fund.js NDX.csv SOUTHERN.json <text-directory|--plan>");
  const raw = extractSouthernNav(JSON.parse(read(navFile)));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= periods.at(-1).through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile fund distributions before comparing delayed purchases");
  }
  const { rows } = continuousReplayRows(periods, protocol, parseFredNdxCsv(read(marketFile)), raw.map(({ date, unitNav: nav }) => ({ date, nav })));
  const dates = new Set(Object.values(jpxFundingDates(rows, protocol)).flat().map(({ date }) => date));
  const reports = directory === "--plan" ? [] : readdirSync(directory).sort().flatMap((file) => {
    const m = /^stq_(\d{4})(\d{2})(\d{2})\.txt$/.exec(file);
    const date = m && `${m[1]}-${m[2]}-${m[3]}`;
    return dates.has(date) ? [parseJpxMorningReport(read(join(directory, file)), date)] : [];
  });
  const report = directory === "--plan" ? { fundingDates: [...dates].sort(), scope: "no_download_archive_dates_only" } :
    replayJpxMorningFundControl({ rows, protocol, reports });
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Tokyo morning Nasdaq fund check failed:", error.message);
  process.exitCode = 1;
}
