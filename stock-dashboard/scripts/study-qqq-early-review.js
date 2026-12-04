const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { adjustedQqqChart, reconcileEarlyNdx, auditEarlyQqqReviews, THROUGH } = require("../lib/qqq-early-review-replay");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const files = process.argv.slice(2);
  if (files.length !== 5) {
    throw new Error("Usage: study:qqq-early-review -- NASDAQ100.csv NASDAQXNDX.csv QQQ_CHART.json NDX_2001_01_01.json NDX_2002_01_29.json");
  }
  const bytes = files.map((path) => readFileSync(path, "utf8"));
  const [ndx, xndx, chart, emptyHoliday, missingClose] = bytes;
  const market = reconcileEarlyNdx(parseFredNdxCsv(ndx).filter(({ date }) => date <= THROUGH), JSON.parse(emptyHoliday), JSON.parse(missingClose));
  const totalReturn = parseReturnBasisCsv(xndx, "gross");
  const qqq = adjustedQqqChart(JSON.parse(chart));
  console.log(JSON.stringify({ ...auditEarlyQqqReviews({ market, qqq, totalReturn, protocol }), inputSha256: bytes.map(digest) }, null, 2));
} catch (error) {
  console.error("Early QQQ review failed:", error.message);
  process.exitCode = 1;
}
