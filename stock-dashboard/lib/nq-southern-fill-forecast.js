const { createHash } = require("node:crypto");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates, attachShortWaitSignals } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");
const { prepareNextModel, preparePairedNextModel, interactionInputs } = require("./top-up-review-stage-next-model");
const { withVxnRanks } = require("./top-up-review-stage-fill-vxn");
const { realizedRankAnnotator } = require("./top-up-review-stage-fill-realized");
const { compareTailDates } = require("./nq-tail-date-placebo");

const PREMIUM = 10, EPS = 1e-8, CAP = 20000;
const PAYDAYS = [1, 14, 28];
const HORIZONS = [1, 2, 5];
const ALL_SHORT_LAGS = [1, 2, 3, 4, 5];
const MODEL_KEYS = ["fixed", "rolling", "rollingMean"];
const PAIR_KEYS = ["fixedIndex", "fixedNav", "rollingIndex", "rollingNav"];
const LOCK_YEAR = 2024;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const RULES = {
  blind: () => true,
  priorDrop: ({ bucket }) => bucket === "drop",
  fixed: ({ nextEntryForecasts }) => nextEntryForecasts?.fixed > EPS,
  rolling: ({ nextEntryForecasts }) => nextEntryForecasts?.rolling > EPS,
  rollingMean: ({ nextEntryForecasts }) => nextEntryForecasts?.rollingMean > EPS
};

function planHolds(plan, baseline, protocol, wait, holdSessions = 1) {
  let ready = 0;
  return plan.map((row, i) => {
    if (row.deposit) ready += protocol.budgetCents;
    const today = baseline[i];
    ready -= today;
    // Assume today's cap persists and reserve room for ordinary DCA and existing backlog.
    const assumedSpare = Math.max(0, row.grossCents - protocol.ordinaryCents - ready);
    if (i + holdSessions >= plan.length || today < row.minOrderCents || !wait(row)) return 0;
    let held = Math.min(today, assumedSpare);
    if (held < today && today - held < row.minOrderCents) held = today - row.minOrderCents;
    return held >= row.minOrderCents ? held : 0;
  });
}

function scoreHolds(plan, baseline, holds, premiumBps = PREMIUM, holdSessions = 1) {
  const lags = Array.isArray(holdSessions) ? holdSessions : baseline.map(() => holdSessions);
  if (lags.length !== baseline.length || lags.some((lag) => !ALL_SHORT_LAGS.includes(lag)) || holds.length !== baseline.length ||
      holds.some((amount, i) => !Number.isSafeInteger(amount) || amount < 0 || amount > baseline[i])) {
    throw new Error("Waits may only move the corresponding earliest fill by the chosen horizon");
  }
  const amounts = baseline.map((amount, i) => amount - holds[i]);
  for (const [i, held] of holds.entries()) {
    if (i + lags[i] < plan.length) amounts[i + lags[i]] += held;
  }
  const violations = amounts.filter((amount, i) => amount < 0 || amount > plan[i].headroom ||
    (amount > 0 && amount < plan[i].minOrderCents)).length;
  if (violations || sum(baseline) !== sum(amounts)) return { violations, edgePercent: null, movedCents: null };
  const ledger = plan.map(({ date, nav }, i) => ({ date, nav, earliestCents: baseline[i], candidateCents: amounts[i] }));
  const { earliestUnits, candidateUnits, movedUnits } = costExposure(ledger);
  return { violations: 0, edgePercent: netEdge(100 * (candidateUnits / earliestUnits - 1),
    movedUnits / earliestUnits, 0, premiumBps, 0),
    movedCents: sum(amounts.map((amount, i) => Math.max(0, amount - baseline[i]))) };
}

function scoreWithReversions(plan, baseline, holds, premiumBps, lags) {
  const result = scoreHolds(plan, baseline, holds, premiumBps, lags);
  const selected = holds.flatMap((amount, i) => amount > 0 ? [i] : []);
  const reverted = result.edgePercent === null ? [] : selected.map((skip) =>
    scoreHolds(plan, baseline, holds.map((amount, i) => i === skip ? 0 : amount), premiumBps, lags).edgePercent);
  const reversionFails = reverted.filter((value) => value === null).length;
  return { ...result, holdDays: selected.length, reversionFails,
    worstCancelOneHoldPercent: result.edgePercent === null || reversionFails ? null : Math.min(result.edgePercent, ...reverted) };
}

