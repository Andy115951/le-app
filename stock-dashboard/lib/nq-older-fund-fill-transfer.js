const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { preparePairedNextModel } = require("./top-up-review-stage-next-model");
const { withVxnRanks } = require("./top-up-review-stage-fill-vxn");
const { realizedRankAnnotator } = require("./top-up-review-stage-fill-realized");
const { evaluateHorizonChoice, sweepHorizonCosts, matchedVolatilityInputs, auditTailHorizons,
  auditTailDatePlacebo, tailActionDetails, tailVisitDetails } = require("./nq-southern-fill-forecast");
const { auditTailFeatureContrast } = require("./nq-tail-feature-contrast");
const { scoreVisitSensitivity, auditTailOperationCosts } = require("./nq-tail-operation-cost");
const { WIDTHS, SUPPORT } = require("./top-up-similar-payoffs");

const WINDOWS = [["2015-01-01", "2016-12-31"], ["2017-01-01", "2018-12-31"]];
const STRESS_WINDOWS = [["2019-01-01", "2021-12-31"], ["2022-01-01", "2023-12-31"]];
const MODEL_KEYS = ["fixedIndex", "fixedNav"], LAGS = [1, 2, 5], COSTS = [0, 10];
const SCENARIO_CAPS = [20000, 100000], PAYDAYS = [1, 14, 28];

function prepareOlderTransfer({ market, cathayNav, targetNav, observations, protocol, extend = false }) {
  const [start] = WINDOWS[0];
  const dates = new Set(market.map(({ date }) => date));
  const training = attachShortWaitSignals(cathayNav.filter(({ date }) => date < start && dates.has(date)), market);
  const windows = [...WINDOWS, ...(extend ? STRESS_WINDOWS : [])].map(([from, through]) => ({ from, through, rows: attachShortWaitSignals(
    prepareSouthernDealing({ market, nav: targetNav, from, through, protocol }).rows, market) }));
  const evaluation = windows.flatMap(({ rows }) => rows);
  const combined = [...training, ...evaluation];
  const tagged = realizedRankAnnotator(market)(withVxnRanks(combined, market, observations));
  const ranks = new Map(tagged.map((row) => [row.date, row]));
  if (ranks.size !== tagged.length) throw new Error("Older holdout must not overlap training");
  return { training, windows, evaluation, ranks };
}

function replayOlderTransfer(window, protocol, forecasts, { tailOnly, tailDatePlacebo, tailFeatureContrast, tailOperationCost }) {
  const plans = [], details = [], operationCosts = [];
  const scenarios = Object.fromEntries(SCENARIO_CAPS.map((cap) => {
    const rows = reserveModeledDca(window.rows, protocol.ordinaryCents, cap, 100)
      .map((row) => ({ ...row, grossCents: cap, headroom: row.netCapacityCents }));
    const budgets = [...new Set([protocol.budgetCents, 2 * 20000, 4 * 20000])];
    const lanes = budgets.map((budgetCents) => ({
      budgetCents,
      paydays: Object.fromEntries(PAYDAYS.map((payday) => {
        const funding = fundingDates(rows, payday).filter(({ index }) => rows[index + protocol.waitSessions]);
        if (!funding.length) throw new Error("Older holdout lacks mature modeled funding dates");
        const dates = new Set(funding.map(({ date }) => date));
        const plan = rows.slice(funding[0].index, funding.at(-1).index + protocol.waitSessions + 1).map((row, i) =>
          ({ ...row, i, deposit: dates.has(row.date), horizonZero: forecasts[0].get(row.date) }));
        const sizing = { ...protocol, budgetCents };
        const key = `${window.from}/${cap}/${payday}/${budgetCents}`;
        plans.push({ plan, protocol: sizing, key, group: window.from });
        const evaluate = tailOnly ? auditTailHorizons : evaluateHorizonChoice;
        const costs = Object.fromEntries(COSTS.map((cost) => [cost, evaluate(plan, sizing, cost,
          (row, lag) => forecasts[cost].get(row.date)?.[lag], MODEL_KEYS)]));
        if (tailFeatureContrast || tailOperationCost) {
          const detail = tailActionDetails(plan, sizing, 10,
            (row, lag) => forecasts[10].get(row.date)?.[lag], costs[10].forecast, MODEL_KEYS);
          if (tailFeatureContrast) details.push([key, detail]);
          if (tailOperationCost) operationCosts.push({ models: Object.fromEntries(Object.entries(detail.models ?? {})
            .filter(([, { edgePercent }]) => Number.isFinite(edgePercent)).map(([id, { edgePercent, choices }]) =>
              [id, { moved: choices.length, ...scoreVisitSensitivity(edgePercent, tailVisitDetails(plan, sizing, choices)) }])) });
        }
        return [payday, { fundedLots: funding.length, mark: plan.at(-1).date, costs,
          ...(tailDatePlacebo ? { datePlacebo: auditTailDatePlacebo(plan, sizing, 10,
            (row, lag) => forecasts[10].get(row.date)?.[lag], costs[10].forecast, MODEL_KEYS) } : {}) }];
      }))
    }));
    return [cap, lanes];
  }));
  return { plans, details, operationCosts, report: { from: window.from, through: window.through, scenarios,
    costBreakpoints: sweepHorizonCosts(plans, { modelKeys: MODEL_KEYS, tailOnly }) } };
}

