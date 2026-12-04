const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildDualBarrierStudy } = require("../lib/top-up-dual-barrier");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || extra.length) {
    throw new Error("Usage: study:top-up-dual-barrier -- <config.json> <NASDAQ100.csv> [southern-i-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const protocol = json(join(__dirname, "..", "research-protocols", "qdii-southern-i-forward-shadow-v1.json"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  console.log(JSON.stringify(buildDualBarrierStudy({ ...json(configPath), protocol, market, nav: navPath ? json(navPath) : null }), null, 2));
} catch (error) {
  console.error("Nasdaq dual-barrier study failed:", error.message);
  process.exitCode = 1;
}
