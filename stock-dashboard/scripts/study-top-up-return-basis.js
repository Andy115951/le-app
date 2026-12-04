const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpReturnBasis, parseReturnBasisCsv } = require("../lib/top-up-return-basis");

try {
  const [configPath, pricePath, grossPath, netPath, ...extra] = process.argv.slice(2);
  if (!configPath || !pricePath || !grossPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-return-basis -- <config.json> <NASDAQ100.csv> <NASDAQXNDX.csv> [NASDAQXNDXNNR.csv]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(pricePath));
  const gross = parseReturnBasisCsv(read(grossPath), "gross");
  const notionalNet = netPath ? parseReturnBasisCsv(read(netPath), "notionalNet") : undefined;
  console.log(JSON.stringify(buildTopUpReturnBasis({ market, gross, notionalNet, config: JSON.parse(read(configPath)) }), null, 2));
} catch (error) {
  console.error("Top-up return-basis study failed:", error.message);
  process.exitCode = 1;
}
