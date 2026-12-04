const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { buildPullbackLadder } = require("../lib/top-up-pullback-ladder");
const { buildPullbackAttribution } = require("../lib/top-up-pullback-attribution");
const { auditPullbackCalendar } = require("../lib/top-up-pullback-calendar");
const { auditPullbackGateHistory } = require("../lib/top-up-pullback-gate-audit");
const { auditPullbackCarry } = require("../lib/top-up-pullback-carry");
const { auditPullbackCapacity } = require("../lib/top-up-pullback-capacity");
const { auditPullbackPortfolio } = require("../lib/top-up-pullback-portfolio");
const { auditThresholdSearch } = require("../lib/top-up-threshold-search");
const { auditArrivalAnchor, auditAnchorCeiling } = require("../lib/top-up-arrival-anchor");
const { auditStreakWaits } = require("../lib/top-up-streak-waits");
const { auditStagedWaits } = require("../lib/top-up-staged-waits");
const { auditVolatilityWaits } = require("../lib/top-up-volatility-waits");
const { auditVolatilityBasis } = require("../lib/top-up-volatility-basis");
const { auditJointVolatility } = require("../lib/top-up-joint-volatility");
const { auditJointRuleScreen } = require("../lib/top-up-joint-rule-screen");
const { auditJointTerminal } = require("../lib/top-up-joint-terminal");
const { auditJointFriction } = require("../lib/top-up-joint-friction");
const { auditJointPaydays } = require("../lib/top-up-joint-paydays");
const { auditJointMix } = require("../lib/top-up-joint-mix");
const { auditJointConvex } = require("../lib/top-up-joint-convex");
const { auditPaydayAdaptive, auditPaydayLimit } = require("../lib/top-up-joint-payday-adaptive");
const { auditJointIrregular } = require("../lib/top-up-joint-irregular");
const { auditDachengTransfer } = require("../lib/top-up-dacheng-transfer");
const { auditThresholdFamily } = require("../lib/top-up-threshold-family");
const { auditShallowCadence } = require("../lib/top-up-shallow-cadence");
const { auditShallowBasis } = require("../lib/top-up-shallow-basis");
const { compareExecutionShortlist } = require("../lib/top-up-shortlist-comparison");
const { auditShortlistValue } = require("../lib/top-up-shortlist-value-audit");
const { auditShortlistPrecision } = require("../lib/top-up-shortlist-precision");
const { auditSparseOracleHistory } = require("../lib/top-up-sparse-oracle-history");
const { auditShallowOneHistory } = require("../lib/top-up-shallow-one-history");
const { auditShallowOneCarry } = require("../lib/top-up-shallow-one-carry");
const { auditShallowOneShareRounding } = require("../lib/top-up-shallow-one-share-rounding");
const { auditShortGateHistory } = require("../lib/top-up-short-gate-history");
const { auditFundNavTransfer } = require("../lib/top-up-fund-nav-transfer");
const { parseDgs3moCsv } = require("../lib/top-up-cash-carry");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");