function tailFillAmounts(plan, baseline, protocol) {
  let ready = 0, partiallyFilled = false, isolated = false;
  return plan.map(({ deposit }, i) => {
    if (deposit) {
      isolated = ready === 0;
      partiallyFilled = false;
      ready += protocol.budgetCents;
    }
    ready -= baseline[i];
    const tail = isolated && partiallyFilled && ready === 0 ? baseline[i] : 0;
    if (baseline[i] > 0) partiallyFilled = ready > 0;
    return tail;
  });
}

function planTailHolds(plan, baseline, protocol, holdSessions = 1) {
  const tails = tailFillAmounts(plan, baseline, protocol);
  return planHolds(plan, baseline, protocol, () => true, holdSessions).map((amount, i) => tails[i] ? amount : 0);
}

function maxTailTransfer(plan, baseline, i, amount, lag) {
  const next = plan[i + lag];
  if (!amount || !next) return 0;
  let held = Math.min(amount, next.headroom - baseline[i + lag]);
  if (held < amount && amount - held < plan[i].minOrderCents) held = amount - plan[i].minOrderCents;
  return held > 0 && baseline[i + lag] + held >= next.minOrderCents ? held : 0;
}

function bestTailMenu(plan, amounts, allowed, premiumBps) {
  const opportunities = allowed.flatMap((amount, i) => amount ? [i] : []);
  if (opportunities.some((i) => allowed[i + 1])) throw new Error("Tail transfers must use disjoint session pairs");
  const best = allowed.map(() => 0);
  let feasibleWithHindsight = 0, expectedUpper = 0;
  for (const i of opportunities) {
    const one = allowed.map((amount, j) => j === i ? amount : 0);
    const { edgePercent } = scoreHolds(plan, amounts, one, premiumBps);
    if (edgePercent === null) continue;
    feasibleWithHindsight++;
    if (edgePercent > EPS) {
      best[i] = allowed[i];
      expectedUpper += edgePercent;
    }
  }
  const hindsight = scoreWithReversions(plan, amounts, best, premiumBps, 1);
  if (hindsight.edgePercent === null || Math.abs(hindsight.edgePercent - expectedUpper) > EPS) {
    throw new Error("The sum of disjoint one-day opportunities must reproduce the modeled upper bound");
  }
  return { opportunities: opportunities.length, feasibleWithHindsight, hindsight };
}

function evaluateTailRules(plan, protocol, rules, premiumBps = PREMIUM) {
  const baseline = fillTrace(plan, protocol.budgetCents, protocol);
  const funded = plan.filter(({ deposit }) => deposit).length;
  if (!funded || baseline.invested !== funded * protocol.budgetCents) return { status: "unsettled_earliest", funded };
  const allowed = planTailHolds(plan, baseline.amounts, protocol);
  const { opportunities, feasibleWithHindsight, hindsight } = bestTailMenu(plan, baseline.amounts, allowed, premiumBps);
  const tails = tailFillAmounts(plan, baseline.amounts, protocol);
  const knownCapacity = tails.map((amount, i) => maxTailTransfer(plan, baseline.amounts, i, amount, 1));
  const wide = bestTailMenu(plan, baseline.amounts, knownCapacity, premiumBps);
  if (wide.opportunities !== wide.feasibleWithHindsight || wide.hindsight.edgePercent + EPS < hindsight.edgePercent) {
    throw new Error("The known-capacity tail bound must cover all feasible guard choices");
  }
  const results = Object.fromEntries(Object.entries(rules).map(([key, wait]) => [key,
    scoreWithReversions(plan, baseline.amounts, allowed.map((amount, i) => amount && wait(plan[i]) ? amount : 0), premiumBps, 1)]));
  if (Object.values(results).some(({ edgePercent }) => edgePercent !== null && edgePercent > hindsight.edgePercent + EPS)) {
    throw new Error("A feasible tail rule cannot outperform its fixed-tail hindsight bound");
  }
  return { status: "modeled_tail_only_not_an_order", funded, partiallyFilledTails: tails.filter(Boolean).length,
    actionableTails: opportunities, feasibleWithHindsight, hindsight,
    actualNextCapacityBound: { feasibleTails: wide.opportunities, ...wide.hindsight }, results };
}

function bestHorizon(forecasts) {
  if (!forecasts.every(Number.isFinite)) return -1;
  return forecasts.reduce((best, value, i) => value > forecasts[best] ? i : best, 0);
}

