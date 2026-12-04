const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpPortfolioImpact } = require("../lib/top-up-portfolio-impact");

try {
  const [configFile, indexFile, navFile, ...extra] = process.argv.slice(2);
  if (!configFile || !indexFile || extra.length) {
    throw new Error("Usage: npm run study:top-up-portfolio-impact -- <local-config.json> <FRED-NASDAQ100.csv> [fund-nav.json]");
  }
  const json = (file) => JSON.parse(readFileSync(file, "utf8"));
  const market = parseFredNdxCsv(readFileSync(indexFile, "utf8"));
  const nav = navFile ? json(navFile) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  console.log(JSON.stringify(buildTopUpPortfolioImpact({ ...json(configFile), market, nav }), null, 2));
} catch (error) {
  console.error("Top-up portfolio impact study failed:", error.message);
  process.exitCode = 1;
}
