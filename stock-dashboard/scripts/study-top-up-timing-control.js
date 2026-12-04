const { readFileSync } = require("node:fs");
const { parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");
const { buildTopUpTimingControl } = require("../lib/top-up-timing-control");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-timing-control -- <local-config.json> <market.csv> [fund-nav.json]");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const market = parseQqqAdjustedCloseCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? JSON.parse(readFileSync(navPath, "utf8")) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  console.log(JSON.stringify(buildTopUpTimingControl({ ...config, market, nav }), null, 2));
} catch (error) {
  console.error("Top-up timing control failed:", error.message);
  process.exitCode = 1;
}
