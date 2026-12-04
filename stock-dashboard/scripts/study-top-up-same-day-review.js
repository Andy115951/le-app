const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildSameDayReviewStudy } = require("../lib/top-up-same-day-review");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: study:top-up-same-day-review -- <config.json> <NASDAQ100.csv> [fund-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? json(navPath) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const result = buildSameDayReviewStudy({ ...json(configPath), market, nav });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("Nasdaq same-day review failed:", error.message);
  process.exitCode = 1;
}
