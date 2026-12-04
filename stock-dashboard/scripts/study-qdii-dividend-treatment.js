const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildQdiiDividendTreatment } = require("../lib/qdii-dividend-treatment");

try {
  const [configPath, marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !navPath || extra.length) {
    throw new Error("Usage: npm run study:qdii-dividends -- <config.json> <NASDAQ100.csv> <nav-input.json>");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath));
  const navBasis = JSON.parse(read(navPath));
  console.log(JSON.stringify(buildQdiiDividendTreatment({ ...JSON.parse(read(configPath)), market, navBasis }), null, 2));
} catch (error) {
  console.error("QDII dividend treatment study failed:", error.message);
  process.exitCode = 1;
}