function evaluateFillRules(plan, protocol, rules = RULES, modelKeys = MODEL_KEYS, premiumBps = PREMIUM, holdSessions = 1) {
  const baseline = fillTrace(plan, protocol.budgetCents, protocol);
  const funded = plan.filter(({ deposit }) => deposit).length;
  const principalCents = funded * protocol.budgetCents;
  if (!funded || baseline.invested !== principalCents) return { status: "unsettled_earliest", funded, principalCents };
  if (plan.some(({ minOrderCents, grossCents }) => !(minOrderCents > 0 && grossCents >= minOrderCents))) {
    throw new Error("Need dated gross limits and positive order minimums for the release guard");
  }
  const allowed = planHolds(plan, baseline.amounts, protocol, () => true, holdSessions);
  const actionable = plan.filter((_, i) => allowed[i] > 0);
  const forecastsAtAction = Object.fromEntries(modelKeys.map((key) => {
    const values = actionable.map((row) => row.nextEntryForecasts?.[key]).filter(Number.isFinite);
    return [key, { available: values.length, positive: values.filter((n) => n > EPS).length,
      maxPredictedNetPercent: values.length ? Math.max(...values) : null }];
  }));
  const results = Object.fromEntries(Object.entries(rules).map(([key, wait]) => {
    const holds = allowed.map((amount, i) => amount > 0 && wait(plan[i]) ? amount : 0);
    return [key, scoreWithReversions(plan, baseline.amounts, holds, premiumBps, holdSessions)];
  }));
  return { status: "shadow_replay_not_an_order", funded, principalCents, mark: plan.at(-1).date,
    actionableDays: actionable.length, forecastsAtAction, results };
}

function evaluateHorizonChoice(plan, protocol, premiumBps, forecastsAt, modelKeys = PAIR_KEYS, tailOnly = false) {
  const baseline = fillTrace(plan, protocol.budgetCents, protocol);
  const funded = plan.filter(({ deposit }) => deposit).length;
  if (!funded || baseline.invested !== funded * protocol.budgetCents) return { status: "unsettled_earliest" };
  // Use one common set of feasible source dates, even for a shorter chosen lag.
  const maxLag = HORIZONS.at(-1);
  const allowed = tailOnly ? planTailHolds(plan, baseline.amounts, protocol, maxLag) :
    planHolds(plan, baseline.amounts, protocol, () => true, maxLag);
  const results = Object.fromEntries(modelKeys.map((key) => {
    const holds = allowed.map(() => 0), lags = allowed.map(() => 1);
    const holdCounts = Object.fromEntries(HORIZONS.map((lag) => [lag, 0]));
    let eligible = 0;
    for (const [i, amount] of allowed.entries()) {
      if (!amount) continue;
      const forecasts = HORIZONS.map((lag) => forecastsAt(plan[i], lag)?.[key]);
      const chosen = bestHorizon(forecasts);
      if (chosen < 0) continue;
      eligible++;
      if (forecasts[chosen] <= EPS) continue;
      holds[i] = amount;
      lags[i] = HORIZONS[chosen];
      holdCounts[lags[i]]++;
    }
    const decisions = holds.flatMap((amount, i) => amount ? [[plan[i].date, amount, lags[i]]] : []);
    const decisionDigest = createHash("sha256").update(JSON.stringify(decisions)).digest("hex");
    return [key, { eligible, holdCounts, decisionDigest, ...scoreWithReversions(plan, baseline.amounts, holds, premiumBps, lags) }];
  }));
  return { scope: "choose_highest_positive_forecast_once_no_rescheduling", actionableDays: allowed.filter(Boolean).length, results };
}

