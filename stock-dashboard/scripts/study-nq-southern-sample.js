const { createReadStream, readFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildNqSouthernSample } = require("../lib/nq-southern-sample-plan");
const { buildDatabentoRequests, importDatabentoTrades } = require("../lib/nq-databento-import");
const { quoteBudget } = require("../lib/nq-southern-quote-budget");
const { auditNqSnapshotDelay } = require("../lib/nq-snapshot-delay");
const model = require("../research-protocols/nq-southern-sample-plan-2026.json");
const terms = require("../research-protocols/southern-i-announced-terms-2026.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

async function main() {
  const [marketPath, navPath, option, ...extra] = process.argv.slice(2);
  const requestsOnly = option === "--databento-requests";
  const useCsv = option === "--databento-csv";
  const budgetOnly = option === "--quote-decision-budget";
  const delayOnly = option === "--quote-delay-envelope";
  if (!marketPath || !navPath || (useCsv ? !extra.length : budgetOnly || delayOnly ? extra.length > 1 || extra[0]?.startsWith("--") : extra.length) ||
      (!requestsOnly && !useCsv && !budgetOnly && !delayOnly && option?.startsWith("--"))) {
    throw new Error("Usage: study:nq-southern-sample -- <NASDAQ100.csv> <southern-i-raw-nav.json> " +
      "[authorized-nq-quotes.json | --databento-requests | --databento-csv authorized.csv ... | --quote-decision-budget [authorized-nq-quotes.json] | --quote-delay-envelope [authorized-nq-quotes.json]]");
  }
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const raw = extractSouthernNav(JSON.parse(readFileSync(navPath, "utf8")));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= terms.through && Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("The current study assumes no distributions; reconcile declared dividends separately");
  }
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const inputs = { model, terms, protocol, market, nav };
  if (delayOnly) {
    const evidence = extra[0] ? JSON.parse(readFileSync(extra[0], "utf8")) : undefined;
    console.log(JSON.stringify(auditNqSnapshotDelay({ ...inputs, evidence }), null, 2));
    return;
  }
  if (budgetOnly) {
    const evidence = extra[0] ? JSON.parse(readFileSync(extra[0], "utf8")) : undefined;
    const report = buildNqSouthernSample({ ...inputs, evidence });
    console.log(JSON.stringify({ ...quoteBudget(report.plans), coverage: report.coverage }, null, 2));
    return;
  }
  if (requestsOnly || useCsv) {
    const manifest = buildNqSouthernSample(inputs);
    if (requestsOnly) {
      const requests = buildDatabentoRequests(manifest.plans);
      console.log(JSON.stringify({ scope: "request_plan_no_download", requests }, null, 2));
      return;
    }
    // Open one export at a time; larger archives need not fit in memory.
    const streams = extra.map((file) => (async function* () {
      const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
      try { yield* lines; } finally { lines.close(); }
    })());
    const { audit, ...evidence } = await importDatabentoTrades(manifest.plans, streams);
    const report = buildNqSouthernSample({ ...inputs, evidence });
    console.log(JSON.stringify({ ...report, databentoImport: audit }, null, 2));
    return;
  }
  const evidence = option ? JSON.parse(readFileSync(option, "utf8")) : undefined;
  console.log(JSON.stringify(buildNqSouthernSample({ ...inputs, evidence }), null, 2));
}

main().catch((error) => {
  console.error("Southern I NQ sample failed:", error.message);
  process.exitCode = 1;
});
