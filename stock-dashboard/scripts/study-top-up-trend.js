const { readFileSync } = require("node:fs");
const { parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");
const { buildTopUpTrendStudy } = require("../lib/top-up-trend-study");

try {
  const [inputPath, csvPath, ...extra] = process.argv.slice(2);
  if (!inputPath || !csvPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-trend -- <local-config.json> <local-closes.csv>");
  }
  const config = JSON.parse(readFileSync(inputPath, "utf8"));
  const sessions = parseQqqAdjustedCloseCsv(readFileSync(csvPath, "utf8"));
  console.log(JSON.stringify(buildTopUpTrendStudy({ ...config, sessions }), null, 2));
} catch (error) {
  console.error("Top-up trend study failed:", error.message);
  process.exitCode = 1;
}
