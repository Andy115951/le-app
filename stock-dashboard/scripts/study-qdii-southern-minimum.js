const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildSouthernMinimumStudy } = require("../lib/qdii-southern-minimum-study");

try {
  const [configPath, csvPath, navPath, ...rest] = process.argv.slice(2);
  if (!configPath || !csvPath || !navPath || rest.length) {
    throw new Error("Usage: study:qdii-southern-minimum -- <config.json> <NASDAQ100.csv> <fund-nav.json>");
  }
  const json = (p) => JSON.parse(readFileSync(p, "utf8"));
  const protocol = json(join(__dirname, "..", "research-protocols", "qdii-southern-i-forward-shadow-v1.json"));
  const market = parseFredNdxCsv(readFileSync(csvPath, "utf8"));
  console.log(JSON.stringify(buildSouthernMinimumStudy({ ...json(configPath), protocol, market, nav: json(navPath) }), null, 2));
} catch (error) {
  console.error("Southern I minimum sensitivity failed:", error.message);
  process.exitCode = 1;
}
