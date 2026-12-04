const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { auditSouthernReviewRelease } = require("../lib/qdii-southern-review-release");
const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [ndx, southern, ...rest] = process.argv.slice(2);
  const includeMixtureInput = rest.includes("--emit-mixture-input"), includeDelayProfileInput = rest.includes("--emit-delay-profile-input");
  if (!ndx || !southern || rest.length !== Number(includeMixtureInput) + Number(includeDelayProfileInput)) {
    throw new Error("Usage: study:qdii-southern-review-release -- NASDAQ100.csv SOUTHERN_RAW_NAV.json [--emit-mixture-input] [--emit-delay-profile-input]");
  }
  const read = (file) => readFileSync(file, "utf8");
  const market = parseFredNdxCsv(read(ndx)).filter(({ date }) => date <= ANCHOR.date && date !== "2019-04-19");
  const raw = extractSouthernNav(JSON.parse(read(southern))).filter(({ date }) => date <= ANCHOR.date);
  if (raw.at(-1)?.date !== ANCHOR.date || raw.at(-1)?.unitNav !== ANCHOR.unitNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Verify the Southern I NAV anchor and reconcile distributions before replay");
  }
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const digest = (object) => createHash("sha256").update(JSON.stringify(object)).digest("hex");
  console.log(JSON.stringify({ ...auditSouthernReviewRelease({ market, nav, terms, protocol, includeMixtureInput, includeDelayProfileInput }),
    inputSha256: { market: digest(market), nav: digest(nav), terms: digest(terms), protocol: digest(protocol) }
  }, null, 2));
} catch (error) {
  console.error("Southern I review release failed:", error.message);
  process.exitCode = 1;
}
