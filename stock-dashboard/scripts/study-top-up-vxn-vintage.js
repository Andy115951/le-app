const { readFileSync } = require("node:fs");
const { digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseAlfredVolatilityVintages, auditVxnVintages } = require("../lib/top-up-vxn-vintage");

try {
  const [marketPath, vintagePath, ...decisionDates] = process.argv.slice(2);
  if (!marketPath || !vintagePath || !decisionDates.length) {
    throw new Error("Usage: study:top-up-vxn-vintage -- <NASDAQ100.csv> <ALFRED.csv> <decision-date> [...]");
  }
  const marketBytes = readFileSync(marketPath), vintageBytes = readFileSync(vintagePath);
  const market = parseFredNdxCsv(marketBytes.toString("utf8"));
  const book = parseAlfredVolatilityVintages(vintageBytes.toString("utf8"));
  console.log(JSON.stringify({ ...auditVxnVintages(market, book, decisionDates),
    inputSha256: { market: digest(marketBytes), vintage: digest(vintageBytes) } }, null, 2));
} catch (error) {
  console.error("VXN vintage audit failed:", error.message);
  process.exitCode = 1;
}
