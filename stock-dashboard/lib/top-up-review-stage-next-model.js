const { priorCloseFeatures, fitPayoffs, estimatesForWait } = require("./top-up-entry-payoff");
const { fitSimilarPayoffs, WIDTHS } = require("./top-up-similar-payoffs");
const { MARK_BUFFER_DAYS } = require("./top-up-payoff-proxy-marks");
const { withVxnRanks } = require("./top-up-review-stage-fill-vxn");
const { realizedRankAnnotator } = require("./top-up-review-stage-fill-realized");
const { alignTerms, measureFrozen } = require("./top-up-review-stage-quota-grid");

const CUT = "2015-01-01", MODEL_KEYS = ["fixed", "rolling", "fixedMean", "rollingMean"];
const MARGINS = [0, 10, 25], FRACTIONS = [25, 50, 90], TIMING_COST = 10;
const FEATURE_KEYS = ["prior_1d_log_return", "prior_5d_log_return", "prior_20d_log_return", "prior_20d_volatility", "distance_below_252d_high"];
const menu = (family, keys) => keys.flatMap((forecastKey) => MARGINS.flatMap((forecastMarginBps) => FRACTIONS.map((percent) => ({
  id: `${family}:${forecastKey}:${forecastMarginBps}:${percent}`, scope: "all", signal: "blind", percent,
  forecastKey, forecastMarginBps, headroomGate: "strict", keepTrace: true
}))));
const NEXT_MODEL_RULES = menu("nextModel", MODEL_KEYS);
const PAIRED_NEXT_MODEL_RULES = menu("pairedNextModel", ["fixedIndex", "fixedNav", "rollingIndex", "rollingNav"]);
const VOL_KEYS = ["Price", "Vxn1", "Realized1", "Vxn0", "Realized0"];
const volModelKeys = ["fixed", "rolling"].flatMap((id) => VOL_KEYS.map((key) => id + key));
const VOLATILITY_NEXT_MODEL_RULES = menu("volatilityNext", volModelKeys);
const INTERACTION_NEXT_MODEL_RULES = menu("interactionNext", volModelKeys);

function causalFeatures(market) {
  const featureAt = priorCloseFeatures(market);
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  return (row) => {
    const i = indices.get(row.priorCloseDate);
    const core = featureAt(row);
    return [100 * Math.log(market[i].adjustedClose / market[i - 1].adjustedClose), ...core];
  };
}

function prepareNextModel(market, premiumBps = TIMING_COST) {
  const features = causalFeatures(market);
  const samples = market.slice(252, -1).map((item, j) => {
    const i = j + 252;
    const finish = market[i + 1];
    return { date: item.date, mark: finish.date, x: features({ date: item.date, priorCloseDate: market[i - 1].date }),
      y: [100 * (item.adjustedClose / finish.adjustedClose / (1 + premiumBps / 10000) - 1)] };
  });
  const fit = (from, before) => {
    const eligible = samples.filter(({ date, mark }) => date >= from && mark < before);
    if (new Set(eligible.map(({ date }) => date.slice(0, 4))).size < 3) return null;
    return { ...fitPayoffs(eligible, [1]), lastMark: eligible.at(-1).mark, before };
  };
  const fixed = fit("1987-01-01", CUT);
  const rolling = new Map();
  const at = (date, priorCloseDate) => {
    if (date < CUT) return {};
    const year = Number(date.slice(0, 4));
    if (!rolling.has(year)) rolling.set(year, fit(`${year - 5}-01-01`, `${year}-01-01`));
    const x = features({ date, priorCloseDate });
    return Object.fromEntries([["fixed", fixed], ["rolling", rolling.get(year)]].flatMap(([key, model]) => !model ? [] : [
      [key, estimatesForWait(model, x, false)[0]], [key + "Mean", estimatesForWait(model, x, true)[0]]
    ]));
  };
  const annotate = (rows) => rows.map((row) => ({ ...row, nextEntryForecasts: at(row.date, row.priorCloseDate) }));
  const diagnostics = () => {
    const years = Object.fromEntries([...rolling].sort(([a], [b]) => a - b).map(([year, model]) => [year,
      model && { trainingDays: model.trainingLots, lastMark: model.lastMark }]));
    return { premiumBps, fixed: fixed && { trainingDays: fixed.trainingLots, lastMark: fixed.lastMark }, years,
      features: FEATURE_KEYS,
      marginsBps: MARGINS, fractions: FRACTIONS, ruleCount: NEXT_MODEL_RULES.length };
  };
  return { annotate, diagnostics };
}

