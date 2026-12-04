const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildReviewEntryBasis } = require("../lib/top-up-review-basis");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [through, indexPath, totalPath, cathayPath, southernPath, ...extra] = process.argv.slice(2);
  if (!through || !indexPath || !totalPath || !cathayPath || !southernPath || extra.length) {
    throw new Error("Usage: study:top-up-review-basis -- <through> <NASDAQ100.csv> <NASDAQXNDX.csv> <cathay-nav.json> <southern-i-nav.json>");
  }
  const raw = Object.fromEntries(Object.entries({ ndx: indexPath, xndx: totalPath, cathay: cathayPath, southern: southernPath })
    .map(([key, path]) => [key, readFileSync(path)]));
  const southernRaw = extractSouthernNav(JSON.parse(raw.southern.toString("utf8")));
  if (southernRaw.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile Southern distributions before comparing NAV layers");
  }
  const report = buildReviewEntryBasis({ market: parseFredNdxCsv(raw.ndx.toString("utf8")),
    gross: parseReturnBasisCsv(raw.xndx.toString("utf8"), "gross"), cathay: prepareQdiiNavBasis(JSON.parse(raw.cathay.toString("utf8"))).series,
    southern: southernRaw.map(({ date, unitNav: nav }) => ({ date, nav })), through, protocol,
    periods: [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`)) });
  report.inputDigests = Object.fromEntries(Object.entries(raw).map(([key, data]) =>
    [key, createHash("sha256").update(data).digest("hex")]));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("First-review valuation replay failed:", error.message);
  process.exitCode = 1;
}
