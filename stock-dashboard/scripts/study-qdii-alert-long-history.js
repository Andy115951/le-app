const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { longAlertHistory } = require("../lib/qdii-alert-long-history");

try {
  const [marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!marketPath || !navPath || extra.length) {
    throw new Error("Usage: npm run study:qdii-alert-long-history -- <NASDAQ100.csv> <cathay-nav-input.json>");
  }
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const history = JSON.parse(readFileSync(navPath, "utf8"));
  if (history.through !== "2026-11-25") throw new Error("Use the fixed 2026-11-25 fund NAV endpoint for this comparison");
  const report = longAlertHistory({ market, history });
  const digest = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
  console.log(JSON.stringify({ ...report, sourceSha256: { nav: digest(history),
    market: digest(market.filter(({ date }) => date <= report.through)) } }, null, 2));
} catch (error) {
  console.error("Long-history fund alert replay failed:", error.message);
  process.exitCode = 1;
}
