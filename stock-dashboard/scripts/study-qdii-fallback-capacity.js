const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { makeAnnouncedSessions } = require("../lib/qdii-southern-terms-replay");
const { noticeDays } = require("../lib/top-up-notice-capacity");
const { auditFallbackCapacity } = require("../lib/top-up-fallback-capacity");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const southernTerms = require("../research-protocols/southern-i-announced-terms-2026.json");
const guangfaTerms = require("../research-protocols/guangfa-a-announced-terms-2026.json");

try {
  const [marketFile, southernFile, guangfaFile, ...extra] = process.argv.slice(2);
  const includeBasis = extra.length === 3 && extra[0] === "--valuation-attribution";
  if (!marketFile || !southernFile || !guangfaFile || (extra.length && !includeBasis)) {
    throw new Error("Usage: node scripts/study-qdii-fallback-capacity.js NASDAQ100.csv southern-i-raw-nav.json guangfa-nav-input.json [--valuation-attribution XNDX.csv DEXCHUS.csv]");
  }
  const { from, through } = guangfaTerms;
  const market = parseFredNdxCsv(readFileSync(marketFile, "utf8")).filter(({ date }) => date <= through);
  const read = (file) => JSON.parse(readFileSync(file, "utf8"));
  const southernRaw = extractSouthernNav(read(southernFile)).filter(({ date }) => date <= through);
  const anchor = southernRaw.find(({ date }) => date === ANCHOR.date);
  const guangfaRaw = read(guangfaFile);
  if (southernTerms.through !== through || southernTerms.shareCode !== southern.shareCode || guangfaTerms.shareCode !== "270042" ||
      market.at(-1)?.date !== through || anchor?.unitNav !== ANCHOR.unitNav || anchor?.cumulativeNav !== ANCHOR.cumulativeNav ||
      southernRaw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 1e-5) ||
      guangfaRaw.through !== through || guangfaRaw.rows?.at(-1)?.unitNav !== 7.1053 || guangfaRaw.rows?.at(-1)?.cumulativeNav !== 7.3753) {
    throw new Error("Require both verified NAV anchors and the matching historical notice endpoint");
  }
  const primaryNav = southernRaw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const primaryDays = makeAnnouncedSessions({ terms: southernTerms, market, nav: primaryNav });
  const { series: fallbackNav } = prepareQdiiNavBasis(guangfaRaw);
  const closes = new Set(market.map(({ date }) => date));
  const fallbackDays = noticeDays(fallbackNav.filter(({ date }) => closes.has(date)), guangfaTerms);
  const basis = includeBasis ? {
    totalReturn: new Map(parseReturnBasisCsv(readFileSync(extra[1], "utf8"), "gross").map(({ date, adjustedClose }) => [date, adjustedClose])),
    rates: parseDexchusCsv(readFileSync(extra[2], "utf8"))
  } : null;
  console.log(JSON.stringify({ ...auditFallbackCapacity({ primaryDays, fallbackDays, primaryNav, fallbackNav, market,
    from, through, ordinaryCents: southern.ordinaryCents, basis }),
    sourceSha256: Object.fromEntries(Object.entries({ market, southernRaw, guangfaRaw, southernTerms, guangfaTerms,
      ...(basis ? { totalReturn: [...basis.totalReturn], rates: basis.rates } : {}) })
      .map(([key, value]) => [key, digest(JSON.stringify(value))])) }, null, 2));
} catch (error) {
  console.error("Same-index fallback replay failed:", error.message);
  process.exitCode = 1;
}
