const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildRemainderGuardStudy } = require("../lib/qdii-remainder-guard-study");
const terms = require("../research-protocols/southern-i-announced-terms-2026.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [marketPath, navPath, ...extra] = process.argv.slice(2);
  if (!marketPath || !navPath || (extra.length && (extra.length !== 1 || extra[0] !== "--capacity-uncertainty"))) {
    throw new Error("Usage: study:qdii-remainder-guard -- <NASDAQ100.csv> <southern-i-raw-nav.json> [--capacity-uncertainty]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const raw = extractSouthernNav(JSON.parse(read(navPath)));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= terms.through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile distributions before comparing Southern purchase values");
  }
  console.log(JSON.stringify(buildRemainderGuardStudy({ terms, protocol, market: parseFredNdxCsv(read(marketPath)),
    includeCapacityUncertainty: extra.length === 1,
    nav: raw.map(({ date, unitNav: nav }) => ({ date, nav })) }), null, 2));
} catch (error) {
  console.error("Remainder guard replay failed:", error.message);
  process.exitCode = 1;
}
