const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseCurveCsv, buildYieldCurveStudy } = require("../lib/top-up-yield-curve");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [configPath, marketPath, curvePath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !curvePath || extra.length) {
    throw new Error("Usage: study:top-up-yield-curve -- <config.json> <NASDAQ100.csv> <T10Y3M.csv> [southern-i-nav.json]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const curve = parseCurveCsv(readFileSync(curvePath, "utf8"));
  const { from, through, closedDates } = json(configPath);
  const result = buildYieldCurveStudy({ from, through, closedDates, protocol, market, curve, nav: navPath ? json(navPath) : null });
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("Nasdaq yield-curve study failed:", error.message);
  process.exitCode = 1;
}