function exactTailHorizonBound(plan, protocol, premiumBps, menu = ALL_SHORT_LAGS) {
  if (!menu.length || new Set(menu).size !== menu.length ||
      menu.some((lag) => !ALL_SHORT_LAGS.includes(lag))) throw new Error("Use distinct one- through five-day tail transfers");
  const { amounts, invested } = fillTrace(plan, protocol.budgetCents, protocol);
  const funded = plan.filter(({ deposit }) => deposit).length;
  if (!funded || invested !== funded * protocol.budgetCents) return { status: "unsettled_earliest" };
  const tails = tailFillAmounts(plan, amounts, protocol);
  const maxLag = Math.max(...menu);
  const candidates = tails.flatMap((amount, i) => amount && i + maxLag < plan.length ? [i] : []);
  if (candidates.some((i, j) => j && i - candidates[j - 1] <= maxLag)) {
    return { status: "overlapping_tail_windows_not_certified", tails: candidates.length };
  }
  const holds = amounts.map(() => 0), lags = amounts.map(() => 1);
  let expectedUpper = 0, feasibleTails = 0;
  for (const i of candidates) {
    let best = 0, feasible = false;
    for (const lag of menu) {
      const amount = maxTailTransfer(plan, amounts, i, tails[i], lag);
      if (!amount) continue;
      const one = amounts.map((_, j) => j === i ? amount : 0);
      const { edgePercent } = scoreHolds(plan, amounts, one, premiumBps, lag);
      if (edgePercent === null) throw new Error("The known-capacity tail menu must settle each action");
      feasible = true;
      if (edgePercent > best + EPS) {
        best = edgePercent;
        holds[i] = amount;
        lags[i] = lag;
      }
    }
    if (feasible) feasibleTails++;
    expectedUpper += best;
  }
  const result = scoreWithReversions(plan, amounts, holds, premiumBps, lags);
  if (result.edgePercent === null || Math.abs(result.edgePercent - expectedUpper) > EPS) {
    throw new Error("Independent tail maxima must reconcile to the common queue");
  }
  return { status: "exact_on_common_settled_tail_windows", tails: candidates.length, feasibleTails,
    actionsByLag: Object.fromEntries(menu.map((lag) => [lag, lags.filter((value, i) => value === lag && holds[i] > 0).length])),
    ...result };
}

function auditTailHorizons(plan, protocol, premiumBps, forecastsAt, modelKeys = PAIR_KEYS) {
  const forecast = evaluateHorizonChoice(plan, protocol, premiumBps, forecastsAt, modelKeys, true);
  const fixedMenu = exactTailHorizonBound(plan, protocol, premiumBps, HORIZONS);
  const flexible = exactTailHorizonBound(plan, protocol, premiumBps);
  if (fixedMenu.status !== flexible.status) throw new Error("Compare tail bounds on identical settled windows");
  if (fixedMenu.status === "exact_on_common_settled_tail_windows") {
    if (flexible.edgePercent + EPS < fixedMenu.edgePercent ||
        Object.values(forecast.results).some(({ edgePercent }) => edgePercent !== null && edgePercent > fixedMenu.edgePercent + EPS)) {
      throw new Error("Causal tail choices must remain within the same-date hindsight bounds");
    }
  }
  return { forecast, fixedMenu, flexible };
}

function tailActionDetails(plan, protocol, premiumBps, forecastsAt, forecast, modelKeys) {
  const { amounts } = fillTrace(plan, protocol.budgetCents, protocol);
  const allowed = planTailHolds(plan, amounts, protocol, HORIZONS.at(-1));
  const sources = allowed.flatMap((amount, i) => amount > 0 ? [i] : []);
  if (!forecast.results || sources.some((i, j) => j && i - sources[j - 1] <= HORIZONS.at(-1))) {
    return { status: "not_certified_on_disjoint_tail_windows" };
  }
  const menu = new Map(sources.map((i) => [i, HORIZONS.flatMap((lag) => {
    const amount = allowed[i], singleHold = allowed.map((_, j) => i === j ? amount : 0);
    const { edgePercent } = scoreHolds(plan, amounts, singleHold, premiumBps, lag);
    if (edgePercent === null) return [];
    return [{ date: plan[i].date, release: plan[i + lag].date, amount, lag, edge: edgePercent }];
  })]));
  return { status: "verified_disjoint_tail_windows", models: Object.fromEntries(modelKeys.map((key) => {
    const score = forecast.results[key];
    if (score.edgePercent === null) return [key, { status: "model_schedule_unsettled" }];
    const choices = [], comparable = [], eligible = [];
    for (const i of sources) {
      const values = HORIZONS.map((lag) => forecastsAt(plan[i], lag)?.[key]);
      const best = bestHorizon(values);
      if (best < 0) continue;
      eligible.push([plan[i].date, allowed[i]]);
      comparable.push(...menu.get(i));
      if (values[best] <= EPS) continue;
      const choice = menu.get(i).find(({ lag }) => lag === HORIZONS[best]);
      if (!choice) throw new Error("A settled disjoint model action must also settle individually");
      choices.push(choice);
    }
    const decisionDigest = createHash("sha256").update(JSON.stringify(choices.map(({ date, amount, lag }) => [date, amount, lag]))).digest("hex");
    if (score.eligible !== eligible.length || score.decisionDigest !== decisionDigest ||
        Math.abs(score.edgePercent - sum(choices.map(({ edge }) => edge))) > EPS) {
      throw new Error("Use the same causal fills and cost in the matched-date control");
    }
    return [key, { status: choices.length ? "settled_model_waits" : "no_model_waits", edgePercent: score.edgePercent,
      eligible, choices, comparable }];
  })) };
}

