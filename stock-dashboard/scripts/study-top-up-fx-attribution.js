const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { buildTopUpFxAttribution, parseDexchusCsv } = require("../lib/top-up-fx-attribution");

try {
  const [configPath, ndx, xndx, fx, nav, ...extra] = process.argv.slice(2);
  if (!nav || extra.length) {
    throw new Error("Usage: npm run study:top-up-fx-attribution -- <config.json> <NASDAQ100.csv> <NASDAQXNDX.csv> <DEXCHUS.csv> <fund-nav.json>");
  }
  const read = (path) => readFileSync(path, "utf8");
  const report = buildTopUpFxAttribution({ config: JSON.parse(read(configPath)), market: parseFredNdxCsv(read(ndx)),
    gross: parseReturnBasisCsv(read(xndx), "gross"), rates: parseDexchusCsv(read(fx)), fund: JSON.parse(read(nav)) });
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Top-up FX attribution failed:", error.message);
  process.exitCode = 1;
}
