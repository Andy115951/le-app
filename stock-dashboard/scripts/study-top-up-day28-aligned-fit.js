const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseFredCompositeCsv } = require("../lib/top-up-composite-relative");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const { parseFredSoxCsv } = require("../lib/top-up-sox-relative");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows } = require("../lib/qdii-southern-terms-replay");
const { auditSharedCutoffBound } = require("../lib/top-up-shared-cutoff-bound");
const { auditAlignedDay28, auditDay28CapacityTransfer, auditDay28CompositeTransfer,
  auditDay28NeighborTransfer, auditDay28DirectionTransfer, auditDay28VolatilityScale, auditDay28ActionableTransfer,
  auditDay28TreasuryCurve,
  auditDay28ActionableAnnual, auditDay28ActionableCapTransfer, auditDay28StaleActionableTransfer,
  auditDay28ActionableYearTransfer, auditDay28ActionableNavGapTransfer,
  auditDay28ActionableSplitTransfer, auditDay28ActionableSoxTransfer,
  auditDay28ActionablePaydayTransfer, auditDay28ActionableFundGateTransfer,
  auditDay28RobustCutoffOracle, auditDay28PairedAccessTransfer,
  quotaSpecificTransferReports } = require("../lib/top-up-day28-aligned-fit");
const { parseRealYieldCsv } = require("../lib/top-up-real-yield-change");
const { ARCHIVES: TREASURY_ARCHIVES, parseTreasuryParCurves } = require("../lib/top-up-treasury-curve-five-day");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));