function preparePairedNextModel(market, trainingRows, premiumBps = TIMING_COST,
  { labelLag = 1, matchLag = labelLag, additionalFeatures = null, similarMode = null } = {}) {
  if (![1, 2, 5].includes(labelLag) || ![1, 2, 5].includes(matchLag) || matchLag < labelLag) {
    throw new Error("Use a supported horizon with a matching publication buffer");
  }
  if (![null, "matchedLinear", "conservativeSimilar", "similarNarrow", "similarWide"].includes(similarMode)) {
    throw new Error("Unknown paired local model");
  }
  const features = causalFeatures(market);
  const featureAt = (row) => {
    const base = features(row);
    if (!additionalFeatures) return base;
    const added = additionalFeatures(row, base);
    if (added === null) return null;
    if (!Array.isArray(added) || !added.every(Number.isFinite)) throw new Error("Invalid matched feature values");
    return [...base, ...added];
  };
  const indexClose = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const edge = (today, next) => 100 * (today / next / (1 + premiumBps / 10000) - 1);
  const samples = trainingRows.slice(0, -matchLag).flatMap((row, i) => {
    const next = trainingRows[i + labelLag], match = trainingRows[i + matchLag];
    if (!(next.date > row.date) || (matchLag > labelLag && !(match.date > next.date)) ||
        ![row.nav, next.nav, indexClose.get(row.date), indexClose.get(next.date)].every((n) => n > 0)) {
      throw new Error("Need strictly dated NAV and index prices on the same training calendar");
    }
    const x = featureAt(row);
    return x ? [{ date: row.date, mark: match.date, i, x,
      y: [edge(indexClose.get(row.date), indexClose.get(next.date)), edge(row.nav, next.nav)] }] : [];
  });
  const fit = (from, before) => {
    const labelCeiling = new Date(Date.parse(before) - MARK_BUFFER_DAYS * 86400000).toISOString().slice(0, 10);
    const window = samples.filter(({ date, mark }) => date >= from && mark < labelCeiling);
    if (new Set(window.map(({ date }) => date.slice(0, 4))).size < 3) return null;
    const fit = fitPayoffs(window, [1, 1]);
    return { ...fit, lastMark: window.at(-1).mark, labelCeiling,
      locals: similarMode ? WIDTHS.map((width) => fitSimilarPayoffs(window, fit, width)) : null };
  };
  const fixed = fit("2011-01-01", CUT), rolling = new Map();
  const annotate = (rows, { lockRollingAtYear = null, fixedOnly = false } = {}) => rows.map((row) => {
    if (row.date < CUT) return { ...row, nextEntryForecasts: {} };
    const decisionYear = Number(row.date.slice(0, 4));
    if (lockRollingAtYear !== null && (!Number.isSafeInteger(lockRollingAtYear) ||
        lockRollingAtYear < 2015 || lockRollingAtYear > decisionYear)) throw new Error("Rolling fit cannot be locked after a decision");
    const year = lockRollingAtYear ?? decisionYear;
    if (!fixedOnly && !rolling.has(year)) rolling.set(year, fit(`${year - 5}-01-01`, `${year}-01-01`));
    const x = featureAt(row);
    if (!x) return { ...row, nextEntryForecasts: {} };
    return { ...row, nextEntryForecasts: Object.fromEntries([["fixed", fixed], ["rolling", rolling.get(year)]]
      .flatMap(([id, model]) => {
        if (!model) return [];
        const local = model.locals?.map((predict) => predict(x).predictions);
        if (local?.some((values) => !values)) return [];
        let point;
        if (similarMode === "conservativeSimilar") point = local[0].map((_, j) => Math.min(...local.map((values) => values[j])));
        else if (similarMode === "similarNarrow" || similarMode === "similarWide") point = local[similarMode === "similarNarrow" ? 0 : 1];
        else point = estimatesForWait(model, x, false);
        const [index, nav] = point;
        return [[id + "Index", index], [id + "Nav", nav]];
      })) };
  });
  const report = (model) => model && { trainingDays: model.trainingLots, lastMark: model.lastMark, labelCeiling: model.labelCeiling };
  return { annotate, diagnostics: () => ({ premiumBps, publicationBufferCalendarDays: MARK_BUFFER_DAYS,
    fixed: report(fixed), years: Object.fromEntries([...rolling].map(([year, model]) => [year, report(model)])),
    features: FEATURE_KEYS, marginsBps: MARGINS, fractions: FRACTIONS, ruleCount: PAIRED_NEXT_MODEL_RULES.length }) };
}