function tailVisitDetails(plan, protocol, decisions) {
  const { amounts } = fillTrace(plan, protocol.budgetCents, protocol);
  const byDate = new Map(plan.map(({ date }, i) => [date, i]));
  const baselineUnits = sum(plan.map(({ nav }, i) => amounts[i] / nav));
  const adjusted = [...amounts];
  for (const { date, lag, amount } of decisions) {
    const i = byDate.get(date);
    if (!Number.isInteger(i) || i + lag >= plan.length || amount > adjusted[i]) throw new Error("Invalid tail transfer for visit attribution");
    adjusted[i] -= amount;
    adjusted[i + lag] += amount;
  }
  let added = 0, removed = 0, addedUnits = 0, removedUnits = 0;
  for (const [i, { nav }] of plan.entries()) {
    if (amounts[i] === 0 && adjusted[i] > 0) { added++; addedUnits += 1 / nav; }
    if (amounts[i] > 0 && adjusted[i] === 0) { removed++; removedUnits += 1 / nav; }
  }
  return { added, removed, netVisits: added - removed,
    addedDatePointsPerCent: 100 * addedUnits / baselineUnits,
    bothBooksPointsPerCent: 100 * (addedUnits - removedUnits) / baselineUnits };
}

function auditTailDatePlacebo(plan, protocol, premiumBps, forecastsAt, forecast, modelKeys) {
  const details = tailActionDetails(plan, protocol, premiumBps, forecastsAt, forecast, modelKeys);
  if (!details.models) return details;
  const models = Object.fromEntries(Object.entries(details.models).map(([key, result]) => {
    if (result.status !== "settled_model_waits") return [key, { status: result.status }];
    const { choices, comparable, edgePercent } = result;
    return [key, { status: "evaluated_model_waits", waits: choices.length, observedEdgePercent: edgePercent,
      dealingDays: compareTailDates({ observations: choices, menu: comparable, matchCalendar: false }),
      calendarDays: compareTailDates({ observations: choices, menu: comparable, matchCalendar: true }) }];
  }));
  return { status: "read_only_date_attribution_not_an_independent_test", models };
}

