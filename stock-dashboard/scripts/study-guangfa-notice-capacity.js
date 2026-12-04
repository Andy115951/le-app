const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { auditNoticeCapacity } = require("../lib/top-up-notice-capacity");
const terms = require("../research-protocols/guangfa-a-announced-terms-2026.json");

try {
  const [marketFile, navFile, ...extra] = process.argv.slice(2);
  if (!marketFile || !navFile || extra.length) {
    throw new Error("Usage: node scripts/study-guangfa-notice-capacity.js NASDAQ100.csv guangfa-nav-input.json");
  }
  const market = parseFredNdxCsv(readFileSync(marketFile, "utf8"));
  const rawNav = JSON.parse(readFileSync(navFile, "utf8"));
  if (rawNav.from !== "2012-08-15" || rawNav.through !== terms.through || rawNav.distributions?.length !== 2 ||
      rawNav.rows?.at(-1)?.unitNav !== 7.1053 || rawNav.rows?.at(-1)?.cumulativeNav !== 7.3753) {
    throw new Error("Need the reconciled Guangfa RMB A snapshot and distinct 2026-11-25 anchor");
  }
  const { audit, series } = prepareQdiiNavBasis(rawNav);
  const ndxDates = new Set(market.map(({ date }) => date));
  const report = auditNoticeCapacity({ rows: series.filter(({ date }) => ndxDates.has(date)), market, terms });
  console.log(JSON.stringify({ ...report, navAudit: audit, sourceSha256: {
    market: digest(JSON.stringify(market)), nav: digest(JSON.stringify(rawNav)), terms: digest(JSON.stringify(terms))
  } }, null, 2));
} catch (error) {
  console.error("Guangfa notice-capacity replay failed:", error.message);
  process.exitCode = 1;
}
