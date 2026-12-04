const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { studyAlertSplit, studyShallowAlerts } = require("../lib/top-up-alert-split");
const { studyReviewOpportunity } = require("../lib/top-up-review-opportunity");
const { buildNoticeBook } = require("../lib/qdii-remainder-carry");

try {
  const [through, path, ...extra] = process.argv.slice(2);
  if (!through || !path || extra.length > 1 || (extra.length && !["--shallow-alerts", "--review-opportunity"].includes(extra[0]))) {
    throw new Error("Usage: npm run study:top-up-alert-split -- <through> <NASDAQ100.csv> [--shallow-alerts|--review-opportunity]");
  }
  const csv = readFileSync(path, "utf8");
  const market = parseFredNdxCsv(csv).filter(({ date }) => date <= through);
  if (market.at(-1)?.date !== through) throw new Error("Use a known market closing date as the study endpoint");
  const inputSha256 = createHash("sha256").update(JSON.stringify(market)).digest("hex");
  if (extra[0] === "--review-opportunity") {
    const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
    const periods = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
    const fundDates = buildNoticeBook(periods, protocol).map(({ date }) => date);
    console.log(JSON.stringify({ ...studyReviewOpportunity({ market, fundDates }), inputSha256 }, null, 2));
    return;
  }
  const study = extra.length ? studyShallowAlerts : studyAlertSplit;
  console.log(JSON.stringify({ ...study({ market }), inputSha256 }, null, 2));
} catch (error) {
  console.error("Alert split replay failed:", error.message);
  process.exitCode = 1;
}