function sweepHorizonCosts(lanes, { modelKeys = PAIR_KEYS, maxPremiumBps = PREMIUM, tailOnly = false } = {}) {
  if (!lanes.length || !(Number.isFinite(maxPremiumBps) && maxPremiumBps >= 0)) throw new Error("Need matched lanes and a nonnegative premium");
  const panels = lanes.map(({ plan, protocol, key, group = null }) => {
    const baseline = fillTrace(plan, protocol.budgetCents, protocol);
    const funded = plan.filter(({ deposit }) => deposit).length;
    if (!funded || baseline.invested !== funded * protocol.budgetCents) return null;
    const maxLag = HORIZONS.at(-1);
    return { key, group, plan, baseline: baseline.amounts, allowed: tailOnly ?
      planTailHolds(plan, baseline.amounts, protocol, maxLag) : planHolds(plan, baseline.amounts, protocol, () => true, maxLag) };
  });
  if (panels.some((lane) => !lane)) return { status: "missing_matched_baseline" };
  const groups = new Set(panels.map(({ group }) => group).filter(Boolean));
  const models = Object.fromEntries(modelKeys.map((key) => {
    const eligible = panels.map(({ plan, allowed }) => plan.flatMap((row, i) => {
      if (!allowed[i]) return [];
      const forecasts = HORIZONS.map((lag) => row.horizonZero?.[lag]?.[key]);
      const best = bestHorizon(forecasts);
      if (best < 0 || forecasts[best] <= EPS) return [];
      // Scaling the target of this linear fit changes the break-even, not the best lag.
      const stopsAt = 10000 * ((100 + forecasts[best]) / (100 + EPS) - 1);
      return [{ i, stopsAt, lag: HORIZONS[best], amount: allowed[i] }];
    }));
    const stops = [...new Set(eligible.flat().map(({ stopsAt }) => stopsAt))];
    const breakpoints = [...new Set([0, ...stops.filter((bps) => bps > 0 && bps < maxPremiumBps), maxPremiumBps])]
      .sort((a, b) => a - b);
    const byCost = breakpoints.map((premiumBps) => {
      const results = panels.map(({ plan, baseline }, j) => {
        const holds = baseline.map(() => 0), lags = baseline.map(() => 1);
        for (const { i, stopsAt, lag, amount } of eligible[j]) if (premiumBps < stopsAt) {
          holds[i] = amount;
          lags[i] = lag;
        }
        return scoreWithReversions(plan, baseline, holds, premiumBps, lags);
      });
      const worst = (field) => results.every((r) => r[field] !== null) ? Math.min(...results.map((r) => r[field])) : null;
      const weakestPercent = worst("edgePercent");
      const activeGroups = groups.size ? new Set(results.flatMap((r, j) => r.holdDays && panels[j].group ? [panels[j].group] : [])).size : null;
      return { premiumBps, filledLanes: results.filter(({ edgePercent }) => edgePercent !== null).length,
        totalHoldDays: sum(results.map(({ holdDays }) => holdDays)),
        ...(groups.size ? { activeGroups } : {}),
        weakestPercent, weakestLane: weakestPercent === null ? null : panels[results.findIndex((r) => r.edgePercent === weakestPercent)].key,
        weakestAfterCancelPercent: worst("worstCancelOneHoldPercent") };
    });
    const bestActive = (field, everyGroup = false) => byCost.reduce((winner, candidate) => candidate.totalHoldDays > 0 &&
      (!everyGroup || candidate.activeGroups === groups.size) && candidate[field] !== null &&
      (!winner || candidate[field] > winner[field] + EPS) ? candidate : winner, null);
    return [key, { breakpoints: breakpoints.length, lastThresholdBps: stops.length ? Math.max(...stops) : null,
      zero: byCost[0], maxPremium: byCost.at(-1), bestActive: bestActive("weakestPercent"),
      bestActiveAfterCancel: bestActive("weakestAfterCancelPercent"),
      ...(groups.size ? { bestActiveEveryGroup: bestActive("weakestPercent", true) } : {}) }];
  }));
  return { scope: "exact_historical_cost_breakpoints_not_actual_fees_or_model_selection", lanes: panels.length, maxPremiumBps,
    ...(tailOnly ? { tailOnly: true } : {}),
    ...(groups.size ? { windows: groups.size } : {}), models };
}

function cathayTrainingRows(cathayNav, market) {
  const marketDates = new Set(market.map(({ date }) => date));
  return attachShortWaitSignals(cathayNav.filter(({ date }) => date < `${LOCK_YEAR}-01-01` && marketDates.has(date)), market);
}

function prepareCathayTransfer(rows, market, cathayNav, premiumBps = PREMIUM, options = {}) {
  const history = cathayTrainingRows(cathayNav, market);
  if (rows.some(({ date }) => date < `${LOCK_YEAR}-01-01`)) throw new Error("Paired transfer requires a post-training evaluation");
  const model = preparePairedNextModel(market, history, premiumBps, options);
  const observations = model.annotate(rows, { lockRollingAtYear: LOCK_YEAR });
  const training = model.diagnostics();
  if (!training.fixed || !training.years[LOCK_YEAR]) throw new Error("Need both completed Cathay training windows");
  return { observations, training: { ...training, lockYear: LOCK_YEAR, pairing: "same_cash_index_and_reinvested_cathay_nav_dates" } };
}

