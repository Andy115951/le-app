const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { ANCHOR, extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { prepareSouthernDealing } = require("../lib/qdii-southern-minimum-study");
const { attachShortWaitSignals } = require("../lib/top-up-short-wait");
const { hypotheticalHeadroom } = require("../lib/top-up-capacity-training-labels");
const { buildStageFit, buildStageLotGrid, stageCases, MENU } = require("../lib/top-up-review-stage-fit");
const { auditStageFundTransfer, auditStageLotTransfer } = require("../lib/top-up-review-stage-transfer");
const { auditAnnouncedHeadroom } = require("../lib/top-up-review-stage-announced-headroom");
const { withNextCapacityFloor } = require("../lib/top-up-review-stage-headroom");
const { HEADROOM_ERA_CAPS, HEADROOM_ERA_MENU, auditHeadroomEras } = require("../lib/top-up-review-stage-headroom-eras");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));

try {
  const [marketPath, cathayPath, southernPath, ...extra] = process.argv.slice(2);
  const transferAt = extra.indexOf("--fund-transfer");
  const transferPaths = transferAt < 0 ? null : extra.splice(transferAt, 3).slice(1);
  const fxAt = extra.indexOf("--stage-fill-fx");
  const fxPath = fxAt < 0 ? null : extra.splice(fxAt, 2)[1];
  const fillVxnAt = extra.indexOf("--stage-fill-vxn");
  const fillVxnPath = fillVxnAt < 0 ? null : extra.splice(fillVxnAt, 2)[1];
  const oracleBasisAt = extra.indexOf("--stage-unit-lot-oracle-basis");
  const oracleBasisPath = oracleBasisAt < 0 ? null : extra.splice(oracleBasisAt, 2)[1];
  const includeMix = extra.includes("--mix");
  const includeRisk = extra.includes("--risk-frontier");
  const includeRiskMix = extra.includes("--risk-mix");
  const includeSplits = extra.includes("--stage-splits");
  const includeDistribution = extra.includes("--stage-distribution");
  const includeDelayBounds = extra.includes("--stage-delay-bound");
  const includeFillSignal = extra.includes("--stage-fill-signal");
  const includeFxWalk = extra.includes("--stage-fill-fx-walk");
  const includeHeadroom = extra.includes("--stage-fill-headroom");
  const includeHeadroomTransfer = extra.includes("--stage-headroom-transfer");
  const includeHeadroomEras = extra.includes("--stage-headroom-eras");
  const includeRealizedFill = extra.includes("--stage-fill-realized");
  const includeRankPlacebo = extra.includes("--stage-fill-rank-placebo");
  const includeModelMix = extra.includes("--stage-model-mix");
  const includeRoutedMix = extra.includes("--stage-routed-mix");
  const includeTerminalFrontier = extra.includes("--stage-terminal-frontier");
  const includeTerminalWalk = extra.includes("--stage-terminal-walk");
  const includeAnalogs = extra.includes("--stage-training-analogs");
  const includeSearchLuck = extra.includes("--stage-search-luck");
  const includeUnitWeights = extra.includes("--stage-unit-weights");
  const includeUnitFriction = extra.includes("--stage-unit-friction");
  const includeQuotaGrid = extra.includes("--stage-unit-quota-grid");
  const includeLotGrid = extra.includes("--stage-unit-lot-grid");
  const includeLotTransfer = extra.includes("--stage-unit-lot-transfer");
  const includeLotFractions = extra.includes("--stage-unit-lot-fractions");
  const includeLotFractionHeadroom = extra.includes("--stage-unit-lot-headroom");
  const includeAnnouncedHeadroom = extra.includes("--stage-unit-announced-headroom");
  const includeStageCashYield = extra.includes("--stage-unit-cash-yield");
  const includeLotRisk = extra.includes("--stage-unit-lot-risk");
  const includeCutoffReliability = extra.includes("--stage-unit-cutoff-reliability");
  const includeCutoffChallenger = extra.includes("--stage-unit-cutoff-challenger");
  const includeCutoffEnvelope = extra.includes("--stage-unit-cutoff-envelope");
  const includeLotOracle = extra.includes("--stage-unit-lot-oracle");
  const includeFractionScreen = extra.includes("--stage-unit-timely-fraction-screen");
  const includeDelayHorizon = extra.includes("--stage-unit-delay-horizons");
  const includeNextModel = extra.includes("--stage-unit-next-model");
  const includePairedNextModel = extra.includes("--stage-unit-paired-next-model");
  const includeVolatilityNext = extra.includes("--stage-unit-volatility-next");
  const includeNextInteractions = extra.includes("--stage-unit-next-interactions");
  if (!marketPath || !cathayPath || !southernPath ||
      extra.length !== [includeMix, includeRisk, includeRiskMix, includeSplits, includeDistribution, includeDelayBounds,
        includeFillSignal, includeFxWalk, includeHeadroom, includeHeadroomTransfer, includeHeadroomEras,
        includeRealizedFill, includeRankPlacebo, includeModelMix, includeRoutedMix, includeTerminalFrontier,
        includeTerminalWalk, includeAnalogs, includeSearchLuck, includeUnitWeights, includeUnitFriction, includeQuotaGrid,
        includeLotGrid, includeLotTransfer, includeLotFractions, includeLotFractionHeadroom,
        includeAnnouncedHeadroom, includeStageCashYield, includeLotRisk, includeCutoffReliability, includeCutoffChallenger,
        includeCutoffEnvelope, includeLotOracle, includeFractionScreen, includeDelayHorizon, includeNextModel, includePairedNextModel, includeVolatilityNext,
        includeNextInteractions].filter(Boolean).length ||
      (fxAt >= 0 && (!fxPath || fxPath.startsWith("--"))) ||
      (fillVxnAt >= 0 && (!fillVxnPath || fillVxnPath.startsWith("--"))) ||
      ((includeRealizedFill || includeRankPlacebo) && fillVxnAt < 0) ||
      (includeModelMix && (fillVxnAt < 0 || fxAt < 0)) ||
      (includeLotGrid && (fillVxnAt < 0 || fxAt < 0)) ||
      ((includeRoutedMix || includeTerminalFrontier || includeTerminalWalk || includeAnalogs || includeSearchLuck ||
        includeUnitWeights || includeUnitFriction || includeQuotaGrid) && !includeModelMix) ||
      (includeFxWalk && fxAt < 0) ||
      (includeHeadroomTransfer && transferAt < 0) ||
      (includeLotTransfer && (transferAt < 0 || fxAt < 0)) ||
      (includeLotFractions && !includeLotTransfer) ||
      (includeLotFractionHeadroom && !includeLotFractions) ||
      (includeAnnouncedHeadroom && fxAt < 0) ||
      (includeStageCashYield && !includeLotTransfer) ||
      (includeLotRisk && !includeLotTransfer) ||
      (includeCutoffReliability && !includeLotTransfer) ||
      (includeCutoffChallenger && (!includeCutoffReliability || !includeLotFractions)) ||
      (includeCutoffEnvelope && !includeCutoffReliability) ||
      (includeLotOracle && !includeLotFractions) ||
      ((includeFractionScreen || includeDelayHorizon) && !includeLotOracle) ||
      (oracleBasisAt >= 0 && (!includeLotOracle || !oracleBasisPath || oracleBasisPath.startsWith("--"))) ||
      ((includeNextModel || includePairedNextModel) && !includeLotTransfer) ||
      (includeVolatilityNext && (!includeLotTransfer || fillVxnAt < 0)) ||
      (includeNextInteractions && !includeVolatilityNext) ||
      (transferPaths && (transferPaths.length !== 2 || transferPaths.some((path) => path.startsWith("--"))))) {
    throw new Error("Usage: study:top-up-review-stage-fit -- NASDAQ100.csv CATHAY_NAV.json SOUTHERN_RAW_NAV.json " +
      "[--mix] [--risk-frontier] [--risk-mix] [--stage-splits] [--stage-distribution] [--stage-delay-bound] " +
      "[--stage-fill-signal] [--stage-fill-fx DEXCHUS.csv [--stage-fill-fx-walk] [--stage-unit-announced-headroom]] [--stage-fill-headroom] " +
      "[--stage-fill-vxn VXNCLS.csv [--stage-fill-realized] [--stage-fill-rank-placebo]] [--stage-headroom-eras] " +
      "[--stage-model-mix [--stage-routed-mix] [--stage-terminal-frontier] [--stage-terminal-walk]] " +
      "[--stage-training-analogs] [--stage-search-luck] [--stage-unit-weights] [--stage-unit-friction] [--stage-unit-quota-grid] [--stage-unit-lot-grid] " +
      "[--fund-transfer GUANGFA_NAV.json DACHENG_NAV.json [--stage-headroom-transfer] " +
      "[--stage-unit-lot-transfer [--stage-unit-cash-yield] [--stage-unit-lot-risk] [--stage-unit-next-model] [--stage-unit-paired-next-model] " +
      "[--stage-unit-volatility-next [--stage-unit-next-interactions]] " +
      "[--stage-unit-cutoff-reliability [--stage-unit-cutoff-challenger] [--stage-unit-cutoff-envelope]] " +
      "[--stage-unit-lot-fractions [--stage-unit-lot-headroom] [--stage-unit-lot-oracle " +
      "[--stage-unit-lot-oracle-basis NASDAQXNDX.csv] [--stage-unit-timely-fraction-screen] [--stage-unit-delay-horizons]]]]]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const through = ANCHOR.date;
  const market = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date <= through && date !== "2019-04-19");
  const { series: cathay } = prepareQdiiNavBasis(JSON.parse(read(cathayPath)));
  const raw = extractSouthernNav(JSON.parse(read(southernPath))).filter(({ date }) => date <= through);
  if (raw.at(-1)?.date !== through || raw.at(-1).unitNav !== ANCHOR.unitNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("Reconcile the Southern I NAV endpoint and distributions before replaying");
  }
  const priceRows = market.filter(({ date }) => date >= "1990-01-01")
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100 }));
  const ndx = attachShortWaitSignals(priceRows, market);
  const ndxCapped = attachShortWaitSignals(hypotheticalHeadroom(priceRows, protocol), market);
  const cathayRows = prepareSouthernDealing({ market, nav: cathay, from: "2011-01-01", through, protocol }).rows;
  const cathayCapped = attachShortWaitSignals(hypotheticalHeadroom(cathayRows.map((row) => ({ ...row, minOrderCents: 100 })), protocol), market);
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const { rows } = continuousReplayRows(terms, protocol, market, nav);
  const southern = configureCapacity(rows, protocol, "announced");
  const evaluation = { ndx, ndxCapped, cathayCapped, southern };
  const fxRates = fxPath ? parseDexchusCsv(read(fxPath)).filter(({ date }) => date <= through) : null;
  const oracleGross = oracleBasisPath ? parseReturnBasisCsv(read(oracleBasisPath), "gross").filter(({ date }) => date <= through) : null;
  const fillVxnInput = fillVxnPath ? { observations: require("../lib/vxn-trend.mjs").parseVxnCsv(read(fillVxnPath))
    .filter(({ date }) => date <= through), terms } : null;
  const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const comparisons = [4000, 80000].map((lot) =>
    buildStageFit({ market, trainingRows: ndx, evaluation, protocol, lot, includeMix, includeRisk, includeRiskMix,
      includeSplits, includeDistribution, includeDelayBounds, includeFillSignal, fxRates, includeFxWalk,
      headroomTerms: includeHeadroom ? terms : null, fillVxnInput, includeRealizedFill, includeRankPlacebo, includeModelMix,
      includeRoutedMix, includeTerminalFrontier, includeTerminalWalk, includeAnalogs, includeSearchLuck, includeUnitWeights,
      includeUnitFriction, includeQuotaGrid }));
  const transfer = transferPaths ? transferPaths.map((path) => prepareQdiiNavBasis(JSON.parse(read(path))).series) : null;
  const eraPrices = includeHeadroomEras ? market.filter(({ date }) => date >= "1987-01-01")
    .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, minOrderCents: 100 })) : null;
  const eraPanels = eraPrices ? HEADROOM_ERA_CAPS.map((cap) => [cap, withNextCapacityFloor(attachShortWaitSignals(
    hypotheticalHeadroom(eraPrices, protocol, cap), market), protocol)]) : null;
  console.log(JSON.stringify({ through, comparisons,
    ...(includeAnnouncedHeadroom ? { announcedHeadroom: auditAnnouncedHeadroom({
      market, rows: southern, terms, protocol, fxRates }) } : {}),
    ...(includeLotGrid ? { lotGrid: buildStageLotGrid({ market, evaluation, protocol, fxRates, fillVxnInput }) } : {}),
    ...(includeLotTransfer ? { lotFundTransfer: auditStageLotTransfer({ market, through, protocol, fxRates,
      funds: { cathay, guangfa: transfer[0], dacheng: transfer[1] },
      activeEpisodeExcluded: comparisons[0].calibration.activeEpisodeExcluded, includeFractions: includeLotFractions,
      includeFractionHeadroom: includeLotFractionHeadroom, includeCashYield: includeStageCashYield,
      includePathRisk: includeLotRisk, includeCutoffReliability, includeCutoffChallenger, includeCutoffEnvelope,
      includeLotOracle, includeNextModel, includePairedNextModel,
      volatilityObservations: includeVolatilityNext ? fillVxnInput.observations : null, includeNextInteractions, oracleGross,
      includeFractionScreen, includeDelayHorizon }) } : {}),
    ...(eraPanels ? { headroomEras: comparisons.map(({ lotCents }) => ({ lotCents, ...auditHeadroomEras(
      Object.fromEntries(eraPanels.map(([cap, plan]) => [cap, stageCases(plan, market, protocol, lotCents,
        "1987-01-01", false, [MENU[0]], false, HEADROOM_ERA_MENU)]))) })) } : {}),
    ...(transfer ? { fundTransfer: comparisons.map(({ lotCents, calibration }) => auditStageFundTransfer({
      market, through, protocol, lot: lotCents, funds: { cathay, guangfa: transfer[0], dacheng: transfer[1] },
      selected: calibration.choices.weakestLeaveOneRoundOutPercent.id, activeEpisodeExcluded: calibration.activeEpisodeExcluded,
      includeHeadroomTransfer
    })) } : {}),
    sourceSha256: { market: digest(market), cathay: digest(cathay), southern: digest(nav),
      terms: digest(terms), model: digest(protocol),
      ...(fxRates ? { fx: digest(fxRates) } : {}),
      ...(oracleGross ? { oracleGross: digest(oracleGross) } : {}),
      ...(fillVxnInput ? { vxn: digest(fillVxnInput.observations) } : {}),
      ...(transfer ? { guangfa: digest(transfer[0]), dacheng: digest(transfer[1]) } : {}) } }, null, 2));
} catch (error) {
  console.error("Two-stage historical review fit failed:", error.message);
  process.exitCode = 1;
}
