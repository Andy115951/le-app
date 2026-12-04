const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { buildNqSouthernHistoryBound } = require("../lib/nq-southern-history-bound");
const { fitSouthernActionControl } = require("../lib/nq-price-only-action-control");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { fitCalendarGapControls } = require("../lib/nq-calendar-gap-control");
const { readSzseOpeningBars } = require("../lib/nq-onshore-opening-control");
const { parseSafeParityCsv, fitCfetsParityControls } = require("../lib/nq-cfets-parity-control");
const { readNikkeiDailyCsv } = require("../lib/nq-nikkei-morning-control");
const { readNasdaqMarketBreadth } = require("../lib/nq-market-breadth-control");
const periods = [require("../research-protocols/southern-i-announced-terms-2024.json"),
  require("../research-protocols/southern-i-announced-terms-2025.json"), require("../research-protocols/southern-i-announced-terms-2026.json")];
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const simpleFlags = ["--information-frontier", "--wait-span-bound", "--execution-size-audit", "--order-priority-audit", "--fifo-ceiling", "--fifo-visit-budgets",
  "--sparse-queue", "--sparse-queue-all-paydays", "--fill-forecast", "--tail-fill-forecast"];

try {
  const [marketPath, navPath, ...extra] = process.argv.slice(2);
  const tailHorizons = extra[0] === "--tail-fill-forecast-horizons";
  const maxFillHorizon = extra[0] === "--fill-forecast-horizons" || tailHorizons ? 5 : extra[0] === "--fill-forecast-two-day" ? 2 : 1;
  const trainedControl = extra.length === 2 &&
    ["--price-only-control", "--calendar-gap-control", "--fill-forecast", "--fill-forecast-two-day", "--fill-forecast-horizons",
      "--tail-fill-forecast", "--tail-fill-forecast-horizons"]
      .includes(extra[0]) && !extra[1].startsWith("--");
  const archiveControl = extra.length === 2 && ["--onshore-opening-control", "--nikkei-morning-control", "--nasdaq-market-breadth"].includes(extra[0]) && !extra[1].startsWith("--");
  const parityControl = extra.length === 3 && extra[0] === "--cfets-parity-control" && extra.slice(1).every((file) => !file.startsWith("--"));
  const fillVolatilityInteractions = extra[0] === "--fill-forecast-volatility-interactions";
  const fillVolatility = extra.length === 3 && (extra[0] === "--fill-forecast-volatility" || fillVolatilityInteractions) &&
    extra.slice(1).every((file) => !file.startsWith("--"));
  if (!marketPath || !navPath || !trainedControl && !archiveControl && !parityControl && !fillVolatility && (extra.length > 1 ||
      (extra.length && !simpleFlags.includes(extra[0])))) {
    throw new Error("Usage: study:nq-southern-history-bound -- <NASDAQ100.csv> <southern-i-raw-nav.json> [" + simpleFlags.join("|") +
      "|--fill-forecast CATHAY_NAV.json|--fill-forecast-two-day CATHAY_NAV.json|--fill-forecast-horizons CATHAY_NAV.json|--tail-fill-forecast CATHAY_NAV.json" +
      "|--tail-fill-forecast-horizons CATHAY_NAV.json" +
      "|--fill-forecast-volatility CATHAY_NAV.json VXN.csv|--fill-forecast-volatility-interactions CATHAY_NAV.json VXN.csv" +
      "|--price-only-control CATHAY_NAV.json|--calendar-gap-control CATHAY_NAV.json|--onshore-opening-control SZSE_159941.json|--cfets-parity-control CATHAY_NAV.json SAFE_PARITY.csv|--nikkei-morning-control NIKKEI_DAILY.csv|--nasdaq-market-breadth NASDAQ_DAILY.txt]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const raw = extractSouthernNav(JSON.parse(read(navPath)));
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= periods.at(-1).through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile distributions before comparing delayed purchases");
  }
  const market = parseFredNdxCsv(read(marketPath));
  const training = trainedControl || parityControl || fillVolatility ?
    { market, nav: prepareQdiiNavBasis(JSON.parse(read(extra[1]))).series, protocol } : null;
  const fillForecastVxn = fillVolatility ? require("../lib/vxn-trend.mjs").parseVxnCsv(read(extra[2])) : null;
  const priceModels = extra[0] === "--price-only-control" ? fitSouthernActionControl(training) : null;
  const calendarModels = extra[0] === "--calendar-gap-control" ? fitCalendarGapControls(training) : null;
  const onshoreBars = extra[0] === "--onshore-opening-control" ? readSzseOpeningBars(JSON.parse(read(extra[1]))) : null;
  const nikkeiBars = extra[0] === "--nikkei-morning-control" ? readNikkeiDailyCsv(read(extra[1])) : null;
  const breadthStatistics = extra[0] === "--nasdaq-market-breadth" ? readNasdaqMarketBreadth(read(extra[1])) : null;
  const parityModels = parityControl ? fitCfetsParityControls({ ...training, parity: parseSafeParityCsv(read(extra[2])) }) : null;
  const includeTail = extra[0] === "--tail-fill-forecast" || tailHorizons;
  const includeFillForecast = maxFillHorizon > 1 || extra[0] === "--fill-forecast" || fillVolatility || includeTail;
  console.log(JSON.stringify(buildNqSouthernHistoryBound({ periods, protocol, market, priceModels, calendarModels, onshoreBars, parityModels, nikkeiBars, breadthStatistics,
    includeFrontier: extra[0] === "--information-frontier", includeWaitSpans: extra[0] === "--wait-span-bound",
    includeExecutionSizes: extra[0] === "--execution-size-audit",
    includeOrderPriority: extra[0] === "--order-priority-audit",
    includeFifoCeilings: extra[0] === "--fifo-ceiling",
    includeFifoVisitBudgets: extra[0] === "--fifo-visit-budgets",
    includeSparseQueue: extra[0] === "--sparse-queue" || extra[0] === "--sparse-queue-all-paydays",
    sparseQueueAllPaydays: extra[0] === "--sparse-queue-all-paydays",
    includeFillForecast, includeTail, fillForecastNav: includeFillForecast ? training?.nav : null,
    fillForecastVxn,
    fillVolatilityInteractions,
    maxFillHorizon,
    nav: raw.map(({ date, unitNav: nav }) => ({ date, nav })) }), null, 2));
} catch (error) {
  console.error("Southern I extended timing bound failed:", error.message);
  process.exitCode = 1;
}
