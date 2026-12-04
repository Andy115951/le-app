const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { buildSequentialStopStudy } = require("../lib/top-up-sequential-stop");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const { parseNdxeCsv } = require("../lib/top-up-five-day-leadership");
const { parseOfrFsiCsv } = require("../lib/top-up-ofr-stress");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { parseVixCsv } = require("../lib/top-up-relative-volatility");
const { auditRelativeVolatilityQueue } = require("../lib/top-up-relative-volatility-queue");
const { auditFiveDayRelativeFit } = require("../lib/top-up-five-day-relative-fit");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

async function main() {
  const [through, marketPath, cathayPath, southernPath, ...extra] = process.argv.slice(2);
  const supported = ["--information-frontier", "--walk-forward", "--drawdown-attribution", "--all-arrival-days", "--execution-sensitivity",
    "--depth-conditioning", "--arrival-path-risk", "--execution-frontier", "--wait-veto", "--entry-payoff", "--entry-payoff-execution",
    "--entry-payoff-queue", "--entry-payoff-tail-sensitivity", "--entry-payoff-queue-frontier", "--entry-sparse-policy",
    "--entry-payoff-extended", "--entry-payoff-checkpoints", "--entry-payoff-overlap", "--first-fill-choice", "--execution-selector",
    "--execution-selector-queue", "--review-entry", "--review-entry-cutoff", "--review-entry-placebo", "--review-entry-risk",
    "--review-entry-normalized", "--review-entry-joint", "--review-entry-round-lags", "--review-entry-round-access", "--review-entry-nq-bound",
    "--review-entry-continuation", "--with-variance-gap",
    "--entry-payoff-margin-calibration", "--entry-payoff-similarity", "--entry-payoff-index-training", "--entry-payoff-proxy-queue",
    "--entry-payoff-training-year-guard", "--relative-vol-queue", "--relative-vol-long-queue", "--relative-vol-exact-bound",
    "--relative-vol-duration-audit", "--relative-vol-five-day-fit", "--relative-vol-quota-fit", "--relative-vol-recheck-wait",
    "--relative-vol-remaining-fit", "--relative-vol-latency-audit", "--relative-vol-fill-robustness", "--relative-vol-vintage-plan"];
  const options = new Map();
  while (extra.length) {
    const flag = extra.shift();
    if (options.has(flag)) throw new Error("Repeated study option: " + flag);
    if (supported.includes(flag)) options.set(flag, true);
    else if (flag === "--relative-vol-checkpoint-vintages" && extra[0] && !extra[0].startsWith("--")) {
      const csv = [];
      while (extra[0] && !extra[0].startsWith("--")) csv.push(extra.shift());
      options.set(flag, csv);
    }
    else if (["--entry-payoff-training-currency", "--entry-payoff-relative-vol"].includes(flag) &&
        extra.length >= 2 && extra.slice(0, 2).every((arg) => !arg.startsWith("--"))) {
      options.set(flag, extra.splice(0, 2));
    } else if (["--vxn-checkpoints", "--entry-payoff-vxn", "--entry-payoff-fx", "--entry-payoff-breadth", "--entry-payoff-ofr",
      "--review-entry-vxn", "--entry-payoff-proxy-history"].includes(flag) &&
      extra[0] && !extra[0].startsWith("--")) {
      options.set(flag, extra.shift());
    } else throw new Error("Unknown or incomplete study option: " + flag);
  }
  if (!through || !marketPath || !cathayPath || !southernPath) {
    throw new Error("Usage: study:top-up-sequential-stop -- <through> <NASDAQ100.csv> <cathay-nav.json> <southern-i-nav.json> [--information-frontier] [--walk-forward] [--drawdown-attribution] [--all-arrival-days] [--execution-sensitivity] [--depth-conditioning] [--arrival-path-risk] [--execution-frontier] [--wait-veto] [--entry-payoff] [--entry-payoff-margin-calibration] [--entry-payoff-similarity] [--entry-payoff-index-training] [--entry-payoff-training-currency NASDAQXNDX.csv DEXCHUS.csv [--entry-payoff-proxy-queue] [--entry-payoff-proxy-history other-nav.json] [--entry-payoff-training-year-guard]] [--entry-payoff-relative-vol VXNCLS.csv VIXCLS.csv [--relative-vol-queue] [--relative-vol-long-queue] [--relative-vol-exact-bound] [--relative-vol-duration-audit] [--relative-vol-five-day-fit [--relative-vol-quota-fit] [--relative-vol-recheck-wait] [--relative-vol-remaining-fit [--relative-vol-latency-audit [--relative-vol-fill-robustness] [--relative-vol-vintage-plan] [--relative-vol-checkpoint-vintages ALFRED.csv [ALFRED2.csv ...]]]]]] [--entry-payoff-vxn VXNCLS.csv [--with-variance-gap]] [--entry-payoff-fx DEXCHUS.csv] [--entry-payoff-breadth NASDAQNDXE.csv] [--entry-payoff-ofr fsi.csv] [--entry-payoff-execution] [--entry-payoff-queue] [--entry-payoff-tail-sensitivity] [--entry-payoff-queue-frontier] [--entry-sparse-policy] [--entry-payoff-extended] [--entry-payoff-checkpoints] [--entry-payoff-overlap] [--first-fill-choice] [--execution-selector] [--execution-selector-queue] [--review-entry] [--review-entry-cutoff] [--review-entry-placebo] [--review-entry-risk] [--review-entry-normalized] [--review-entry-joint] [--review-entry-round-lags] [--review-entry-round-access] [--review-entry-nq-bound] [--review-entry-continuation] [--review-entry-vxn VXNCLS.csv] [--vxn-checkpoints VXNCLS.csv]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath));
  const cathayRaw = JSON.parse(read(cathayPath));
  const { series: cathay } = prepareQdiiNavBasis(cathayRaw);
  const southernRaw = extractSouthernNav(JSON.parse(read(southernPath)));
  if (southernRaw.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile distributions before comparing Southern purchase values");
  }
  const southern = southernRaw.map(({ date, unitNav: nav }) => ({ date, nav }));
  const includeExecutionFrontier = options.has("--execution-frontier");
  const includePayoffExecution = options.has("--entry-payoff-execution");
  const includePayoffQueue = options.has("--entry-payoff-queue");
  const includeTailSensitivity = options.has("--entry-payoff-tail-sensitivity");
  const includeQueueFrontier = options.has("--entry-payoff-queue-frontier");
  const includeFirstFillChoice = options.has("--first-fill-choice");
  const includeExecutionSelector = options.has("--execution-selector");
  const includeExecutionSelectorQueue = options.has("--execution-selector-queue");
  const includeReviewEntry = options.has("--review-entry");
  const includeReviewCutoff = options.has("--review-entry-cutoff");
  const includeReviewPlacebo = options.has("--review-entry-placebo");
  const includeReviewRisk = options.has("--review-entry-risk");
  const includeReviewNormalized = options.has("--review-entry-normalized");
  const includeReviewRoundAccess = options.has("--review-entry-round-access");
  const includeReviewRoundLags = includeReviewRoundAccess || options.has("--review-entry-round-lags");
  const includeReviewJoint = includeReviewRoundLags || options.has("--review-entry-joint");
  const includeReviewNqBound = options.has("--review-entry-nq-bound");
  const includeReviewContinuation = options.has("--review-entry-continuation");
  const executionTerms = options.has("--execution-sensitivity") || includeExecutionFrontier || includePayoffExecution || includePayoffQueue ||
    includeTailSensitivity || includeQueueFrontier || includeFirstFillChoice || includeExecutionSelector || includeExecutionSelectorQueue ||
    includeReviewEntry || includeReviewCutoff || includeReviewPlacebo || includeReviewRisk || includeReviewNormalized ||
    includeReviewJoint || includeReviewNqBound || includeReviewContinuation || options.has("--review-entry-vxn") ?
    [2024, 2025, 2026].map((year) =>
    require(`../research-protocols/southern-i-announced-terms-${year}.json`)) : null;
  const readVxn = async (path) => path ? { observations: (await import("../lib/vxn-trend.mjs")).parseVxnCsv(read(path)),
    nonSessionDates: ["2021-04-02", "2021-12-24"] } : null;
  const checkpointVxn = await readVxn(options.get("--vxn-checkpoints"));
  const includeVxnVariance = options.has("--with-variance-gap");
  if (includeVxnVariance && !options.has("--entry-payoff-vxn")) {
    throw new Error("--with-variance-gap requires --entry-payoff-vxn VXNCLS.csv");
  }
  const payoffVxn = await readVxn(options.get("--entry-payoff-vxn"));
  const relativePaths = options.get("--entry-payoff-relative-vol");
  const payoffRelativeVol = relativePaths ? { vxn: (await readVxn(relativePaths[0])).observations, vix: parseVixCsv(read(relativePaths[1])) } : null;
  const includeExactBound = options.has("--relative-vol-exact-bound");
  const includeDuration = options.has("--relative-vol-duration-audit");
  const includeFiveDayFit = options.has("--relative-vol-five-day-fit");
  const includeQuotaFit = options.has("--relative-vol-quota-fit");
  const includeRecheck = options.has("--relative-vol-recheck-wait");
  const includeRemainingFit = options.has("--relative-vol-remaining-fit");
  const includeLatencyAudit = options.has("--relative-vol-latency-audit");
  const includeFillRobustness = options.has("--relative-vol-fill-robustness");
  const vintagePaths = options.get("--relative-vol-checkpoint-vintages");
  const vintagePlan = options.has("--relative-vol-vintage-plan");
  if ((vintagePaths || vintagePlan) && !includeLatencyAudit) throw new Error("The vintage check needs --relative-vol-latency-audit");
  const { mergeAlfredVintages, parseAlfredVolatilityVintages } = require("../lib/top-up-vxn-vintage");
  const vintageInputs = vintagePaths?.map((path) => readFileSync(path));
  const vintageBook = vintageInputs ? mergeAlfredVintages(vintageInputs.map((bytes) => parseAlfredVolatilityVintages(bytes.toString("utf8")))) :
    vintagePlan ? new Map() : null;
  if (includeFillRobustness && !includeLatencyAudit) throw new Error("The fill robustness check needs --relative-vol-latency-audit");
  if (includeLatencyAudit && !includeRemainingFit) throw new Error("The checkpoint latency audit needs --relative-vol-remaining-fit");
  if (includeQuotaFit && !includeFiveDayFit) throw new Error("The quota-specific fit check needs --relative-vol-five-day-fit");
  if ((includeRecheck || includeRemainingFit) && !includeFiveDayFit) throw new Error("The daily wait recheck needs --relative-vol-five-day-fit");
  if ((includeExactBound || includeDuration) && !options.has("--relative-vol-queue") && !options.has("--relative-vol-long-queue")) {
    throw new Error("The relative-volatility bounds and duration checks need a short or long recurring queue");
  }
  const runRelativeQueue = (input) => ({ ...auditRelativeVolatilityQueue({ ...input, includeExactBound }),
    ...(includeDuration ? { durationSensitivity: Object.fromEntries([3, 5].map((waitDays) =>
      [waitDays, auditRelativeVolatilityQueue({ ...input, waitDays, includeExactBound: true })])) } : {}) });
  let relativeVolQueue, relativeVolFiveDayFit, southernQueue;
  if (options.has("--relative-vol-queue") || includeFiveDayFit) {
    const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
    const anchor = southernRaw.find(({ date }) => date === ANCHOR.date);
    if (!payoffRelativeVol || through !== terms.at(-1).through ||
        anchor?.unitNav !== ANCHOR.unitNav || anchor?.cumulativeNav !== ANCHOR.cumulativeNav) {
      throw new Error("Relative-vol queue requires paired VXN/VIX, pinned Southern NAV and all three checked terms snapshots");
    }
    const { rows } = continuousReplayRows(terms, protocol, market, southern);
    southernQueue = { rows: configureCapacity(rows, protocol, "announced"), market, from: terms[0].from };
    if (options.has("--relative-vol-queue")) relativeVolQueue = runRelativeQueue({ ...southernQueue, through, protocol, ...payoffRelativeVol });
  }
  let relativeVolLongQueue;
  if (options.has("--relative-vol-long-queue") || includeFiveDayFit) {
    if (!payoffRelativeVol) throw new Error("Long relative-vol queue requires the paired VXN/VIX histories");
    const from = "2011-01-01";
    const prepared = prepareAlertProxy({ history: cathayRaw, market, from, through });
    const indexed = prepared.rows.map((row, index) => ({ ...row, index }));
    const run = (mode, capacityBasis) => runRelativeQueue({
      rows: configureCapacity(indexed, protocol, mode), market: prepared.market, from, through, protocol,
      ...payoffRelativeVol, capacityBasis, includeFull: false, horizons: [60], priorHistoryCutoff: "2024-04-02"
    });
    if (options.has("--relative-vol-long-queue")) relativeVolLongQueue = { fund: "160213", navBasis: "distribution_reinvested_rmb",
      calendar: "nasdaq_sessions_with_published_nav_proxy", uncapped: run("uncapped", "cathay_uncapped"),
      modeled200: run("constant200", "cathay_modeled_cny_200"),
      sourceSha256: Object.fromEntries(Object.entries({ cathay: cathayRaw, market: prepared.market, ...payoffRelativeVol })
        .map(([key, data]) => [key, digest(JSON.stringify(data))])) };
    if (includeFiveDayFit) relativeVolFiveDayFit = auditFiveDayRelativeFit({
      training: { rows: configureCapacity(indexed, protocol, "constant200"), market: prepared.market, from },
      transfer: southernQueue, alternateNav: new Map(prepared.nav.map(({ date, nav }) => [date, nav])),
      protocol, includeQuotaFit, includeRecheck, includeRemainingFit, includeLatencyAudit, includeFillRobustness, vintageBook, ...payoffRelativeVol
    });
    if (vintageInputs && relativeVolFiveDayFit) relativeVolFiveDayFit.vintageInputSha256 = vintageInputs.map((bytes) => digest(bytes));
  }
  const reviewVxn = await readVxn(options.get("--review-entry-vxn"));
  const fxPath = options.get("--entry-payoff-fx");
  const breadthPath = options.get("--entry-payoff-breadth");
  const ofrPath = options.get("--entry-payoff-ofr");
  const proxyPaths = options.get("--entry-payoff-training-currency");
  const payoffProxyInputs = proxyPaths ? { gross: parseReturnBasisCsv(read(proxyPaths[0]), "gross"),
    rates: parseDexchusCsv(read(proxyPaths[1])) } : null;
  const proxyQueueTerms = options.has("--entry-payoff-proxy-queue") ? [2024, 2025, 2026].map((year) =>
    require(`../research-protocols/southern-i-announced-terms-${year}.json`)) : null;
  const proxyHistoryPath = options.get("--entry-payoff-proxy-history");
  const proxyQueueHistoryNav = proxyHistoryPath ? prepareQdiiNavBasis(JSON.parse(read(proxyHistoryPath))).series : null;
  const report = buildSequentialStopStudy({ through, market, cathay, southern, protocol,
    includeFrontier: options.has("--information-frontier"), includeWalkForward: options.has("--walk-forward"),
    includeDrawdownAttribution: options.has("--drawdown-attribution"), includeAllArrivals: options.has("--all-arrival-days"),
    includeDepthConditioning: options.has("--depth-conditioning"), includeArrivalPathRisk: options.has("--arrival-path-risk"),
    executionTerms, includeExecutionFrontier, includePayoffExecution, includePayoffQueue, includeTailSensitivity, includeQueueFrontier,
    includeFirstFillChoice, includeExecutionSelector, includeExecutionSelectorQueue,
    includeReviewEntry, includeReviewCutoff, reviewVxn, includeReviewPlacebo, includeReviewRisk, includeReviewNormalized, includeReviewJoint,
    includeReviewRoundLags, includeReviewRoundAccess, includeReviewNqBound, includeReviewContinuation,
    includeWaitVeto: options.has("--wait-veto"),
    includeEntryPayoff: options.has("--entry-payoff"), includeSparsePolicy: options.has("--entry-sparse-policy"),
    includeExtendedPayoff: options.has("--entry-payoff-extended"),
    includeCheckpointPayoff: options.has("--entry-payoff-checkpoints"),
    includePayoffOverlap: options.has("--entry-payoff-overlap"), includeMarginCalibration: options.has("--entry-payoff-margin-calibration"),
    includeSimilarPayoffs: options.has("--entry-payoff-similarity"),
    includeIndexTraining: options.has("--entry-payoff-index-training"), payoffProxyInputs, proxyQueueTerms, proxyQueueHistoryNav,
    includeYearGuard: options.has("--entry-payoff-training-year-guard"),
    payoffVxn, payoffRelativeVol, includeVxnVariance, payoffFxRates: fxPath ? parseDexchusCsv(read(fxPath)) : null,
    payoffNdxe: breadthPath ? parseNdxeCsv(read(breadthPath)) : null,
    payoffOfr: ofrPath ? parseOfrFsiCsv(read(ofrPath)) : null,
    checkpointVxn });
  console.log(JSON.stringify({ ...report, ...(relativeVolQueue ? { relativeVolQueue } : {}),
    ...(relativeVolLongQueue ? { relativeVolLongQueue } : {}), ...(relativeVolFiveDayFit ? { relativeVolFiveDayFit } : {}) }, null, 2));
}

main().catch((error) => {
  console.error("Sequential release replay failed:", error.message);
  process.exitCode = 1;
});
