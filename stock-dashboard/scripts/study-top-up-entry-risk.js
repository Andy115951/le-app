const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpEntryRisk } = require("../lib/top-up-entry-risk");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: study:top-up-entry-risk -- <config.json> <NASDAQ100.csv> [fund-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? json(navPath) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  console.log(JSON.stringify(buildTopUpEntryRisk({ ...json(configPath), market, nav }), null, 2));
} catch (error) {
  console.error("Nasdaq entry-risk study failed:", error.message);
  process.exitCode = 1;
}
