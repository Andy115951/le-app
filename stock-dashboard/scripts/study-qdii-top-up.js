const { readFileSync } = require("node:fs");
const { parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");
const { buildQdiiTopUpStudy } = require("../lib/qdii-top-up-study");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !navPath || extra.length) {
    throw new Error("Usage: npm run study:qdii-top-up -- <config.json> <market-closes.csv> <fund-nav.json>");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const market = parseQqqAdjustedCloseCsv(readFileSync(marketPath, "utf8"));
  const nav = JSON.parse(readFileSync(navPath, "utf8"));
  console.log(JSON.stringify(buildQdiiTopUpStudy({ ...config, market, nav }), null, 2));
} catch (error) {
  console.error("QDII top-up study failed:", error.message);
  process.exitCode = 1;
}
