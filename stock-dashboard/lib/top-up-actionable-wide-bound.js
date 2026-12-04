const { requireMatchedScenario, certifyActionableLanes } = require("./top-up-actionable-family-bound");
const { solveConvexCeiling } = require("./top-up-joint-convex");

const LOT = 80000, EPS = 1e-8, ACCESS = [0, 1], FUNDS = ["cathay", "guangfa", "dacheng"];

function families(fit, report, transferCap) {
  const pair = (name, a, b) => [name, a?.southernFull, b];
  return [
    pair("gross", fit.actionablePayoffs?.[LOT], report.actionableTransfer),
    pair("net", fit.actionableNet?.[LOT], report.actionableNetTransfer),
    pair("units", fit.actionableUnits?.[LOT], report.actionableUnitsTransfer),
    pair("cap", fit.actionableCaps, report.actionableCapTransfer?.byCap?.[transferCap]),
    pair("direction", fit.directionPayoffs, report.directionTransfer),
    ...[25, 50, 75].map((n) => pair(`split${n}`, fit.actionableSplits?.[n], report.actionableSplitTransfer?.[n])),
    pair("stale", fit.staleActionable, report.staleActionableTransfer),
    pair("year", fit.actionableYearAgreement, report.actionableYearTransfer),
    pair("sox", fit.actionableSox, report.actionableSoxTransfer),
    pair("fundGate", fit.actionableFundGate, report.actionableFundGateTransfer),
    pair("paired", fit.actionablePairedAccess, report.actionablePairedAccessTransfer)
  ];
}

function readEdge(outcome, waits) {
  const edge = outcome?.netAt10BpsPercent;
  const stress = waits?.length === 0 ? edge : outcome?.netAt10BpsWithoutBestWaitPercent;
  if (!Array.isArray(waits) || !Number.isFinite(edge) || !Number.isFinite(stress)) {
    throw new Error("Need finite same-principal edges and a skipped-wait replay");
  }
  return { edge, stress };
}

function buildWideBoundLanes(report, includeWaits = false, transferCap = 20000) {
  const vintages = ["2019-12-31", "2023-08-31"];
  if (report?.fits?.length !== 2 || report.fits.some(({ training }, i) => training?.through !== vintages[i])) {
    throw new Error("Use both identified Southern training vintages");
  }
  const menu = {};
  for (const [name, notice, transfer] of families(report.fits[0], report, transferCap)) {
    const keys = Object.keys(notice?.byMissedCutoff?.[0] ?? {});
    if (!keys.length || keys.some((key) => !transfer?.[key]?.byMissedCutoff) ||
        Object.keys(transfer).filter((key) => transfer[key]?.byMissedCutoff).length !== keys.length) {
      throw new Error("The expanded report must contain the same complete family in both histories: " + name);
    }
    menu[name] = keys;
  }
  function collect(id, panel, baseline, from, offset, fund) {
    if (baseline?.months?.length !== (panel === "southern" ? 30 : 42)) throw new Error("Require the complete matched cohorts");
    const edges = { earliest: 0 }, cancelOne = { earliest: 0 }, waitsByRule = { earliest: [] };
    for (const [name, notice, transfer] of from) {
      if (panel === "southern" && Object.keys(notice?.byMissedCutoff?.[offset] ?? {}).length !== menu[name].length) {
        throw new Error("A Southern tested lane is missing a rule: " + name);
      }
      for (const key of menu[name]) {
        const out = panel === "southern" ? notice : transfer[key];
        requireMatchedScenario(baseline, out);
        if (panel === "transfer" && out.lotCents !== LOT) throw new Error("Do not compare different extra principal");
        const row = out.byMissedCutoff[offset];
        const waits = panel === "southern" ? row?.[key]?.waits : row?.waits;
        const { edge, stress } = readEdge(panel === "southern" ? row?.[key]?.byLot?.[LOT] : row?.funds?.[fund], waits);
        edges[`${name}:${key}`] = edge;
        cancelOne[`${name}:${key}`] = stress;
        if (includeWaits) waitsByRule[`${name}:${key}`] = waits;
      }
    }
    return { id, panel, mark: baseline.mark, months: baseline.months.length, edges, cancelOne,
      ...(includeWaits ? { waitsByRule, fundingMonths: baseline.months } : {}) };
  }
  const southern = report.fits.flatMap((fit) => ACCESS.map((offset) => collect(
    `southern:${fit.training.through}:${offset}`, "southern", fit.actionableNet?.[LOT]?.southernFull,
    families(fit, report, transferCap), offset)));
  const transfer = FUNDS.flatMap((fund) => ACCESS.map((offset) => collect(`transfer:${fund}:${offset}`, "transfer",
    report.actionableNetTransfer?.frozen, families(report.fits[0], report, transferCap), offset, fund)));
  return [...southern, ...transfer];
}

