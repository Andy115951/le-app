const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpEpisodeRobustness } = require("../lib/top-up-episode-robustness");

try {
  const [configPath, csvPath, ...extra] = process.argv.slice(2);
  if (!configPath || !csvPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-episode-robustness -- <local-config.json> <NASDAQ100.csv>");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const sessions = parseFredNdxCsv(readFileSync(csvPath, "utf8"));
  console.log(JSON.stringify(buildTopUpEpisodeRobustness({ ...config, sessions }), null, 2));
} catch (error) {
  console.error("Top-up episode robustness study failed:", error.message);
  process.exitCode = 1;
}
