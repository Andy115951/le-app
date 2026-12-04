const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpCashCarry, parseDgs3moCsv } = require("../lib/top-up-cash-carry");

try {
  const args = process.argv.slice(2);
  const rateFlag = args.indexOf("--dgs3mo");
  const ratePath = rateFlag === -1 ? null : args.splice(rateFlag, 2)[1];
  const [configPath, marketPath, navPath, ...extra] = args;
  if (!configPath || !marketPath || extra.length || (rateFlag !== -1 && !ratePath)) {
    throw new Error("Usage: npm run study:top-up-cash-carry -- <local-config.json> <NASDAQ100.csv> [fund-nav.json] [--dgs3mo rates.csv]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const nav = navPath ? json(navPath) : market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const cashRates = ratePath ? parseDgs3moCsv(readFileSync(ratePath, "utf8")) : undefined;
  console.log(JSON.stringify(buildTopUpCashCarry({ ...json(configPath), market, nav, cashRates }), null, 2));
} catch (error) {
  console.error("Top-up cash carry failed:", error.message);
  process.exitCode = 1;
}