function solveActiveOnly(lanes, field, active) {
  if (!active.length) return null;
  // Shift every active column equally so the simplex must spend the full unit weight.
  const offset = Math.max(1, 1 - Math.min(...active.flatMap((key) => lanes.map((row) => row[field][key]))));
  const matrix = { earliest: lanes.map(() => 0), ...Object.fromEntries(active.map((key) =>
    [key, lanes.map((row) => offset + row[field][key])])) };
  const solved = solveConvexCeiling(matrix);
  if ((solved.weights.earliest ?? 0) > EPS) throw new Error("An active-only solution cannot allocate to earliest");
  const activeWeights = Object.fromEntries(Object.entries(solved.weights).filter(([key]) => key !== "earliest"));
  const mass = Object.values(activeWeights).reduce((sum, weight) => sum + weight, 0);
  const weights = Object.fromEntries(Object.entries(activeWeights).map(([key, value]) => [key, value / mass]));
  const values = lanes.map((row) => Object.entries(weights)
    .reduce((sum, [key, weight]) => sum + row[field][key] * weight, 0));
  const achievedPercent = Math.min(...values), upperPercent = solved.upperPercent - offset;
  if (Math.abs(achievedPercent - upperPercent) > 1e-7) throw new Error("Active-only certificate does not reconcile");
  return { achievedPercent, upperPercent, weights, certificate: solved.scenarioWeights.flatMap((weight, i) =>
    weight > 0 ? [{ id: lanes[i].id, weight }] : []) };
}

function auditWideBound(report) {
  const all = buildWideBoundLanes(report);
  const aliases = {};
  const signatures = new Map();
  for (const key of Object.keys(all[0].edges)) {
    const signature = JSON.stringify(all.flatMap((row) => [row.edges[key], row.cancelOne[key]]));
    if (signatures.has(signature)) aliases[signatures.get(signature)].push(key);
    else {
      signatures.set(signature, key);
      aliases[key] = [key];
    }
  }
  const keys = Object.keys(aliases);
  const lanes = all.map((row) => ({ ...row, ...Object.fromEntries(["edges", "cancelOne"].map((field) =>
    [field, Object.fromEntries(keys.map((key) => [key, row[field][key]]))])) }));
  const solve = (field) => {
    const active = keys.filter((key) => key !== "earliest" && lanes.some((row) => Math.abs(row[field][key]) > EPS));
    return { combined: certifyActionableLanes(lanes, field), activeOnly: solveActiveOnly(lanes, field, active), activeCount: active.length,
      byPanel: Object.fromEntries(["southern", "transfer"].map((panel) =>
        [panel, certifyActionableLanes(lanes.filter((row) => row.panel === panel), field)])) };
  };
  const base = solve("edges"), stress = solve("cancelOne");
  const southern = lanes.filter(({ panel }) => panel === "southern");
  const transfer = (training) => {
    const laneResults = southern.map(({ id, edges, cancelOne }) => {
      const at = (row) => Object.entries(training.weights).reduce((sum, [key, weight]) => sum + row[key] * weight, 0);
      return { id, edgePercent: at(edges), cancelOnePercent: at(cancelOne) };
    });
    return { chosenOnEarlierPanel: training.weights, earlierWorstPercent: training.achievedPercent, laneResults,
      southernWorstPercent: Math.min(...laneResults.map(({ edgePercent }) => edgePercent)),
      southernWorstCancelOnePercent: Math.min(...laneResults.map(({ cancelOnePercent }) => cancelOnePercent)) };
  };
  return { scope: "whole_policy_mixture_on_matched_historical_endpoints_not_an_order_split_or_prediction",
    aliases, lanes, base, stress, earlierWeightsOnSouthern: {
      normal: transfer(base.byPanel.transfer), stressed: transfer(stress.byPanel.transfer)
    } };
}

module.exports = { auditWideBound, buildWideBoundLanes, solveActiveOnly };
