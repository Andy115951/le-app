const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { buildTopUpAnnualAudit } = require("../lib/top-up-annual-audit");

try {
  const [configPath, marketPath, totalPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !totalPath || extra.length) {
    throw new Error("Usage: study:top-up-annual-audit -- <config.json> <NASDAQ100.csv> <NASDAQXNDX.csv>");
  }
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const gross = parseReturnBasisCsv(readFileSync(totalPath, "utf8"), "gross");
  console.log(JSON.stringify(buildTopUpAnnualAudit({ config, market, gross }), null, 2));
} catch (error) {
  console.error("Nasdaq annual timing audit failed:", error.message);
  process.exitCode = 1;
}