try {
  const [marketPath, cathayPath, southernPath, ...extra] = process.argv.slice(2);
  const attribution = extra.length === 3 && extra[0] === "--attribution" && extra[1] && extra[2];
  const calendarAudit = extra.length === 1 && extra[0] === "--calendar-audit";
  const forwardGateAudit = extra.length === 1 && extra[0] === "--forward-gate-audit";
  const cashCarry = extra.length === 2 && extra[0] === "--cash-carry" && extra[1];
  const capacityAudit = extra.length === 1 && extra[0] === "--capacity-audit";
  const portfolioAudit = extra.length === 1 && extra[0] === "--portfolio-audit";
  const thresholdSearch = extra.length === 1 && extra[0] === "--threshold-search";
  const arrivalAnchor = extra.length === 1 && extra[0] === "--arrival-anchor";
  const anchorCeiling = extra.length === 1 && extra[0] === "--arrival-anchor-ceiling";
  const streakWaits = extra.length === 1 && extra[0] === "--streak-waits";
  const stagedWaits = extra.length === 1 && extra[0] === "--staged-waits";
  const volatilityWaits = extra.length === 1 && extra[0] === "--volatility-waits";
  const volatilityBasis = extra.length === 3 && extra[0] === "--volatility-basis" && extra[1] && extra[2];
  const jointVolatility = extra.length === 2 && extra[0] === "--joint-volatility" && extra[1];
  const jointRuleScreen = extra.length === 2 && extra[0] === "--joint-rule-screen" && extra[1];
  const jointTerminal = extra.length === 2 && extra[0] === "--joint-terminal" && extra[1];
  const jointFriction = extra.length === 2 && extra[0] === "--joint-friction" && extra[1];
  const jointPaydays = extra.length === 2 && extra[0] === "--joint-paydays" && extra[1];
  const jointMix = extra.length === 2 && extra[0] === "--joint-mix" && extra[1];
  const jointConvex = extra.length === 2 && extra[0] === "--joint-convex" && extra[1];
  const paydayAdaptive = extra.length === 2 && extra[0] === "--payday-adaptive" && extra[1];
  const paydayLimit = extra.length === 2 && extra[0] === "--payday-limit" && extra[1];
  const jointIrregular = extra.length === 2 && extra[0] === "--joint-irregular" && extra[1];
  const shallowControls = extra.length === 1 && extra[0] === "--shallow-controls";
  const thresholdFamily = extra.length === 1 && extra[0] === "--threshold-family";
  const shallowCadence = extra.length === 1 && extra[0] === "--shallow-cadence";
  const shallowBasis = extra.length === 3 && extra[0] === "--shallow-basis" && extra[1] && extra[2];
  const shortlist = extra.length === 1 && extra[0] === "--shortlist-comparison";
  const shortlistValue = extra.length === 1 && extra[0] === "--shortlist-value-audit";
  const shortlistPrecision = extra.length === 1 && extra[0] === "--shortlist-precision-audit";
  const shortGateHistory = extra.length === 1 && extra[0] === "--short-gate-history";
  const sparseOracle = extra.length === 1 && extra[0] === "--sparse-oracle-history";
  const shallowOneHistory = extra.length === 1 && extra[0] === "--shallow-one-history";
  const shallowOneHorizons = extra.length === 1 && extra[0] === "--shallow-one-horizons";
  const shallowOneCarry = extra.length === 2 && extra[0] === "--shallow-one-carry" && extra[1];
  const shallowOneShareRounding = extra.length === 1 && extra[0] === "--shallow-one-share-rounding";
  const dachengTransfer = extra.length === 2 && extra[0] === "--dacheng-transfer" && extra[1];
  const pairedFundNav = extra.length === 4 && extra[0] === "--paired-fund-nav";
  if (!marketPath || !cathayPath || !southernPath ||
      (extra.length && !attribution && !calendarAudit && !forwardGateAudit && !cashCarry && !capacityAudit &&
        !portfolioAudit && !thresholdSearch && !arrivalAnchor && !anchorCeiling && !streakWaits && !stagedWaits && !volatilityWaits &&
        !volatilityBasis && !jointVolatility && !jointRuleScreen && !jointTerminal && !jointFriction && !jointPaydays && !jointMix && !jointConvex &&
        !paydayAdaptive && !paydayLimit && !jointIrregular &&
        !shallowControls && !thresholdFamily && !shallowCadence && !shallowBasis &&
        !shortlist && !shortlistValue && !shortlistPrecision && !shortGateHistory && !sparseOracle && !shallowOneHistory &&
        !shallowOneHorizons && !shallowOneCarry && !shallowOneShareRounding && !dachengTransfer && !pairedFundNav)) {
    throw new Error("Usage: npm run study:top-up-pullback-ladder -- NASDAQ100.csv cathay-nav-input.json southern-i-raw-nav.json [--shallow-one-share-rounding | --calendar-audit | --forward-gate-audit | --attribution NASDAQXNDX.csv DEXCHUS.csv | --cash-carry DGS3MO.csv | --capacity-audit | --portfolio-audit | --threshold-search | --arrival-anchor | --arrival-anchor-ceiling | --streak-waits | --staged-waits | --volatility-waits | --volatility-basis NASDAQXNDX.csv DEXCHUS.csv | --joint-volatility GUANGFA_NAV.json | --joint-rule-screen GUANGFA_NAV.json | --joint-terminal GUANGFA_NAV.json | --joint-friction GUANGFA_NAV.json | --joint-paydays GUANGFA_NAV.json | --joint-mix GUANGFA_NAV.json | --joint-convex GUANGFA_NAV.json | --payday-adaptive GUANGFA_NAV.json | --payday-limit GUANGFA_NAV.json | --joint-irregular GUANGFA_NAV.json | --shallow-controls | --threshold-family | --shallow-cadence | --shallow-basis NASDAQXNDX.csv DEXCHUS.csv | --shortlist-comparison | --shortlist-value-audit | --shortlist-precision-audit | --short-gate-history | --sparse-oracle-history | --shallow-one-history | --shallow-one-horizons | --shallow-one-carry DGS3MO.csv | --dacheng-transfer NAV.json | --paired-fund-nav NAV.json FROM THROUGH]");
  }
  const through = "2026-11-25", usdFrom = "1990-01-01", cathayFrom = "2011-01-01";
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"))
    .filter(({ date }) => date <= through && date !== "2019-04-19");
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const cathayRaw = json(cathayPath), southernRaw = extractSouthernNav(json(southernPath)).filter(({ date }) => date <= through);
  const anchor = southernRaw.find(({ date }) => date === ANCHOR.date);
  if (market.at(-1)?.date !== through || cathayRaw.through !== through || anchor?.unitNav !== ANCHOR.unitNav ||
      anchor?.cumulativeNav !== ANCHOR.cumulativeNav ||
      southernRaw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("Verify endpoints and reconcile any fund distributions before comparing the ladder");
  }
  const nav = southernRaw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
  const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
  const southern = continuousReplayRows(terms, protocol, market, nav);
  const cathay = prepareAlertProxy({ history: cathayRaw, market, from: cathayFrom, through });
  const usdRows = market.filter(({ date }) => date >= usdFrom).map(({ date, adjustedClose }) =>
    ({ date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100 }));
  const run = (from, rows) => buildPullbackLadder({ market, from, rows });
  const digest = (input) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const ndxByDate = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const southernRows = configureCapacity(southern.rows, protocol, "announced");
  const cathayUncappedRows = configureCapacity(cathay.rows, protocol, "uncapped");
  const gross = attribution || shallowBasis || volatilityBasis ? parseReturnBasisCsv(readFileSync(extra[1], "utf8"), "gross") : null;
  const rates = attribution || shallowBasis || volatilityBasis ? parseDexchusCsv(readFileSync(extra[2], "utf8")) : null;
  if (pairedFundNav) {
    const [, navPath, studyFrom, cutoff] = extra;
    if (!/^\d{4}-01-01$/.test(studyFrom) || studyFrom < cathayFrom || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff) || cutoff > through) {
      throw new Error("Use a full starting year and an explicit cutoff within the historical NAV snapshot");
    }
    const historicalNav = json(navPath);
    const other = prepareAlertProxy({ history: historicalNav, market, from: studyFrom, through });
    console.log(JSON.stringify({ ...auditFundNavTransfer({ market, reference: cathay.rows,
      other: other.rows, from: studyFrom, through: cutoff }),
    navAudit: { reference: cathay.audit, other: other.audit },
    sourceSha256: { market: digest(market), reference: digest(cathayRaw), other: digest(historicalNav) } }, null, 2));
  } else if (shallowOneHistory || shallowOneHorizons || shallowOneCarry || shallowOneShareRounding || dachengTransfer) {
    const one = require("../research-protocols/qdii-southern-shallow-one-shadow-v1.json");
    const depth = require("../research-protocols/qdii-southern-pullback-forward-v1.json");
    const { implementationDigest } = require("./study-qdii-southern-shallow-one-forward");
    if (one.implementationSha256 !== implementationDigest() || one.depthProtocolSha256 !== digest(depth) ||
        one.parentProtocolSha256 !== digest(protocol)) throw new Error("History requires the frozen shallow-one and parent protocols");
    if (shallowOneShareRounding) {
      console.log(JSON.stringify({ ...auditShallowOneShareRounding({ market, rows: southernRows, from: terms[0].from, model: protocol, protocol: one }),
        sourceSha256: { market: digest(market), southern: digest(southernRaw), terms: digest(terms), study: digest(one) } }, null, 2));
    } else if (dachengTransfer) {
      const raw = json(extra[1]);
      const fund = prepareAlertProxy({ history: raw, market, from: "2015-01-01", through });
      const dacheng = fund.rows.map((row) => ({ ...row, headroom: Infinity }));
      console.log(JSON.stringify({ ...auditDachengTransfer({ market, cathay: cathayUncappedRows, dacheng, model: protocol, protocol: one }),
        navAudit: fund.audit, sourceSha256: { market: digest(market), cathay: digest(cathayRaw), dacheng: digest(raw), study: digest(one) } }, null, 2));
    } else {
      const treasuryRates = shallowOneCarry ? parseDgs3moCsv(readFileSync(extra[1], "utf8")) : null;
      const audit = shallowOneCarry ? auditShallowOneCarry : auditShallowOneHistory;
      const replay = (from, rows, horizons, cash = null) => audit({ market, rows, from, model: protocol, protocol: one,
        horizons: shallowOneHorizons ? one.horizons : horizons,
        treasuryRates: cash });
      console.log(JSON.stringify({ usd: replay(usdFrom, usdRows, undefined, treasuryRates), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
        cathayModeledCap: replay(cathayFrom, configureCapacity(cathay.rows, protocol, "constant200")),
        southernAnnounced: replay(terms[0].from, southernRows, [12, 60]),
        sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw), terms: digest(terms),
          study: digest(one), ...(treasuryRates ? { treasuryRates: digest(treasuryRates) } : {}) } }, null, 2));
    }
  } else if (sparseOracle) {
    const replay = (from, rows) => auditSparseOracleHistory({ market, rows, from, thresholdPercent: protocol.minRelativeEdgePercent });
    const southernMonths = require("../lib/top-up-payoff-queue").matureQueuePlans(
      southernRows.map((row, index) => ({ ...row, index })), terms[0].from, 27).length;
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      southernAnnounced: { status: "not_scored_under_uncapped_assumptions", matureFundingMonths: southernMonths },
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw), terms: digest(terms) } }, null, 2));
  } else if (shortGateHistory) {
    const postDrop = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");
    const normalized = require("../research-protocols/qdii-southern-normalized-forward-v1.json");
    const { implementationDigest } = require("./study-qdii-southern-post-drop-forward");
    const normalizedFiles = ["lib/qdii-southern-normalized-forward.js", "lib/top-up-normalized-signal.js",
      "lib/top-up-short-wait.js", "lib/top-up-burst-study.js"];
    const normalizedDigest = digest(normalizedFiles.map((file) => [file, createHash("sha256")
      .update(readFileSync(join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n")).digest("hex")]));
    if (postDrop.implementationSha256 !== implementationDigest() || normalized.implementationSha256 !== normalizedDigest ||
        [postDrop, normalized].some(({ parentProtocolSha256 }) => parentProtocolSha256 !== digest(protocol))) {
      throw new Error("Short gate history requires the pinned post-drop and normalized scorers");
    }
    const replay = (from, rows) => auditShortGateHistory({ market, rows, from, model: protocol, postDrop, normalized });
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      southernAnnounced: replay(terms[0].from, southernRows),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms), postDrop: digest(postDrop), normalized: digest(normalized) } }, null, 2));
  } else if (shortlist || shortlistValue || shortlistPrecision) {
    const replay = (from, rows) => {
      const result = compareExecutionShortlist({ market, rows, from });
      return shortlistValue ? auditShortlistValue(result) : shortlistPrecision ? auditShortlistPrecision(result) : result;
    };
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      southernAnnounced: replay(terms[0].from, southernRows),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms) } }, null, 2));
  } else if (shallowBasis) {
    const replay = (from, rows) => auditShallowBasis({ market, rows, gross, rates, from });
    console.log(JSON.stringify({ cathayUncapped: replay("2020-01-01", cathayUncappedRows),
      southernAnnounced: replay(terms[0].from, southernRows),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms), gross: digest(gross), fx: digest(rates) } }, null, 2));
  } else if (shallowCadence) {
    const replay = (from, rows, lots) => auditShallowCadence({ market, rows, from, lots });
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows, [4000]), cathayUncapped: replay(cathayFrom, cathayUncappedRows, [4000]),
      southernAnnounced: replay(terms[0].from, southernRows, [4000, 80000]),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms) } }, null, 2));
  } else if (thresholdFamily) {
    const replay = (from, rows) => auditThresholdFamily({ market, rows, from });
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      southernAnnounced: replay(terms[0].from, southernRows),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms) } }, null, 2));
  } else if (jointVolatility || jointRuleScreen || jointTerminal || jointFriction || jointPaydays || jointMix || jointConvex || paydayAdaptive || paydayLimit || jointIrregular) {
    const guangfaRaw = json(extra[1]);
    const guangfa = prepareAlertProxy({ history: guangfaRaw, market, from: "2013-01-01", through });
    const audit = jointIrregular ? auditJointIrregular : paydayLimit ? auditPaydayLimit : paydayAdaptive ? auditPaydayAdaptive :
      jointConvex ? auditJointConvex : jointMix ? auditJointMix :
      jointPaydays ? auditJointPaydays : jointFriction ? auditJointFriction : jointTerminal ? auditJointTerminal :
      jointRuleScreen ? auditJointRuleScreen : auditJointVolatility;
    console.log(JSON.stringify({ ...audit({ market, cathay: cathayUncappedRows, guangfa: guangfa.rows }),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), guangfa: digest(guangfaRaw) } }, null, 2));
  } else if (volatilityBasis) {
    console.log(JSON.stringify({ ...auditVolatilityBasis({ market, usd: usdRows, cathay: cathayUncappedRows,
      southern: southernRows, gross, rates, fromUsd: usdFrom }), sourceSha256: { market: digest(market), cathay: digest(cathayRaw),
      southern: digest(southernRaw), terms: digest(terms), gross: digest(gross), fx: digest(rates) } }, null, 2));
  } else if (stagedWaits) {
    const replay = (from, rows, horizons, lot) => auditStagedWaits({ market, rows, from, horizons, lot });
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      southernAnnounced: replay(terms[0].from, southernRows, [12, 60]),
      southernLargerLot: replay(terms[0].from, southernRows, [12, 60], 80000),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw), terms: digest(terms) } }, null, 2));
  } else if (anchorCeiling) {
    const replay = (from, rows, horizons) => auditAnchorCeiling({ market, rows, from, horizons, hurdle: protocol.minRelativeEdgePercent });
    console.log(JSON.stringify({ usd: replay(usdFrom, usdRows), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      southernAnnounced: replay(terms[0].from, southernRows, [12, 60]),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw), terms: digest(terms) } }, null, 2));
  } else if (thresholdSearch || shallowControls || arrivalAnchor || streakWaits || volatilityWaits) {
    const audit = volatilityWaits ? auditVolatilityWaits : streakWaits ? auditStreakWaits : arrivalAnchor ? auditArrivalAnchor : auditThresholdSearch;
    console.log(JSON.stringify({ ...audit({ market, usd: usdRows, cathay: cathayUncappedRows, southern: southernRows,
      fromUsd: usdFrom, fromCathay: cathayFrom, fromSouthern: terms[0].from, includeControls: shallowControls }),
    sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw), terms: digest(terms) } }, null, 2));
  } else if (portfolioAudit) {
    const frozen = require("../research-protocols/qdii-southern-pullback-forward-v1.json");
    const { implementationDigest } = require("./study-qdii-southern-pullback-forward");
    if (frozen.implementationSha256 !== implementationDigest() || frozen.parentProtocolSha256 !== digest(protocol)) {
      throw new Error("Portfolio replay needs the exact frozen funding and threshold implementation");
    }
    const unfettered = (rows) => rows.map((row) => ({ ...row, grossCents: Infinity }));
    const replay = (from, rows, marks) => auditPullbackPortfolio({ rows, marks, from, market, protocol: frozen, model: protocol });
    console.log(JSON.stringify({
      usd: replay(usdFrom, unfettered(usdRows), usdRows),
      cathayUncapped: replay(cathayFrom, unfettered(cathay.rows), cathay.nav),
      southernAnnounced: replay(terms[0].from, southern.rows, nav),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms), frozen: digest(frozen) }
    }, null, 2));
  } else if (forwardGateAudit || cashCarry) {
    const frozen = require("../research-protocols/qdii-southern-pullback-forward-v1.json");
    const { implementationDigest } = require("./study-qdii-southern-pullback-forward");
    if (frozen.implementationSha256 !== implementationDigest() || frozen.parentProtocolSha256 !== digest(protocol)) {
      throw new Error("Historical grade needs the exact frozen pullback implementation and funding model");
    }
    const study = cashCarry ? auditPullbackCarry : auditPullbackGateHistory;
    const treasuryRates = cashCarry ? parseDgs3moCsv(readFileSync(extra[1], "utf8")) : null;
    const replay = (from, rows, rateProxy) => study({ rows, from, market, treasuryRates: rateProxy, protocol: frozen, model: protocol });
    const cathayScenario = cashCarry ? 2000 : 20000;
    const cathayLimited = configureCapacity(cathay.rows.map((row) => ({ ...row, grossCents: cathayScenario })), protocol, "announced");
    console.log(JSON.stringify({ scope: cashCarry ? "historical_cash_carry_no_changes_to_frozen_trials" : "frozen_gate_historical_replay_never_prospective",
      usd: replay(usdFrom, usdRows, treasuryRates), cathayUncapped: replay(cathayFrom, cathayUncappedRows),
      [cashCarry ? "cathaySyntheticCny20" : "cathaySyntheticCny200"]: replay(cathayFrom, cathayLimited),
      southernAnnounced: replay(terms[0].from, southernRows),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw),
        terms: digest(terms), frozen: digest(frozen), ...(cashCarry ? { cashRates: digest(treasuryRates) } : {}) } }, null, 2));
  } else {
    console.log(JSON.stringify({
      usd: run(usdFrom, usdRows),
      cathayUncapped: run(cathayFrom, cathayUncappedRows),
      southernAnnounced: run(terms[0].from, southernRows),
      usdOnSouthernExecutionDays: run(terms[0].from, southernRows.map((row) => ({ ...row, nav: ndxByDate.get(row.date) }))),
      ...(attribution ? { attribution: buildPullbackAttribution({ market, rows: southernRows, gross, rates, from: terms[0].from }) } : {}),
      ...(calendarAudit ? { calendarAudit: auditPullbackCalendar({ market, rows: southernRows, from: terms[0].from, through: "2026-11-20" }) } : {}),
      ...(capacityAudit ? { capacityAudit: auditPullbackCapacity({ market, rows: southernRows, from: terms[0].from }) } : {}),
      sourceSha256: { market: digest(market), cathay: digest(cathayRaw), southern: digest(southernRaw), terms: digest(terms),
        ...(attribution ? { gross: digest(gross), fx: digest(rates) } : {}) }
    }, null, 2));
  }
} catch (error) {
  console.error("Pullback ladder replay failed:", error.message);
  process.exitCode = 1;
}
