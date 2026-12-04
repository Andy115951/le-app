const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpPortfolioRisk, buildTopUpSplitSweep } = require("../lib/top-up-portfolio-risk");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-portfolio-risk -- <local-config.json> <NASDAQ100.csv> [fund-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? json(navPath) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const { reserveSweep = false, ...config } = json(configPath);
  if (typeof reserveSweep !== "boolean") throw new Error("reserveSweep must be boolean");
  const run = reserveSweep ? buildTopUpSplitSweep : buildTopUpPortfolioRisk;
  console.log(JSON.stringify(run({ ...config, market, nav }), null, 2));
} catch (error) {
  console.error("Top-up portfolio risk failed:", error.message);
  process.exitCode = 1;
}