function auditSouthernFillForecast({ rows, market, protocol, from, recentFrom, cathayNav = null, holdSessions = 1,
  matchLabelSessions = holdSessions, includeHorizonChoice = false, additionalFeatures = null, includeTail = false }) {
  if (!HORIZONS.includes(holdSessions) || (holdSessions !== 1 && !cathayNav) ||
      (includeHorizonChoice && (holdSessions !== 5 || matchLabelSessions !== 5)) ||
      (includeTail && holdSessions !== 1 && !includeHorizonChoice)) throw new Error("Extended waits need matched Cathay labels");
  const predictor = holdSessions === 1 ? prepareNextModel(market, PREMIUM) : null;
  let observations = predictor ? predictor.annotate(rows) : rows;
  const terms = { labelLag: holdSessions, matchLag: matchLabelSessions, additionalFeatures };
  const paired = cathayNav && prepareCathayTransfer(rows, market, cathayNav, PREMIUM, terms);
  const pairedZero = paired && prepareCathayTransfer(rows, market, cathayNav, 0, terms);
  const rules = holdSessions === 1 ? { ...RULES } : { blind: RULES.blind, priorDrop: RULES.priorDrop };
  const pairedRules = Object.fromEntries(PAIR_KEYS.map((key) => [key, ({ nextEntryForecasts }) => nextEntryForecasts?.[key] > EPS]));
  const modelKeys = holdSessions === 1 ? [...MODEL_KEYS] : [];
  if (paired) {
    observations = observations.map((row, i) => ({ ...row, zeroCostForecasts: pairedZero.observations[i].nextEntryForecasts,
      nextEntryForecasts: { ...row.nextEntryForecasts, ...paired.observations[i].nextEntryForecasts } }));
    Object.assign(rules, pairedRules);
    modelKeys.push(...PAIR_KEYS);
  }
  if (includeHorizonChoice) {
    const prepareAll = (cost, five) => Object.fromEntries(HORIZONS.map((lag) => [lag, lag === 5 ? five :
      prepareCathayTransfer(rows, market, cathayNav, cost, { labelLag: lag, matchLag: 5, additionalFeatures })]));
    const net = prepareAll(PREMIUM, paired), zero = prepareAll(0, pairedZero);
    observations = observations.map((row, i) => ({ ...row,
      horizonNet: Object.fromEntries(HORIZONS.map((lag) => [lag, net[lag].observations[i].nextEntryForecasts])),
      horizonZero: Object.fromEntries(HORIZONS.map((lag) => [lag, zero[lag].observations[i].nextEntryForecasts]))
    }));
  }
  const budgetSizes = [...new Set([protocol.budgetCents, 2 * CAP, 4 * CAP])];
  const sweepLanes = { all: [], recent: [] };
  const byCapacity = Object.fromEntries(["announced", "constant200"].map((mode) => {
    const days = configureCapacity(observations, protocol, mode)
      .map((row) => ({ ...row, grossCents: mode === "constant200" ? CAP : row.grossCents }));
    const score = (lots, budgetCents, era, payday) => {
      if (!lots.length) return null;
      const dates = new Set(lots.map(({ date }) => date));
      const plan = days.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1)
        .map((row, i) => ({ ...row, i, deposit: dates.has(row.date) }));
      const sizing = { ...protocol, budgetCents };
      if (includeHorizonChoice) sweepLanes[era].push({ plan, protocol: sizing, key: `${mode}/${payday}/${budgetCents}` });
      const base = evaluateFillRules(plan, sizing, rules, modelKeys, PREMIUM, holdSessions);
      const zeroPlan = () => plan.map((row) => ({ ...row, nextEntryForecasts: row.zeroCostForecasts }));
      return { ...base, ...(includeTail && holdSessions === 1 ? { tail: { net: evaluateTailRules(plan, sizing, rules),
        ...(paired ? { zeroCostPaired: evaluateTailRules(zeroPlan(), sizing, pairedRules, 0) } : {}) } } : {}),
        ...(paired ? { zeroCostPaired: evaluateFillRules(zeroPlan(), sizing, pairedRules, PAIR_KEYS, 0, holdSessions) } : {}),
        ...(includeHorizonChoice ? { chooseHorizon: {
          net: evaluateHorizonChoice(plan, sizing, PREMIUM, (row, lag) => row.horizonNet[lag]),
          zero: evaluateHorizonChoice(plan, sizing, 0, (row, lag) => row.horizonZero[lag])
        }, ...(includeTail ? { tailHorizons: {
          net: auditTailHorizons(plan, sizing, PREMIUM, (row, lag) => row.horizonNet[lag]),
          zero: auditTailHorizons(plan, sizing, 0, (row, lag) => row.horizonZero[lag])
        } } : {}) } : {}) };
    };
    return [mode, budgetSizes.map((budgetCents) => ({ budgetCents, bySchedule: Object.fromEntries(PAYDAYS.map((day) => {
      const lots = fundingDates(days, day).filter(({ scheduledDate, index }) => scheduledDate >= from && days[index + protocol.waitSessions]);
      return [day, { all: score(lots, budgetCents, "all", day),
        recent: score(lots.filter(({ scheduledDate }) => scheduledDate >= recentFrom), budgetCents, "recent", day) }];
    })) }))];
  }));
  return { scope: "prior_close_forecasts_at_earliest_fill_assumed_headroom_not_a_live_signal",
    holdSessions, matchLabelSessions, premiumBps: PREMIUM, training: predictor?.diagnostics() ?? null,
    ...(paired ? { pairedTraining: paired.training } : {}),
    ...(includeHorizonChoice ? { costBreakpoints: Object.fromEntries(Object.entries(sweepLanes).map(([era, lanes]) =>
      [era, lanes.length ? sweepHorizonCosts(lanes) : null])) } : {}), byCapacity };
}