try {
  const [marketPath, cathayPath, guangfaPath, southernPath, ...extra] = process.argv.slice(2);
  const usage = "Usage: study:top-up-day28-aligned-fit -- NASDAQ100.csv CATHAY_NAV.json GUANGFA_NAV.json SOUTHERN_NAV.json " +
    "[--blend] [--downside-share] [--checkpoints] [--sparse-consensus] [--sparse-transfer] [--real-yield DFII10.csv] " +
    "[--huber] [--volatility-scaled-wait [--volatility-scale-attribution]] [--yield-curve-five-day TREASURY_CSV_DIR] " +
    "[--capacity-labels] [--capacity-transfer DACHENG_NAV.json] " +
    "[--composite NASDAQCOM.csv [--composite-agreement [--duration-rank]] [--mixed-access]] [--neighbor-labels] [--direction-payoffs] " +
    "[--actionable-payoffs [--actionable-annual] [--actionable-net [--actionable-caps] [--actionable-units] " +
    "[--stale-actionable [--stale-agreement]] [--actionable-year-agreement] [--actionable-nav-gap] " +
    "[--actionable-nav-fx DEXCHUS.csv] [--actionable-splits [--actionable-match]] [--actionable-sox NASDAQSOX.csv] " +
    "[--actionable-paydays [--actionable-payday-pool]] [--actionable-fund-gate [--actionable-all-cutoffs [--actionable-cutoff-friction]]] " +
    "[--actionable-cutoff-oracle] [--actionable-paired-access [--actionable-access-attribution] " +
    "[--actionable-month-gate [--actionable-hold-recheck]]] " +
    "[--actionable-common-cutoff-bound [--actionable-access-routing] [--actionable-cutoff-regret [--actionable-regret-budget]] " +
    "[--actionable-transfer-attribution] [--actionable-quota-guard] " +
    "[--actionable-quota-training [--actionable-quota-redecision [--actionable-quota-paths]]] " +
    "[--actionable-rolling-cutoffs] [--actionable-online-cutoffs] [--actionable-fee-envelope] [--actionable-miss-envelope] " +
    "[--actionable-arrival-vote]]]]";
  const soxFlag = extra.indexOf("--actionable-sox");
  const soxPath = soxFlag === -1 ? null : extra[soxFlag + 1];
  if (soxFlag !== -1 && (!soxPath || soxPath.startsWith("--"))) throw new Error(usage);
  if (soxFlag !== -1) extra.splice(soxFlag, 2);
  const navFxFlag = extra.indexOf("--actionable-nav-fx");
  const navFxPath = navFxFlag === -1 ? null : extra[navFxFlag + 1];
  if (navFxFlag !== -1 && (!navFxPath || navFxPath.startsWith("--"))) throw new Error(usage);
  if (navFxFlag !== -1) extra.splice(navFxFlag, 2);
  const compositeFlag = extra.indexOf("--composite");
  const compositePath = compositeFlag === -1 ? null : extra[compositeFlag + 1];
  if (compositeFlag !== -1 && (!compositePath || compositePath.startsWith("--"))) throw new Error(usage);
  if (compositeFlag !== -1) extra.splice(compositeFlag, 2);
  const transferFlag = extra.indexOf("--capacity-transfer");
  const transferPath = transferFlag === -1 ? null : extra[transferFlag + 1];
  if (transferFlag !== -1 && (!transferPath || transferPath.startsWith("--"))) throw new Error(usage);
  if (transferFlag !== -1) extra.splice(transferFlag, 2);
  const yieldFlag = extra.indexOf("--real-yield");
  const yieldPath = yieldFlag === -1 ? null : extra[yieldFlag + 1];
  if (yieldFlag !== -1 && (!yieldPath || yieldPath.startsWith("--"))) throw new Error(usage);
  if (yieldFlag !== -1) extra.splice(yieldFlag, 2);
  const curveFlag = extra.indexOf("--yield-curve-five-day");
  const curveDir = curveFlag === -1 ? null : extra[curveFlag + 1];
  if (curveFlag !== -1 && (!curveDir || curveDir.startsWith("--"))) throw new Error(usage);
  if (curveFlag !== -1) extra.splice(curveFlag, 2);
  const options = new Set(extra);
  const includeVolatilityScale = options.has("--volatility-scaled-wait");
  const includeVolatilityAttribution = options.has("--volatility-scale-attribution");
  const includeAgreement = options.has("--composite-agreement");
  const includeNeighbors = options.has("--neighbor-labels");
  const includeMixedAccess = options.has("--mixed-access");
  const includeDurationRank = options.has("--duration-rank");
  const includeDirectionPayoffs = options.has("--direction-payoffs");
  const includeActionablePayoffs = options.has("--actionable-payoffs");
  const includeActionableAnnual = options.has("--actionable-annual");
  const includeActionableNet = options.has("--actionable-net");
  const includeActionableCaps = options.has("--actionable-caps");
  const includeActionableUnits = options.has("--actionable-units");
  const includeStaleActionable = options.has("--stale-actionable");
  const includeStaleAgreement = options.has("--stale-agreement");
  const includeActionableYearAgreement = options.has("--actionable-year-agreement");
  const includeActionableNavGap = options.has("--actionable-nav-gap");
  const includeActionableSplits = options.has("--actionable-splits");
  const includeActionableMatch = options.has("--actionable-match");
  const includeActionablePaydays = options.has("--actionable-paydays");
  const includeActionablePooling = options.has("--actionable-payday-pool");
  const includeActionableFundGate = options.has("--actionable-fund-gate");
  const includeFullCutoff = options.has("--actionable-all-cutoffs");
  const includeCutoffFriction = options.has("--actionable-cutoff-friction");
  const includeCutoffOracle = options.has("--actionable-cutoff-oracle");
  const includePairedAccess = options.has("--actionable-paired-access");
  const includeCutoffAttribution = options.has("--actionable-access-attribution");
  const includeMonthGate = options.has("--actionable-month-gate");
  const includeHoldRecheck = options.has("--actionable-hold-recheck");
  const includeCommonCutoffBound = options.has("--actionable-common-cutoff-bound");
  const includeAccessRouting = options.has("--actionable-access-routing");
  const includeCutoffRegret = options.has("--actionable-cutoff-regret");
  const includeRegretBudget = options.has("--actionable-regret-budget");
  const includeTransferAttribution = options.has("--actionable-transfer-attribution");
  const includeQuotaGuard = options.has("--actionable-quota-guard");
  const includeQuotaTraining = options.has("--actionable-quota-training");
  const includeQuotaRedecision = options.has("--actionable-quota-redecision");
  const includeQuotaPaths = options.has("--actionable-quota-paths");
  const includeRollingCutoffs = options.has("--actionable-rolling-cutoffs");
  const includeOnlineCutoffs = options.has("--actionable-online-cutoffs");
  const includeFeeEnvelope = options.has("--actionable-fee-envelope");
  const includeMissEnvelope = options.has("--actionable-miss-envelope");
  const includeArrivalVote = options.has("--actionable-arrival-vote");
  if (!marketPath || !cathayPath || !guangfaPath || !southernPath || options.size !== extra.length ||
      (includeVolatilityAttribution && (!includeVolatilityScale || !transferPath)) ||
      ((includeAgreement || includeMixedAccess) && !compositePath) ||
      (includeDurationRank && !includeAgreement) ||
      ((includeActionableAnnual || includeActionableNet) && !includeActionablePayoffs) ||
      ((includeActionableCaps || includeActionableUnits || includeStaleActionable || includeActionableYearAgreement ||
        includeActionableNavGap || navFxPath || includeActionableSplits || soxPath || includeActionablePaydays ||
        includeActionableFundGate || includeCutoffOracle || includePairedAccess) && !includeActionableNet) ||
      (includeStaleAgreement && !includeStaleActionable) ||
      (includeActionableMatch && !includeActionableSplits) ||
      (includeActionablePooling && !includeActionablePaydays) ||
      (includeFullCutoff && !includeActionableFundGate) ||
      (includeCutoffFriction && !includeFullCutoff) ||
      ((includeCutoffAttribution || includeMonthGate) && !includePairedAccess) ||
      (includeHoldRecheck && !includeMonthGate) ||
      (includeCommonCutoffBound && (!includeHoldRecheck || !transferPath)) ||
      ((includeAccessRouting || includeCutoffRegret || includeRollingCutoffs || includeOnlineCutoffs || includeFeeEnvelope ||
        includeMissEnvelope || includeArrivalVote) &&
        !includeCommonCutoffBound) ||
      (includeRegretBudget && !includeCutoffRegret) ||
      ((includeTransferAttribution || includeQuotaGuard) && (!includeRegretBudget || !includeAccessRouting)) ||
      (includeQuotaTraining && !includeRegretBudget) ||
      (includeQuotaRedecision && (!includeQuotaTraining || !soxPath)) ||
      (includeQuotaPaths && !includeQuotaRedecision) ||
      extra.some((flag) => !["--blend", "--downside-share", "--checkpoints", "--sparse-consensus", "--sparse-transfer", "--huber",
        "--volatility-scaled-wait", "--volatility-scale-attribution",
        "--capacity-labels", "--composite-agreement", "--neighbor-labels", "--mixed-access", "--duration-rank",
        "--direction-payoffs", "--actionable-payoffs", "--actionable-annual", "--actionable-net", "--actionable-caps",
        "--actionable-units", "--stale-actionable", "--stale-agreement", "--actionable-year-agreement",
        "--actionable-nav-gap", "--actionable-splits", "--actionable-match", "--actionable-paydays",
        "--actionable-payday-pool", "--actionable-fund-gate", "--actionable-all-cutoffs", "--actionable-cutoff-friction",
        "--actionable-cutoff-oracle", "--actionable-paired-access", "--actionable-access-attribution",
        "--actionable-month-gate", "--actionable-hold-recheck", "--actionable-common-cutoff-bound",
        "--actionable-access-routing", "--actionable-cutoff-regret", "--actionable-regret-budget",
        "--actionable-transfer-attribution", "--actionable-quota-guard", "--actionable-quota-training",
        "--actionable-quota-redecision", "--actionable-quota-paths", "--actionable-rolling-cutoffs",
        "--actionable-online-cutoffs", "--actionable-fee-envelope", "--actionable-miss-envelope",
        "--actionable-arrival-vote"].includes(flag))) {
    throw new Error(usage);
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date <= ANCHOR.date && date !== "2019-04-19");
  const [cathay, guangfa] = [cathayPath, guangfaPath].map((path) =>
    prepareAlertProxy({ history: JSON.parse(read(path)), market, from: "2013-01-01", through: "2023-08-31" }));
  const dacheng = transferPath ? prepareAlertProxy({ history: JSON.parse(read(transferPath)), market,
    from: "2020-01-01", through: "2023-08-31" }) : null;
  const overlappingNavs = includeVolatilityAttribution ? Object.fromEntries([
    ["cathay", cathayPath], ["guangfa", guangfaPath], ["dacheng", transferPath]
  ].map(([fund, path]) => [fund, prepareQdiiNavBasis(JSON.parse(read(path))).series])) : null;
  const raw = extractSouthernNav(JSON.parse(read(southernPath))).filter(({ date }) => date <= ANCHOR.date);
  if (raw.at(-1)?.date !== ANCHOR.date || raw.at(-1).unitNav !== ANCHOR.unitNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("Reconcile Southern I NAV before scoring the historical queue");
  }
  const nav = raw.map(({ date, unitNav: value }) => ({ date, nav: value }));
  const realYield = yieldPath ? parseRealYieldCsv(read(yieldPath)).filter(({ date }) => date <= ANCHOR.date) : null;
  const treasuryCurve = curveDir ? parseTreasuryParCurves(TREASURY_ARCHIVES.map((key) =>
    read(join(curveDir, `par-${key}.csv`))), ANCHOR.date) : null;
  const composite = compositePath ? parseFredCompositeCsv(read(compositePath)).filter(({ date }) => date <= ANCHOR.date) : null;
  const navFx = navFxPath ? parseDexchusCsv(read(navFxPath)).filter(({ date }) => date <= ANCHOR.date) : null;
  const sox = soxPath ? parseFredSoxCsv(read(soxPath)).filter(({ date }) => date <= ANCHOR.date) : null;
  const { rows } = continuousReplayRows(terms, protocol, market, nav);
  const transfer = dacheng ? { market, cathay: cathay.rows, guangfa: guangfa.rows, dacheng: dacheng.rows, protocol } : null;
  const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const report = { ...auditAlignedDay28({ market, cathay: cathay.rows, guangfa: guangfa.rows, rows, protocol,
    includeBlend: options.has("--blend"), includeDownside: options.has("--downside-share"),
    includeCheckpoints: options.has("--checkpoints"), includeSparseConsensus: options.has("--sparse-consensus"),
    includeSparseTransfer: options.has("--sparse-transfer"), includeHuber: options.has("--huber"),
    includeCapacityLabels: options.has("--capacity-labels"), realYield, composite, includeAgreement, includeNeighbors, includeMixedAccess,
    includeDurationRank, includeDirectionPayoffs, includeActionablePayoffs, includeActionableNet, includeActionableCaps,
    includeActionableUnits, includeStaleActionable, includeStaleAgreement, includeActionableYearAgreement,
    includeActionableNavGap, navFx, includeActionableSplits, includeActionableMatch, sox, includeActionablePaydays,
    includeActionablePooling, includeActionableFundGate, includeFullCutoff, includeCutoffFriction, includePairedAccess,
    includeCutoffAttribution, includeMonthGate, includeHoldRecheck }),
    ...(includeVolatilityScale ? { volatilityScaledWait: auditDay28VolatilityScale({
      market, cathay: cathay.rows, guangfa: guangfa.rows, dacheng: dacheng?.rows, rows, protocol, overlappingNavs }) } : {}),
    ...(treasuryCurve ? { treasuryCurveFiveDay: auditDay28TreasuryCurve({
      market, cathay: cathay.rows, guangfa: guangfa.rows, dacheng: dacheng?.rows, rows, protocol, treasuryCurve }) } : {}),
    ...(transfer ? { capacityTransfer: auditDay28CapacityTransfer(transfer) } : {}),
    ...(transfer && composite ? { compositeTransfer: auditDay28CompositeTransfer({ ...transfer, composite,
      includeAgreement, includeDurationRank }) } : {}),
    ...(transfer && includeNeighbors ? { neighborTransfer: auditDay28NeighborTransfer(transfer) } : {}),
    ...(transfer && includeDirectionPayoffs ? { directionTransfer: auditDay28DirectionTransfer(transfer) } : {}),
    ...(transfer && includeActionablePayoffs ? { actionableTransfer: auditDay28ActionableTransfer(transfer) } : {}),
    ...(transfer && includeActionableNet ? { actionableNetTransfer: auditDay28ActionableTransfer({ ...transfer,
      netTraining: true }) } : {}),
    ...(transfer && includeActionableCaps ? { actionableCapTransfer: auditDay28ActionableCapTransfer(transfer) } : {}),
    ...(transfer && includeActionableUnits ? { actionableUnitsTransfer: auditDay28ActionableTransfer({ ...transfer,
      netTraining: true, unitTraining: true }) } : {}),
    ...(transfer && includeStaleActionable ? { staleActionableTransfer: auditDay28StaleActionableTransfer({ ...transfer,
      includeStaleAgreement }) } : {}),
    ...(transfer && includeActionableYearAgreement ? { actionableYearTransfer: auditDay28ActionableYearTransfer(transfer) } : {}),
    ...(transfer && includeActionableSplits ? { actionableSplitTransfer: auditDay28ActionableSplitTransfer({ ...transfer,
      includeActionableMatch }) } : {}),
    ...(transfer && sox ? { actionableSoxTransfer: auditDay28ActionableSoxTransfer({ ...transfer, sox }) } : {}),
    ...(transfer && includeActionablePaydays ? { actionablePaydayTransfer: auditDay28ActionablePaydayTransfer({ ...transfer,
      includeActionablePooling }) } : {}),
    ...(transfer && includeActionableFundGate ? { actionableFundGateTransfer: auditDay28ActionableFundGateTransfer({ ...transfer,
      includeFullCutoff, includeCutoffFriction }) } : {}),
    ...(includeCutoffOracle ? { actionableCutoffOracle: auditDay28RobustCutoffOracle({ rows, protocol, transfer }) } : {}),
    ...(transfer && includePairedAccess ? { actionablePairedAccessTransfer: auditDay28PairedAccessTransfer({ ...transfer,
      includeCutoffAttribution, includeMonthGate, includeHoldRecheck }) } : {}),
    ...(includeActionableNavGap ? { actionableNavGapTransfer: auditDay28ActionableNavGapTransfer({ market,
      cathay: cathay.rows, guangfa: guangfa.rows, protocol }) } : {}),
    ...(navFx ? { actionableNavFxTransfer: auditDay28ActionableNavGapTransfer({ market, cathay: cathay.rows,
      guangfa: guangfa.rows, protocol, navFx }) } : {}),
    ...(includeActionableAnnual ? { actionableAnnual: auditDay28ActionableAnnual({ market, cathay: cathay.rows,
      guangfa: guangfa.rows, protocol }) } : {}),
    ...(includeActionableAnnual && includeActionableNet ? { actionableNetAnnual: auditDay28ActionableAnnual({ market,
      cathay: cathay.rows, guangfa: guangfa.rows, protocol, netTraining: true }) } : {}),
    ...(includeActionableAnnual && includeActionableUnits ? { actionableUnitsAnnual: auditDay28ActionableAnnual({ market,
      cathay: cathay.rows, guangfa: guangfa.rows, protocol, netTraining: true, unitTraining: true }) } : {}),
    sourceSha256: { market: digest(market), cathay: digest(cathay.nav), guangfa: digest(guangfa.nav), nav: digest(nav),
      model: digest(protocol), terms: digest(terms), ...(realYield ? { realYield: digest(realYield) } : {}),
      ...(treasuryCurve ? { treasuryCurve: digest(treasuryCurve) } : {}),
      ...(composite ? { composite: digest(composite) } : {}),
      ...(navFx ? { navFx: digest(navFx) } : {}),
      ...(sox ? { sox: digest(sox) } : {}),
      ...(overlappingNavs ? { overlapNavs: Object.fromEntries(Object.entries(overlappingNavs)
        .map(([fund, values]) => [fund, digest(values.filter(({ date }) => date >= rows[0].date && date <= rows.at(-1).date))])) } : {}),
      ...(dacheng ? { dacheng: digest(dacheng.nav) } : {}) } };
  if (includeCommonCutoffBound) report.actionableCommonCutoffBound = auditSharedCutoffBound({ report, rows, protocol, transfer,
    includeAccessRouting, includeCutoffRegret, includeRegretBudget, includeTransferAttribution, includeQuotaGuard, includeQuotaTraining,
    includeQuotaPaths, includeRollingCutoffs, includeOnlineCutoffs, includeFeeEnvelope, includeMissEnvelope, includeArrivalVote,
    quotaTransferReports: includeQuotaRedecision ? quotaSpecificTransferReports(report, { ...transfer, sox },
      { includeStaleAgreement, includeMonthGate, includeHoldRecheck }) : null });
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Day-28 funding-frequency fit failed:", error.message);
  process.exitCode = 1;
}
