const { readFileSync } = require("node:fs");
const { parseQqqAdjustedCloseCsv } = require("../lib/dca-drawdown-study");
const { buildTopUpPolicyStudy } = require("../lib/top-up-policy-study");

try {
  const [inputPath, csvPath, ...extra] = process.argv.slice(2);
  if (!inputPath || !csvPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-policy -- <local-config.json> <local-closes.csv>");
  }
  const config = JSON.parse(readFileSync(inputPath, "utf8"));
  const sessions = parseQqqAdjustedCloseCsv(readFileSync(csvPath, "utf8"));
  console.log(JSON.stringify(buildTopUpPolicyStudy({ ...config, sessions }), null, 2));
} catch (error) {
  console.error("Top-up policy study failed:", error.message);
  process.exitCode = 1;
}
