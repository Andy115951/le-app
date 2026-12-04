const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildSouthernQuotaBound } = require("../lib/qdii-southern-quota-bound");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !navPath || extra.length) {
    throw new Error("Usage: study:qdii-southern-quota-bound -- <config.json> <NASDAQ100.csv> <fund-nav.json>");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const protocol = json(join(__dirname, "..", "research-protocols", "qdii-southern-i-forward-shadow-v1.json"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  console.log(JSON.stringify(buildSouthernQuotaBound({ ...json(configPath), protocol, market, nav: json(navPath) }), null, 2));
} catch (error) {
  console.error("Southern I quota ceiling failed:", error.message);
  process.exitCode = 1;
}
