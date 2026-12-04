const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { buildQdiiPostDropOlderPeriod } = require("../lib/qdii-post-drop-older-period");

try {
  const [market, gross, raw, from, through, ...excludedSessionDates] = process.argv.slice(2);
  if (!through || excludedSessionDates.some((date) => !/^\d{4}-\d\d-\d\d$/.test(date))) {
    throw new Error("Usage: study:qdii-post-drop-older-period -- <NASDAQ100.csv> <NASDAQXNDX.csv> <raw-nav-input.json> <from> <through> [reviewed-excluded-date ...]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const results = buildQdiiPostDropOlderPeriod({ market: parseFredNdxCsv(read(market)),
    gross: parseReturnBasisCsv(read(gross), "gross"), rawNav: JSON.parse(read(raw)), from, through, excludedSessionDates });
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  console.error("Older-period post-drop replay failed:", error.message);
  process.exitCode = 1;
}