function interactionInputs(price, ranks) {
  const [daily, weekly, , , depth] = price;
  const deep = Math.max(0, depth - 15);
  const core = [...price, Math.abs(daily), Math.abs(weekly), deep, daily * depth, weekly * depth];
  return [core, ...ranks.map((rank) => {
    const centered = (rank - 50) / 100;
    return [...core, rank, Math.max(0, rank - 80), centered * daily, centered * weekly, centered * deep];
  })];
}

function prepareVolatilityNextModel(market, trainingRows, observations, premiumBps = TIMING_COST, interactions = false) {
  if (!observations?.length) throw new Error("The matched volatility model needs the archived VXN closes");
  const features = causalFeatures(market);
  const indexRows = market.slice(252).map(({ date }, i) => ({ date, priorCloseDate: market[i + 251].date }));
  const ranks = new Map(realizedRankAnnotator(market)(withVxnRanks(indexRows, market, observations)).map((row) => [row.date, row]));
  const inputs = (row) => {
    const ranked = ranks.get(row.date);
    const values = [ranked?.vxnRanks?.[1], ranked?.realizedRanks?.[1], ranked?.vxnRanks?.[0], ranked?.realizedRanks?.[0]];
    if (!values.every(Number.isFinite)) return null;
    if (ranked.priorCloseDate !== row.priorCloseDate) throw new Error("The matched volatility inputs must use the same prior close");
    const price = features(row);
    return interactions ? interactionInputs(price, values) : [price, ...values.map((value) => [...price, value])];
  };
  const samples = trainingRows.slice(0, -1).flatMap((row, i) => {
    const next = trainingRows[i + 1];
    if (!(next.date > row.date) || !(row.nav > 0 && next.nav > 0)) throw new Error("Need chronological positive NAV labels");
    const x = inputs(row);
    return x ? [{ date: row.date, mark: next.date, x,
      y: [100 * (row.nav / next.nav / (1 + premiumBps / 10000) - 1)] }] : [];
  });
  const fit = (from, before) => {
    const cutoff = new Date(Date.parse(before) - MARK_BUFFER_DAYS * 86400000).toISOString().slice(0, 10);
    const eligible = samples.filter(({ date, mark }) => date >= from && mark < cutoff);
    if (new Set(eligible.map(({ date }) => date.slice(0, 4))).size < 3) return null;
    return { models: VOL_KEYS.map((_, k) => fitPayoffs(eligible.map(({ date, x, y }) => ({ date, x: x[k], y })), [1])),
      samples: eligible.length, lastMark: eligible.at(-1).mark };
  };
  const fixed = fit("2011-01-01", CUT), rolling = new Map();
  const annotate = (rows) => rows.map((row) => {
    const x = row.date < CUT ? null : inputs(row);
    if (!x) return { ...row, nextEntryForecasts: {} };
    const year = Number(row.date.slice(0, 4));
    if (!rolling.has(year)) rolling.set(year, fit(`${year - 5}-01-01`, `${year}-01-01`));
    return { ...row, forecastDepth: x[0][4], nextEntryForecasts: Object.fromEntries([["fixed", fixed], ["rolling", rolling.get(year)]]
      .flatMap(([id, model]) => model ? VOL_KEYS.map((key, i) => [id + key, estimatesForWait(model.models[i], x[i], false)[0]]) : [])) };
  });
  const describe = (model) => model && { trainingDays: model.samples, lastMark: model.lastMark };
  return { annotate, diagnostics: () => ({ premiumBps, publicationBufferCalendarDays: MARK_BUFFER_DAYS, rankLookback: 504,
    matchedRankLags: [1, 0], fixed: describe(fixed), years: Object.fromEntries([...rolling].map(([yr, fit]) => [yr, describe(fit)])),
    usableTrainingLabels: samples.length, omittedTrainingLabels: trainingRows.length - 1 - samples.length,
    features: FEATURE_KEYS, marginsBps: MARGINS, fractions: FRACTIONS, ruleCount: VOLATILITY_NEXT_MODEL_RULES.length,
    ...(interactions ? { interactionKnots: { depthPercent: 15, rankPercentile: 80 },
      priceInteractions: ["abs_prior_1d", "abs_prior_5d", "depth_above_knot", "prior_1d_times_depth", "prior_5d_times_depth"],
      rankInteractions: ["rank_above_knot", "rank_times_prior_1d", "rank_times_prior_5d", "rank_times_depth_above_knot"] } : {}) }) };
}