function auditOlderFundFillTransfer(inputs) {
  const { market, protocol, tailOnly = false, tailDatePlacebo = false, tailFeatureContrast = false, tailOperationCost = false } = inputs;
  if ((tailDatePlacebo || tailFeatureContrast || tailOperationCost) && !tailOnly) throw new Error("Date attribution requires the tail-only comparison");
  if (tailOnly && (!inputs.extend || inputs.analogues)) throw new Error("Tail transfer uses all four periods and the existing ridge fits");
  if (!inputs.observations?.length) throw new Error("Need the same archived VXN series");
  const { training, windows, evaluation, ranks } = prepareOlderTransfer(inputs);
  const kinds = inputs.analogues ? ["matchedLinear", "conservativeSimilar", "similarNarrow", "similarWide"] :
    tailOnly ? ["plainPrice", "price", "implied", "realized"] : ["price", "implied", "realized"];
  const detailsByModel = {}, visitCosts = {};
  const variants = Object.fromEntries(kinds.map((variant) => {
    const additionalFeatures = variant === "plainPrice" ? null :
      matchedVolatilityInputs(ranks, inputs.analogues ? "price" : variant, { interactions: true });
    const forecasts = {};
    let matched;
    for (const cost of COSTS) {
      forecasts[cost] = new Map(evaluation.map(({ date }) => [date, {}]));
      for (const lag of LAGS) {
        const model = preparePairedNextModel(market, training, cost, { labelLag: lag, matchLag: 5, additionalFeatures,
          similarMode: inputs.analogues ? variant : null });
        const scored = model.annotate(evaluation, { fixedOnly: true });
        const sample = model.diagnostics().fixed;
        if (!sample || sample.lastMark >= evaluation[0].date || (matched && JSON.stringify(matched) !== JSON.stringify(sample))) {
          throw new Error("Forecast horizons must use the same strictly older training starts");
        }
        matched = sample;
        for (const { date, nextEntryForecasts } of scored) forecasts[cost].get(date)[lag] = nextEntryForecasts;
      }
    }
    const panels = windows.map((window) => replayOlderTransfer(window, protocol, forecasts,
      { tailOnly, tailDatePlacebo, tailFeatureContrast: tailFeatureContrast && variant !== "plainPrice", tailOperationCost }));
    if (tailFeatureContrast) detailsByModel[variant] = new Map(panels.flatMap(({ details }) => details));
    if (tailOperationCost) visitCosts[variant] = panels.flatMap(({ operationCosts }) => operationCosts);
    const joint = inputs.extend ? sweepHorizonCosts(panels.flatMap(({ plans }) => plans), { modelKeys: MODEL_KEYS, tailOnly }) : null;
    return [variant, { training: matched, windows: panels.map(({ report }) => report), ...(joint ? { joint } : {}) }];
  }));
  if (inputs.analogues) {
    const coverage = (v) => v.windows.flatMap(({ scenarios }) => Object.values(scenarios).flatMap((sizes) => sizes.flatMap(({ paydays }) =>
      Object.values(paydays).map(({ costs }) => costs[10].results.fixedNav.eligible))));
    const base = coverage(variants.matchedLinear).join(",");
    if (kinds.some((kind) => coverage(variants[kind]).join(",") !== base)) throw new Error("Analogue variants must share eligible fill dates");
  }
  if (tailFeatureContrast && ["implied", "realized"].some((key) =>
    JSON.stringify(variants[key].training) !== JSON.stringify(variants.price.training))) {
    throw new Error("Compare volatility features on the same pre-2015 training coverage");
  }
  return { scope: "older_fund_nav_proxy_hypothetical_capacity_not_actual_dealing_or_orders", holdSessions: LAGS,
    matchedFixedFitsOnly: true, ...(tailOnly ? { tailOnly: true } : {}),
    ...(tailFeatureContrast ? { tailFeatureContrast: auditTailFeatureContrast(detailsByModel, MODEL_KEYS) } : {}),
    ...(tailOperationCost ? { tailOperationCost: auditTailOperationCosts(visitCosts, MODEL_KEYS) } : {}),
    ...(inputs.analogues ? { similarity: { widths: WIDTHS, support: SUPPORT } } : {}), variants };
}

module.exports = { auditOlderFundFillTransfer, prepareOlderTransfer };
