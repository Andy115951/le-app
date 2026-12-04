const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpFundingStudy } = require("../lib/top-up-funding-study");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-funding -- <local-config.json> <FRED-NASDAQ100.csv> [fund-nav.json]");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? JSON.parse(readFileSync(navPath, "utf8")) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  console.log(JSON.stringify(buildTopUpFundingStudy({ ...config, market, nav }), null, 2));
} catch (error) {
  console.error("Top-up funding study failed:", error.message);
  process.exitCode = 1;
}
