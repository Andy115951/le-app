const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildSouthernTermsReplay, buildSouthernAllArrivals, continuousReplayRows, makeAnnouncedSessions,
  configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { buildSingleCutoffActionability } = require("../lib/qdii-southern-single-cutoff");
const { buildCapacitySizingStudy } = require("../lib/qdii-southern-capacity-sizing");
const { buildCapacityPlacementStudy } = require("../lib/qdii-southern-capacity-placebo");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const defaultTerms = require("../research-protocols/southern-i-announced-terms-2026.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [marketPath, navPath, ...options] = process.argv.slice(2);
  const selected = new Set();
  const switches = ["--cash-control", "--path-risk", "--block-audit", "--shared-queue", "--review-queue",
    "--queue-horizons", "--post-drop-history", "--headroom-impact", "--path-risk-tail", "--single-cutoff-actionability", "--hold-envelope",
    "--capacity-aware-sizing", "--capacity-aware-placebo"];
  while (switches.includes(options.at(-1)) &&
      !selected.has(options.at(-1))) {
    selected.add(options.pop());
  }
  const cashControl = selected.has("--cash-control"), pathRisk = selected.has("--path-risk"), blockAudit = selected.has("--block-audit");
  const sharedQueue = selected.has("--shared-queue");
  const reviewQueue = selected.has("--review-queue");
  const queueHorizons = selected.has("--queue-horizons");
  const postDropHistory = selected.has("--post-drop-history");
  const headroomImpact = selected.has("--headroom-impact");
  const allArrivals = options.at(-1) === "--all-arrivals";
  if (allArrivals) options.pop();
  if (!marketPath || !navPath || (!allArrivals && (options.length > 1 || selected.size)) ||
      (selected.has("--hold-envelope") && !selected.has("--single-cutoff-actionability")) ||
      options.some((path) => path.startsWith("--"))) {
    throw new Error("Usage: study:qdii-southern-terms -- <NASDAQ100.csv> <southern-i-raw-nav.json> [terms.json] or [terms.json ... --all-arrivals " +
      switches.map((flag) => `[${flag}]`).join(" ") + "]");
  }
  const periods = options.length ? options.map((path) => JSON.parse(readFileSync(path, "utf8"))) : [defaultTerms];
  const terms = periods.length === 1 ? periods[0] : periods;
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const raw = extractSouthernNav(JSON.parse(readFileSync(navPath, "utf8")));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= periods.at(-1).through && Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("The current study assumes no distributions; reconcile declared dividends separately");
  }
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const replay = allArrivals ? buildSouthernAllArrivals : buildSouthernTermsReplay;
  const report = replay({ terms, protocol, market, nav, pathRisk, pathRiskTail: selected.has("--path-risk-tail"), cashControl, blockAudit,
    sharedQueue, reviewQueue, queueHorizons, postDropHistory, headroomImpact });
  if (selected.has("--single-cutoff-actionability") || selected.has("--capacity-aware-sizing") || selected.has("--capacity-aware-placebo")) {
    const verified = periods.length > 1 ? continuousReplayRows(periods, protocol, market, nav).rows :
      makeAnnouncedSessions({ terms, market, nav });
    const rows = configureCapacity(verified, protocol, "announced");
    if (selected.has("--single-cutoff-actionability")) for (const budget of report.budgets) budget.singleCutoffActionability = buildSingleCutoffActionability({
      rows, budgetCents: budget.budgetCents, protocol, minimumTrailingSessions: report.markAfterSessions,
      holdEnvelope: selected.has("--hold-envelope")
    });
    const study = { rows, lots: report.budgets.map(({ budgetCents }) => budgetCents),
      protocol, minimumTrailingSessions: report.markAfterSessions };
    if (selected.has("--capacity-aware-sizing")) report.capacityAwareSizing = buildCapacitySizingStudy(study);
    if (selected.has("--capacity-aware-placebo")) report.capacityAwarePlacebo = buildCapacityPlacementStudy(study);
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Southern I published-terms replay failed:", error.message);
  process.exitCode = 1;
}
