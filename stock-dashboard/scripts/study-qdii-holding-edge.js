const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildQdiiHoldingEdge } = require("../lib/qdii-holding-edge");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !navPath || extra.length) {
    throw new Error("Usage: npm run study:qdii-holding-edge -- <config.json> <NASDAQ100.csv> <fund-nav.json>");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath));
  const nav = JSON.parse(read(navPath));
  console.log(JSON.stringify(buildQdiiHoldingEdge({ ...JSON.parse(read(configPath)), market, nav }), null, 2));
} catch (error) {
  console.error("QDII holding-edge study failed:", error.message);
  process.exitCode = 1;
}
