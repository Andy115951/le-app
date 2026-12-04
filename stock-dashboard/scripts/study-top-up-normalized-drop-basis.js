const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { compareNormalizedDropBases } = require("../lib/top-up-normalized-drop-basis");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

async function main() {
  const [from, through, csv, total, raw, ...exclude] = process.argv.slice(2);
  const flags = new Set();
  const vxnIndex = exclude.indexOf("--vxn-five-day");
  const vxnPath = vxnIndex === -1 ? null : exclude.splice(vxnIndex, 2)[1];
  const switches = ["--quarter-controls", "--whole-portfolio", "--funding-offsets", "--one-day-ceiling", "--short-span-ceiling", "--five-day-regime"];
  while (switches.includes(exclude.at(-1)) && !flags.has(exclude.at(-1))) {
    flags.add(exclude.pop());
  }
  if (!from || !through || !csv || !total || !raw || (vxnIndex !== -1 && (!vxnPath || vxnPath.startsWith("--"))) ||
      exclude.some((date) => !/^\d{4}-\d\d-\d\d$/.test(date))) {
    throw new Error("Usage: study:top-up-normalized-drop-basis -- <from> <through> <NASDAQ100.csv> <NASDAQXNDX.csv> <raw-nav-input.json> [reviewed-excluded-date ...] " +
      switches.map((flag) => `[${flag}]`).join(" ") + " [--vxn-five-day <VXNCLS.csv>]");
  }
  const read = (file) => readFileSync(file, "utf8");
  const vxn = vxnPath ? { observations: (await import("../lib/vxn-trend.mjs")).parseVxnCsv(read(vxnPath)),
    nonSessionDates: ["2021-04-02", "2021-12-24"] } : null;
  console.log(JSON.stringify(compareNormalizedDropBases({ from, through, protocol, market: parseFredNdxCsv(read(csv)),
    gross: parseReturnBasisCsv(read(total), "gross"), rawNav: JSON.parse(read(raw)), exclude, vxn,
    auditQuarterControls: flags.has("--quarter-controls"), auditWholePortfolio: flags.has("--whole-portfolio"),
    auditFundingOffsets: flags.has("--funding-offsets"), auditOneDayCeiling: flags.has("--one-day-ceiling"),
    auditShortSpanCeiling: flags.has("--short-span-ceiling"), auditFiveDayRegime: flags.has("--five-day-regime") }), null, 2));
}

main().catch((error) => {
  console.error("Paired valuation for normalized drop failed:", error.message);
  process.exitCode = 1;
});
