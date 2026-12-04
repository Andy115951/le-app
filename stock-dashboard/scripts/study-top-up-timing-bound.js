const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpTimingBound } = require("../lib/top-up-timing-bound");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-timing-bound -- <local-config.json> <FRED-NASDAQ100.csv> [fund-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? json(navPath) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  console.log(JSON.stringify(buildTopUpTimingBound({ ...json(configPath), market, nav }), null, 2));
} catch (error) {
  console.error("Top-up timing bound failed:", error.message);
  process.exitCode = 1;
}
