const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildShortWaitStudy } = require("../lib/top-up-short-wait");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: study:top-up-short-wait -- <config.json> <NASDAQ100.csv> [southern-i-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  console.log(JSON.stringify(buildShortWaitStudy({ ...json(configPath), protocol, market, nav: navPath ? json(navPath) : null }), null, 2));
} catch (error) {
  console.error("Nasdaq short-wait study failed:", error.message);
  process.exitCode = 1;
}
