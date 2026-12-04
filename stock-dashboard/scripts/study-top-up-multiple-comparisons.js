const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { auditMultipleComparisons } = require("../lib/top-up-multiple-comparisons");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows } = require("../lib/qdii-southern-terms-replay");

try {
  const [marketPath, cathayPath, guangfaPath, ...extra] = process.argv.slice(2);
  const costsIndex = extra.indexOf("--omission-costs"), includeOmissionCosts = costsIndex >= 0;
  if (includeOmissionCosts) extra.splice(costsIndex, 1);
  const slipIndex = extra.indexOf("--release-slip"), includeReleaseSlip = slipIndex >= 0;
  if (includeReleaseSlip) extra.splice(slipIndex, 1);
  const exchangeIndex = extra.indexOf("--wait-exchange"), includeWaitExchange = exchangeIndex >= 0;
  if (includeWaitExchange) extra.splice(exchangeIndex, 1);
  const variableIndex = extra.indexOf("--variable-receipts"), includeVariableReceipts = variableIndex >= 0;
  if (includeVariableReceipts) extra.splice(variableIndex, 1);
  const touchIndex = extra.indexOf("--touch-cost"), includeTouchCost = touchIndex >= 0;
  if (includeTouchCost) extra.splice(touchIndex, 1);
  const gateIndex = extra.indexOf("--queue-gate"), includeQueueGate = gateIndex >= 0;
  if (includeQueueGate) extra.splice(gateIndex, 1);
  const ceilingIndex = extra.indexOf("--same-visit-ceiling"), includeSameVisitCeiling = ceilingIndex >= 0;
  if (includeSameVisitCeiling) extra.splice(ceilingIndex, 1);
  const visitIndex = extra.indexOf("--one-extra-visit"), includeOneExtraVisit = visitIndex >= 0;
  if (includeOneExtraVisit) extra.splice(visitIndex, 1);
  const annualIndex = extra.indexOf("--annual-visit-test"), includeAnnualVisit = annualIndex >= 0;
  if (includeAnnualVisit) extra.splice(annualIndex, 1);
  const releaseIndex = extra.indexOf("--annual-tail-release"), compareTailReleases = releaseIndex >= 0;
  if (compareTailReleases) extra.splice(releaseIndex, 1);
  const reservationIndex = extra.indexOf("--annual-reservation"), includeAnnualReservation = reservationIndex >= 0;
  if (includeAnnualReservation) extra.splice(reservationIndex, 1);
  const choiceIndex = extra.indexOf("--annual-choice-ceiling"), includeAnnualChoiceCeiling = choiceIndex >= 0;
  if (includeAnnualChoiceCeiling) extra.splice(choiceIndex, 1);
  const sensitivityIndex = extra.indexOf("--annual-cutoff-sensitivity"), includeAnnualCutoffSensitivity = sensitivityIndex >= 0;
  if (includeAnnualCutoffSensitivity) extra.splice(sensitivityIndex, 1);
  const monthIndex = extra.indexOf("--annual-month-selection"), includeAnnualMonthRules = monthIndex >= 0;
  if (includeAnnualMonthRules) extra.splice(monthIndex, 1);
  const phaseIndex = extra.indexOf("--annual-payday-transfer"), includeAnnualPaydayTransfer = phaseIndex >= 0;
  if (includeAnnualPaydayTransfer) extra.splice(phaseIndex, 1);
  const phaseCeilingIndex = extra.indexOf("--annual-phase-ceiling"), includeAnnualPhaseCeiling = phaseCeilingIndex >= 0;
  if (includeAnnualPhaseCeiling) extra.splice(phaseCeilingIndex, 1);
  const annualSizingIndex = extra.indexOf("--annual-reserve-sizing"), includeAnnualReserveSizing = annualSizingIndex >= 0;
  if (includeAnnualReserveSizing) extra.splice(annualSizingIndex, 1);
  const visitBudgetIndex = extra.indexOf("--annual-visit-budget-transfer"), includeAnnualVisitBudget = visitBudgetIndex >= 0;
  if (includeAnnualVisitBudget) extra.splice(visitBudgetIndex, 1);
  const twoQuarterIndex = extra.indexOf("--annual-two-quarter-waits"), includeAnnualTwoQuarterWaits = twoQuarterIndex >= 0;
  if (includeAnnualTwoQuarterWaits) extra.splice(twoQuarterIndex, 1);
  const holdoutIndex = extra.indexOf("--annual-visit-holdout");
  const holdoutPath = holdoutIndex === -1 ? null : extra[holdoutIndex + 1];
  if (holdoutIndex !== -1) extra.splice(holdoutIndex, 2);
  const southernPath = extra.length === 2 && extra[0] === "--southern-transfer" && !extra[1].startsWith("--") ? extra[1] : null;
  if (!marketPath || !cathayPath || !guangfaPath || (includeOneExtraVisit && !includeSameVisitCeiling) ||
      ((compareTailReleases || includeAnnualReservation || includeAnnualChoiceCeiling || includeAnnualCutoffSensitivity) && !includeAnnualVisit) ||
      (includeAnnualMonthRules && holdoutIndex === -1) ||
      (includeAnnualPaydayTransfer && !includeAnnualMonthRules) ||
      (includeAnnualPhaseCeiling && !includeAnnualPaydayTransfer) ||
      (includeAnnualReserveSizing && !includeAnnualPhaseCeiling) ||
      ((includeAnnualVisitBudget || includeAnnualTwoQuarterWaits) && !includeAnnualPaydayTransfer) ||
      (holdoutIndex !== -1 && (!holdoutPath || holdoutPath.startsWith("--") || !includeAnnualVisit)) ||
      ((extra.length || includeReleaseSlip || includeWaitExchange || includeVariableReceipts || includeTouchCost ||
        includeQueueGate || includeSameVisitCeiling || includeAnnualVisit) && !southernPath)) {
    throw new Error("Usage: study:top-up-multiple-comparisons -- NASDAQ100.csv CATHAY_NAV.json GUANGFA_NAV.json [--omission-costs] " +
      "[--southern-transfer SOUTHERN_NAV.json [--release-slip] [--wait-exchange] [--variable-receipts] [--touch-cost] " +
      "[--queue-gate] [--same-visit-ceiling [--one-extra-visit]] [--annual-visit-test [--annual-tail-release] [--annual-reservation] " +
      "[--annual-choice-ceiling] [--annual-cutoff-sensitivity] [--annual-visit-holdout DACHENG_NAV.json " +
      "[--annual-month-selection [--annual-payday-transfer [--annual-visit-budget-transfer] [--annual-two-quarter-waits] " +
      "[--annual-phase-ceiling [--annual-reserve-sizing]]]]]]]");
  }
  const from = "2013-01-01", through = "2026-09-10";
  const read = (path) => readFileSync(path, "utf8");
  const all = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date !== "2019-04-19");
  const market = all.filter(({ date }) => date <= through);
  const [cathay, guangfa] = [cathayPath, guangfaPath].map((path) =>
    prepareAlertProxy({ history: JSON.parse(read(path)), market, from, through }));
  const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  let southern, southernSources, annualVisitEarlierHoldout, annualTraining, dachengRows;
  if (southernPath) {
    const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
    const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
    const raw = extractSouthernNav(JSON.parse(read(southernPath))).filter(({ date }) => date <= ANCHOR.date);
    if (raw.at(-1)?.date !== ANCHOR.date || raw.at(-1).unitNav !== ANCHOR.unitNav ||
        raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 0.00001)) {
      throw new Error("Reconcile Southern I NAV before the transfer");
    }
    const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
    const closes = all.filter(({ date }) => date <= ANCHOR.date);
    const annualVisitSignals = includeAnnualVisit ? {
      ...require("../lib/top-up-day28-aligned-fit").prepareAnnualVisitSignals({
        market: closes, cathay: cathay.rows, guangfa: guangfa.rows, includeAnnualReservation, includeAnnualMonthRules
      }),
      compareTailReleases, includeAnnualChoiceCeiling, includeAnnualCutoffSensitivity
    } : null;
    southern = { protocol, market: closes, rows: continuousReplayRows(terms, protocol, closes, nav).rows,
      includeReleaseSlip, includeWaitExchange, includeVariableReceipts, includeTouchCost, includeQueueGate, includeSameVisitCeiling,
      includeOneExtraVisit, annualVisitSignals };
    southernSources = { southernNav: digest(nav), southernIndex: digest(closes), southernTerms: digest(terms), southernProtocol: digest(protocol) };
    if (holdoutPath) {
      const dacheng = prepareAlertProxy({ history: JSON.parse(read(holdoutPath)), market: closes,
        from: "2020-01-01", through: "2023-08-31" });
      dachengRows = dacheng.rows;
      const { auditEarlierAnnualVisits, annualMonthTraining } = require("../lib/top-up-annual-visit-holdout");
      annualVisitEarlierHoldout = auditEarlierAnnualVisits({
        market: closes, cathay: cathay.rows, guangfa: guangfa.rows, dacheng: dacheng.rows, protocol, signals: annualVisitSignals
      });
      if (includeAnnualMonthRules) annualTraining = annualMonthTraining({
        market: closes, cathay: cathay.rows, guangfa: guangfa.rows, protocol,
        from: annualVisitSignals.metadata.from, through: annualVisitSignals.metadata.through
      });
      southernSources.annualVisitHoldoutDacheng = digest(dacheng.nav);
    }
  }
  const report = auditMultipleComparisons({ market, cathay: cathay.rows, guangfa: guangfa.rows, includeOmissionCosts, southern });
  const monthSelection = annualTraining && require("../lib/top-up-annual-month-selection").annualMonthSelectionReport(
    annualTraining, annualVisitEarlierHoldout, report.southernTransfer.reliabilityBySettledYear);
  const paydayTransfer = includeAnnualPaydayTransfer && require("../lib/top-up-annual-payday-transfer").auditAnnualPaydayTransfer({
    rows: southern.rows, protocol: southern.protocol, market: southern.market, cathay: cathay.rows, guangfa: guangfa.rows,
    dacheng: dachengRows, signals: { ...southern.annualVisitSignals, includeAnnualPhaseCeiling, includeAnnualReserveSizing,
      includeAnnualVisitBudget, includeAnnualTwoQuarterWaits },
    southernReference: report.southernTransfer.reliabilityBySettledYear, holdout: annualVisitEarlierHoldout
  });
  console.log(JSON.stringify({ ...report, ...(monthSelection ? { annualMonthSelection: monthSelection } : {}),
    ...(paydayTransfer ? { annualPaydayTransfer: paydayTransfer } : {}),
    ...(annualVisitEarlierHoldout ? { annualVisitEarlierHoldout } : {}),
    sourceSha256: { nasdaq100: digest(market), cathay: digest(cathay.nav), guangfa: digest(guangfa.nav), ...southernSources } }, null, 2));
} catch (error) {
  console.error("Joint ranking audit failed:", error.message);
  process.exitCode = 1;
}
