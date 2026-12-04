const { solveConvexCeiling } = require("./top-up-joint-convex");

const LOT = 80000, OFFSETS = [0, 1], TWO_FUNDS = ["cathay", "guangfa"], THREE_FUNDS = [...TWO_FUNDS, "dacheng"];
const VARIANTS = ["arrival", "frozen", "updated"];
const LABELS = { gross: ["actionablePayoffs", "actionableTransfer", "actionableAnnual"],
  net: ["actionableNet", "actionableNetTransfer", "actionableNetAnnual"],
  units: ["actionableUnits", "actionableUnitsTransfer", "actionableUnitsAnnual"] };
const EPS = 1e-8;

function requireMatchedScenario(baseline, contender) {
  const a = baseline?.months, b = contender?.months;
  if (!a?.length || !b || a.length !== b.length || a.some((month, i) => month !== b[i]) ||
      !baseline.mark || baseline.mark !== contender.mark) {
    throw new Error("Rule results must have identical funding months and a common mark inside each scenario");
  }
}

function scenario(panel, id, expectedMonths, get, capMatch) {
  const source = Object.fromEntries(Object.entries(LABELS).flatMap(([mode, fields]) => VARIANTS.map((variant) =>
    [`${mode}_${variant}`, get(fields, variant)])));
  source.capacity_matched = capMatch;
  const same = source.gross_arrival?.out;
  if (same?.months?.length !== expectedMonths) throw new Error("Need the complete fixed study cohort");
  const edges = { earliest: 0 }, cancelOne = { earliest: 0 };
  for (const [key, value] of Object.entries(source)) {
    requireMatchedScenario(same, value?.out);
    const result = value?.price;
    const actual = result?.netAt10BpsPercent;
    const stressed = value?.waits?.length === 0 ? actual : result?.netAt10BpsWithoutBestWaitPercent;
    if (!Number.isFinite(actual) || !Number.isFinite(stressed) || !Array.isArray(value?.waits)) {
      throw new Error("Every rule must have matched principal and one-wait stress results");
    }
    edges[key] = actual;
    cancelOne[key] = stressed;
  }
  return { panel, id, months: same.months.length, mark: same.mark, edges, cancelOne };
}

function quoteNotice(out, offset, variant) {
  const rule = out?.byMissedCutoff?.[offset]?.[variant];
  return { out, price: rule?.byLot?.[LOT], waits: rule?.waits };
}

function quoteTransfer(out, offset, fund) {
  const rule = out?.byMissedCutoff?.[offset];
  if (out?.lotCents !== LOT) throw new Error("Only matched CNY 800 transfer lanes are comparable");
  return { out, price: rule?.funds?.[fund], waits: rule?.waits };
}

function buildActionableBoundLanes(report) {
  const windows = [["2013-01-01", "2019-12-31"], ["2015-01-01", "2023-08-31"]];
  if (report?.fits?.length !== windows.length || windows.some(([from, through], i) =>
    report.fits[i]?.training?.from !== from || report.fits[i]?.training?.through !== through)) {
    throw new Error("Both prescribed Southern training vintages are required");
  }
  const southern = report.fits.flatMap((fit) => OFFSETS.map((offset) => scenario("southern",
    `southern:${fit.training.from}:${offset}`, 30,
    (fields, variant) => quoteNotice(fit[fields[0]]?.[LOT]?.southernFull, offset, variant),
    quoteNotice(fit.actionableCaps?.southernFull, offset, "matchedCap"))));
  const transfer = THREE_FUNDS.flatMap((fund) => OFFSETS.map((offset) => scenario("transfer", `transfer:${fund}:${offset}`, 42,
    (fields, variant) => quoteTransfer(report[fields[1]]?.[variant], offset, fund),
    quoteTransfer(report.actionableCapTransfer?.byCap?.[20000]?.matchedCap, offset, fund))));
  const annual = Array.from({ length: 5 }, (_, i) => 2018 + i).flatMap((year) => {
    const quote = (field, fund, offset, variant) => {
      const data = report[field], epoch = data?.epochs?.[year - 2018];
      if (data?.lotCents !== LOT || data?.epochs?.length !== 5 || epoch?.year !== year) {
        throw new Error("All five prescribed annual lanes are required");
      }
      return quoteNotice(epoch.results?.[fund], offset, variant);
    };
    return TWO_FUNDS.flatMap((fund) => OFFSETS.map((offset) => scenario("annual", `annual:${year}:${fund}:${offset}`, 10,
      (fields, variant) => quote(fields[2], fund, offset, variant), quote("actionableNetAnnual", fund, offset, "frozen"))));
  });
  return [...southern, ...transfer, ...annual];
}

function certifyActionableLanes(lanes, field) {
  const keys = Object.keys(lanes[0]?.[field] ?? {});
  const matrix = Object.fromEntries(keys.map((key) => [key, lanes.map((row) => row[field][key])]));
  const { scenarioWeights, ...result } = solveConvexCeiling(matrix);
  return { cases: lanes.length, ...result, certificate: scenarioWeights.flatMap((weight, i) =>
    weight > 0 ? [{ id: lanes[i].id, weight }] : []) };
}

function auditActionableFamilyBound(report) {
  const lanes = buildActionableBoundLanes(report);
  const solve = (field) => {
    const informative = lanes.filter((row) => Object.values(row[field]).some((edge) => Math.abs(edge) > EPS));
    return { combined: certifyActionableLanes(lanes, field),
      excludingAllTies: informative.length ? certifyActionableLanes(informative, field) : null,
      excludedAllTieCases: lanes.length - informative.length,
      byPanel: Object.fromEntries(["southern", "transfer", "annual"].map((panel) =>
        [panel, certifyActionableLanes(lanes.filter((row) => row.panel === panel), field)])) };
  };
  return { scope: "hindsight_bound_for_randomizing_whole_rules_not_subdividing_cash", lotCents: LOT,
    candidates: Object.keys(lanes[0].edges), cases: lanes, base: solve("edges"), stress: solve("cancelOne") };
}

module.exports = { auditActionableFamilyBound, buildActionableBoundLanes, certifyActionableLanes, requireMatchedScenario };
