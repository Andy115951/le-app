const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildFiveDayTransfer } = require("../lib/top-up-five-day-transfer");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const { parseNdxeCsv } = require("../lib/top-up-five-day-leadership");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

async function main() {
  const [through, marketPath, cathayPath, southernPath, ...extras] = process.argv.slice(2);
  const takePath = (flag) => {
    const index = extras.indexOf(flag);
    if (index < 0) return null;
    const [, path] = extras.splice(index, 2);
    if (!path || path.startsWith("--")) throw new Error(`Specify a local CSV after ${flag}`);
    return path;
  };
  const ndxePath = takePath("--ndxe");
  const grossPath = takePath("--tracking");
  const backcastIndex = extras.indexOf("--tracking-backcast");
  const backcastTracking = backcastIndex >= 0;
  if (backcastTracking) extras.splice(backcastIndex, 1);
  const [fxPath, vxnPath] = extras;
  if (!through || !marketPath || !cathayPath || !southernPath || extras.length > 2 || extras.some((s) => s.startsWith("--")) ||
      (grossPath && !fxPath) || (backcastTracking && !grossPath)) {
    throw new Error("Usage: study:top-up-five-day-transfer -- <through> <NASDAQ100.csv> <cathay-nav.json> <southern-i-nav.json> [DEXCHUS.csv [VXNCLS.csv]] [--ndxe NASDAQNDXE.csv] [--tracking NASDAQXNDX.csv [--tracking-backcast]]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const vxn = vxnPath ? { observations: (await import("../lib/vxn-trend.mjs")).parseVxnCsv(read(vxnPath)),
    nonSessionDates: ["2021-04-02", "2021-12-24"] } : null;
  console.log(JSON.stringify(buildFiveDayTransfer({ through, protocol, market: parseFredNdxCsv(read(marketPath)), vxn,
    cathay: JSON.parse(read(cathayPath)), southern: JSON.parse(read(southernPath)), rates: fxPath ? parseDexchusCsv(read(fxPath)) : null,
    ndxe: ndxePath ? parseNdxeCsv(read(ndxePath)) : null, gross: grossPath ? parseReturnBasisCsv(read(grossPath), "gross") : null,
    backcastTracking }), null, 2));
}

main().catch((error) => {
  console.error("Five-day fund transfer replay failed:", error.message);
  process.exitCode = 1;
});
