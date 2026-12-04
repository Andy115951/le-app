const { readFileSync } = require("node:fs");
const { buildDcaDrawdownStudy, parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");

try {
  const [configPath, csvPath, diversifierPath, ...extra] = process.argv.slice(2);
  if (!configPath || !csvPath || extra.length) {
    throw new Error("Usage: npm run study:dca-drawdown -- <config.json> <qqq-adjusted.csv> [<diversifier-adjusted.csv>]");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const sessions = parseQqqAdjustedCloseCsv(readFileSync(csvPath, "utf8"));
  if (diversifierPath) {
    if (!config.portfolio || typeof config.portfolio !== "object") throw new Error("Provide portfolio settings to include a diversifier");
    config.portfolio.otherSessions = parseQqqAdjustedCloseCsv(readFileSync(diversifierPath, "utf8"));
  }
  console.log(JSON.stringify(buildDcaDrawdownStudy({ ...config, sessions }), null, 2));
} catch (error) {
  console.error("DCA/drawdown study failed:", error.message);
  process.exitCode = 1;
}
