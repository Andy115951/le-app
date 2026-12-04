const { readFileSync } = require("node:fs");
const { parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");
const { buildExtraAllocationStudy } = require("../lib/extra-allocation-study");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: npm run study:extra-allocation -- <local-config.json> <market.csv> [fund-nav.json]");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const market = parseQqqAdjustedCloseCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? JSON.parse(readFileSync(navPath, "utf8")) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  console.log(JSON.stringify(buildExtraAllocationStudy({ ...config, market, nav }), null, 2));
} catch (error) {
  console.error("Extra allocation study failed:", error.message);
  process.exitCode = 1;
}
