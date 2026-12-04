const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { buildSequentialVintages } = require("../lib/top-up-sequential-vintages");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [marketPath, grossPath, navPath, ...extra] = process.argv.slice(2);
  if (!marketPath || !grossPath || !navPath || extra.some((arg) => !["--cash-duration-control", "--depth-conditioning"].includes(arg)) ||
      new Set(extra).size !== extra.length) {
    throw new Error("Usage: study:top-up-sequential-vintages -- NASDAQ100.csv NASDAQXNDX.csv cathay-nav.json [--cash-duration-control] [--depth-conditioning]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const { series: cathay } = prepareQdiiNavBasis(JSON.parse(read(navPath)));
  console.log(JSON.stringify(buildSequentialVintages({ protocol, market: parseFredNdxCsv(read(marketPath)),
    gross: parseReturnBasisCsv(read(grossPath), "gross"), cathay, includeCashDurationControl: extra.includes("--cash-duration-control"),
    includeDepthConditioning: extra.includes("--depth-conditioning") }), null, 2));
} catch (error) {
  console.error("Early-vintage timing replay failed:", error.message);
  process.exitCode = 1;
}
