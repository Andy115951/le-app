const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildQdiiEntryFrictionStudy } = require("../lib/qdii-entry-friction-study");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !navPath || extra.length) {
    throw new Error("Usage: npm run study:qdii-entry-friction -- <local-config.json> <NASDAQ100.csv> <fund-nav.json>");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  console.log(JSON.stringify(buildQdiiEntryFrictionStudy({ ...json(configPath), market, nav: json(navPath) }), null, 2));
} catch (error) {
  console.error("QDII entry friction study failed:", error.message);
  process.exitCode = 1;
}