function matchedVolatilityInputs(byDate, variant, { interactions = false } = {}) {
  if (!["price", "implied", "realized"].includes(variant)) throw new Error("Unknown volatility variant");
  return ({ date, priorCloseDate }, price) => {
    const sample = byDate.get(date);
    if (sample && sample.priorCloseDate !== priorCloseDate) throw new Error("Volatility ranks must use the paired prior close");
    const implied = sample?.vxnRanks?.[1], realized = sample?.realizedRanks?.[1];
    if (![implied, realized].every(Number.isFinite)) return null;
    const ranks = variant === "price" ? [] : [variant === "implied" ? implied : realized];
    if (!interactions) return ranks;
    if (!Array.isArray(price) || price.length !== 5 || !price.every(Number.isFinite)) throw new Error("Need five causal price features");
    return interactionInputs(price, ranks).at(-1).slice(price.length);
  };
}

function auditSouthernVolatilityContrast(inputs, observations, { interactions = false } = {}) {
  const { rows, market, cathayNav } = inputs;
  if (!observations.length || !cathayNav?.length) throw new Error("Need archived VXN and Cathay NAV for the paired volatility test");
  const dated = [...cathayTrainingRows(cathayNav, market), ...rows];
  const tagged = realizedRankAnnotator(market)(withVxnRanks(dated, market, observations));
  const byDate = new Map(tagged.map((row) => [row.date, row]));
  if (byDate.size !== tagged.length) throw new Error("Training and Southern evaluation dates cannot overlap");
  const variants = Object.fromEntries(["price", "implied", "realized"].map((variant) => [variant,
    auditSouthernFillForecast({ ...inputs, holdSessions: 5, matchLabelSessions: 5, includeHorizonChoice: true,
      additionalFeatures: matchedVolatilityInputs(byDate, variant, { interactions }) })]));
  const lanesAt = (report, era, cost) => Object.values(report.byCapacity).flatMap((sizes) => sizes.flatMap(({ bySchedule }) =>
    Object.values(bySchedule).map((r) => r[era]?.chooseHorizon?.[cost]?.results ?? null)));
  const increments = Object.fromEntries(["all", "recent"].map((era) => [era, Object.fromEntries(["net", "zero"].map((cost) => {
    const base = lanesAt(variants.price, era, cost);
    return [cost, Object.fromEntries(["implied", "realized"].map((name) => {
      const candidate = lanesAt(variants[name], era, cost);
      return [name, Object.fromEntries(PAIR_KEYS.map((key) => {
        const compared = base.flatMap((r, i) => {
          const a = r?.[key], b = candidate[i]?.[key];
          if (a?.eligible !== b?.eligible) throw new Error("Volatility comparison requires common eligible dates");
          return Number.isFinite(a?.edgePercent) && Number.isFinite(b?.edgePercent) ? [b.edgePercent - a.edgePercent] : [];
        });
        return [key, { comparableLanes: compared.length, minPoints: compared.length ? Math.min(...compared) : null,
          maxPoints: compared.length ? Math.max(...compared) : null }];
      }))];
    }))];
  }))]));
  return { scope: "matched_lagged_volatility_at_modeled_fills_not_receipt_evidence", volatilityRankSessions: 504,
    featureSet: interactions ? "fixed_price_and_volatility_interactions" : "linear_rank_increment",
    lagBehindLatestKnownUsClose: 1, variantTraining: "shared_complete_cases", increments, variants };
}

module.exports = { planHolds, scoreHolds, evaluateFillRules, evaluateHorizonChoice, auditSouthernFillForecast, prepareCathayTransfer,
  sweepHorizonCosts, matchedVolatilityInputs, auditSouthernVolatilityContrast, planTailHolds, evaluateTailRules, exactTailHorizonBound,
  auditTailHorizons, auditTailDatePlacebo, tailActionDetails, tailVisitDetails };
