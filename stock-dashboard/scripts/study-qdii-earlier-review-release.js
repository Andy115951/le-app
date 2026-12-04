const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { auditEarlierReviewRelease, THROUGH } = require("../lib/qdii-earlier-review-release");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [ndx, qdii, ...extra] = process.argv.slice(2);
  if (!ndx || !qdii || extra.length) throw new Error("Usage: study:qdii-earlier-review-release -- NASDAQ100.csv CATHAY_NAV_INPUT.json");
  const market = parseFredNdxCsv(readFileSync(ndx, "utf8")).filter(({ date }) => date <= THROUGH);
  const { series, audit } = prepareQdiiNavBasis(JSON.parse(readFileSync(qdii, "utf8")));
  const nav = series.filter(({ date }) => date <= THROUGH);
  const result = auditEarlierReviewRelease({ market, nav, protocol });
  console.log(JSON.stringify({ ...result, distributionAudit: audit,
    inputSha256: { market: digest(JSON.stringify(market)), nav: digest(JSON.stringify(nav)) } }, null, 2));
} catch (error) {
  console.error("Earlier fund review replay failed:", error.message);
  process.exitCode = 1;
}