function volatilityNextContrasts(panels, ruleIds) {
  const BASE = "fixed:0:0";
  return Object.fromEntries(Object.entries(panels).map(([id, cases]) => {
    const rows = alignTerms({ [id]: cases }, [], ruleIds).panels[id];
    const comparisons = ruleIds.filter((key) => !key.includes("Price")).map((key) => {
      const price = key.replace(/(?:Vxn|Realized)[01](?=:)/, "Price");
      if (!ruleIds.includes(price)) throw new Error("Volatility comparison needs a matched price rule");
      const paired = rows.map((row) => ({ ...row, lanes: row.lanes.map((lane) => ({ [BASE]: 0,
        contrast: Number.isFinite(lane[key]) && Number.isFinite(lane[price]) ? lane[key] - lane[price] : null })) }));
      const pick = { rule15: "contrast", rule20: "contrast" };
      const datedOrders = rows.flatMap(({ fillSignalPaths }) => fillSignalPaths).flatMap((path) =>
        path[key]?.amounts && path[price]?.amounts ? [path[key].amounts.join() !== path[price].amounts.join()] : []);
      return [key, { price, normal: measureFrozen(paired, pick, false), oneRoundRestored: measureFrozen(paired, pick, true),
        comparedOrderPaths: datedOrders.length, changedOrderPaths: datedOrders.filter(Boolean).length }];
    });
    return [id, Object.fromEntries(comparisons)];
  }));
}

function auditNextForecastLabels(panels, annotate, premiumBps = TIMING_COST) {
  const keys = volModelKeys;
  const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;
  const summarize = (rows, key) => {
    if (!rows.length) return null;
    const pairs = rows.map(({ target, predictions }) => [target, predictions[key]]);
    const selected = pairs.filter(([, forecast]) => forecast > 1e-8);
    return { count: pairs.length, rmse: Math.sqrt(mean(pairs.map(([y, p]) => (p - y) ** 2))),
      mae: mean(pairs.map(([y, p]) => Math.abs(p - y))),
      waits: selected.length, waitWinRate: mean(selected.map(([y]) => Number(y > 1e-8))),
      meanNetEdge: mean(pairs.map(([y, p]) => p > 1e-8 ? y : 0)) };
  };
  return Object.fromEntries(Object.entries(panels).map(([name, rows]) => {
    const forecasts = annotate(rows);
    const outcomes = forecasts.slice(0, -1).flatMap(({ date, nav, forecastDepth, nextEntryForecasts: predictions }, i) => {
      const next = rows[i + 1];
      if (next.date <= date || !(nav > 0 && next.nav > 0)) throw new Error("Forecast validation needs original dated NAV endpoints");
      if (!keys.every((key) => Number.isFinite(predictions[key]))) return [];
      return [{ year: date.slice(0, 4), depth: forecastDepth, predictions,
        target: 100 * (nav / next.nav / (1 + premiumBps / 10000) - 1) }];
    });
    const years = [...new Set(outcomes.map(({ year }) => year))];
    const cohorts = { allDays: outcomes, deepDays: outcomes.filter(({ depth }) => depth >= 15) };
    return [name, Object.fromEntries(Object.entries(cohorts).map(([scope, rows]) => {
      const yearly = Object.fromEntries(years.filter((year) => rows.some((row) => row.year === year)).map((year) => {
        const selected = rows.filter((row) => row.year === year);
        return [year, Object.fromEntries(keys.map((key) => [key, summarize(selected, key)]))];
      }));
      return [scope, { count: rows.length, years: yearly,
        metrics: Object.fromEntries(keys.map((key) => {
          const score = summarize(rows, key);
          if (!score) return [key, null];
          const price = key.replace(/(?:Vxn|Realized)[01]$/, "Price");
          const paired = Object.values(yearly).map((scores) => ({ model: scores[key], baseline: scores[price] }));
          const deltas = paired.map(({ model, baseline }) => model.meanNetEdge - baseline.meanNetEdge);
          return [key, { ...score, yearsWithLowerRmseThanPrice: paired.filter(({ model, baseline }) =>
            model.rmse < baseline.rmse - 1e-8).length, equalYearIncrementalEdge: mean(deltas),
          equalYearIncrementalWithBestYearRestored: mean(deltas) - Math.max(0, ...deltas) / deltas.length }];
        })) }];
    }))];
  }));
}

module.exports = { NEXT_MODEL_RULES, prepareNextModel, PAIRED_NEXT_MODEL_RULES, preparePairedNextModel,
  VOLATILITY_NEXT_MODEL_RULES, INTERACTION_NEXT_MODEL_RULES, prepareVolatilityNextModel, volatilityNextContrasts, interactionInputs,
  auditNextForecastLabels };
