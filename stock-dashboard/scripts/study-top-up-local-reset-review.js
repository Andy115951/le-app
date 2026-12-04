const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { reviewResetStudy } = require("../lib/top-up-local-reset-review");

try {
  const [marketPath, navPath, ...extra] = process.argv.slice(2);
  const reboundReset = extra.length === 1 && extra[0] === "--rebound-reset";
  if (!marketPath || !navPath || (extra.length && !reboundReset)) {
    throw new Error("Usage: npm run study:top-up-local-reset-review -- <NASDAQ100.csv> <cathay-nav-input.json> [--rebound-reset]");
  }
  const through = "2026-11-25";
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"))
    .filter(({ date }) => date <= through && date !== "2019-04-19");
  const history = JSON.parse(readFileSync(navPath, "utf8"));
  if (market.at(-1)?.date !== through || history.through !== through) throw new Error("Use matching verified endpoints");
  const usdFrom = "1990-01-01";
  const usdRows = market.filter(({ date }) => date >= usdFrom).map(({ date, adjustedClose }) =>
    ({ date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100 }));
  const fundFrom = "2011-01-01";
  const proxy = prepareAlertProxy({ history, market, from: fundFrom, through });
  const terms = { ordinaryCents: 16000 };
  const fundRows = proxy.rows.map((row) => ({ ...row, grossCents: 20000 }));
  const withCapacity = (mode, size = 4000) => reviewResetStudy({ market: proxy.market, from: fundFrom, size, reboundReset,
    rows: configureCapacity(fundRows, terms, mode) });
  const digest = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
  console.log(JSON.stringify({
    scope: "offline_price_and_reinvested_nav_same_monthly_funding_no_rule_changes",
    usd: reviewResetStudy({ market, rows: usdRows, from: usdFrom, reboundReset }),
    cny: { uncapped: withCapacity("uncapped"), hypotheticalDailyCny200: withCapacity("announced"),
      largeLotStress: { uncapped: withCapacity("uncapped", 80000),
        hypotheticalDailyCny200: withCapacity("announced", 80000) } },
    navAudit: proxy.audit, sourceSha256: { market: digest(market), nav: digest(history) }
  }, null, 2));
} catch (error) {
  console.error("Local-reset review replay failed:", error.message);
  process.exitCode = 1;
}
