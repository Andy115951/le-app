const { configureCapacity } = require("./qdii-southern-terms-replay");
const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { buildTransferCohort, LOT_CENTS, FUNDS } = require("./top-up-capacity-label-transfer");
const { MODELED_CAP_CENTS } = require("./top-up-capacity-training-labels");
const { buildWideBoundLanes } = require("./top-up-actionable-wide-bound");
const { cutoffCostBasis, weakestCutoffFee, weakestCutoffWithMissLimit } = require("./top-up-cutoff-friction");
const { solveConvexCeiling } = require("./top-up-joint-convex");
const { solveAccessConvex } = require("./top-up-access-convex");
const { auditCutoffRegret, solveCutoffRegret, summarizeCutoffPolicy } = require("./top-up-cutoff-regret");
const { solveQuotaPathBound, evaluateQuotaPath, describeQuotaPath } = require("./top-up-quota-path-bound");
const { auditRollingCutoffWeights } = require("./top-up-cutoff-roll");
const { auditOnlineCutoffWeights } = require("./top-up-cutoff-online");
const { auditCutoffFeeEnvelope } = require("./top-up-cutoff-fee-envelope");
const { auditCutoffMissEnvelope } = require("./top-up-cutoff-miss-envelope");
const { auditArrivalVote } = require("./top-up-arrival-vote");

const EPS = 1e-8, ACCESS = [0, 1], LOT = LOT_CENTS;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const net = ({ grossPayoff, movedPayoff }, premium = 10) => grossPayoff - movedPayoff * premium / (10000 + premium);

function quotaGuardLag({ lag, row, lot, protocol, guard }) {
  if (!lag || !guard) return lag;
  if (guard === "match200") return row.grossCents === MODELED_CAP_CENTS ? lag : 0;
  if (guard === "keepFirstFill") {
    const buyable = (balance) => {
      const amount = Math.min(balance, row.headroom);
      return amount >= row.minOrderCents ? amount : 0;
    };
    const immediate = lot - Math.floor(lot * protocol.reservePercent / 100);
    return buyable(lot) === buyable(immediate) ? lag : 0;
  }
  throw new Error("Unsupported extra subscription quota guard");
}

function buildCohortPanel({ id, endpoints, capacity, receipts, protocol, validateEndpointPrices = true, guard,
  maxReservePercent = 100, premium = 10 }) {
  const months = receipts.map(({ nominal }) => nominal.slice(0, 7));
  const keys = Object.keys(endpoints[0].edges);
  if (endpoints.some(({ mark, fundingMonths }) => mark !== capacity.at(-1).date ||
      fundingMonths.length !== months.length || fundingMonths.some((x, i) => x !== months[i]))) {
    throw new Error("Mixed-cutoff cohorts must use the original endpoint months and mark");
  }
  const costs = (key) => ({ ...protocol, reservePercent: Math.min(maxReservePercent,
    /^split(25|50|75):/.test(key) ? Number(key.slice(5, 7)) : protocol.reservePercent) });
  const delays = endpoints.map(({ waitsByRule }, offset) => {
    const starts = new Map(receipts.map(({ index }, i) => [capacity[index + offset].date, i]));
    return Object.fromEntries(keys.map((key) => {
      const row = Array(months.length).fill(0);
      for (const { date, lag } of waitsByRule[key]) {
        const i = starts.get(date);
        if (i === undefined || row[i] || !Number.isInteger(lag) || lag <= 0 || lag > protocol.waitSessions) {
          throw new Error("An endpoint wait must match one funded extra lot");
        }
        row[i] = quotaGuardLag({ lag, row: capacity[receipts[i].index + offset], lot: LOT, protocol: costs(key), guard });
      }
      return [key, row];
    }));
  });
  const lanes = receipts.map(({ index }, i) => ACCESS.map((offset) => {
    const start = index + offset, end = receipts[i + 1]?.index ?? capacity.length;
    const days = capacity.slice(start, end).map((row, j) => ({ ...row, i: j, deposit: !j }));
    const basis = cutoffCostBasis(days, LOT, protocol, [0]), cache = new Map();
    const payoff = Object.fromEntries(keys.map((key) => {
      const lag = delays[offset][key][i], config = costs(key), memo = `${config.reservePercent}:${lag}`;
      if (!cache.has(memo)) cache.set(memo, net(cutoffCostBasis(days, LOT, config, [lag]), premium));
      return [key, cache.get(memo)];
    }));
    return { weight: basis.weight, payoff };
  }));
  const panel = { id, lanes, months, execution: { capacity, delays, costs, receipts }, expectedWaits(weights) {
    const byAccess = Array.isArray(weights) ? weights : [weights, weights];
    return byAccess.map((row, offset) => sum(Object.entries(row).map(([key, weight]) =>
      weight * delays[offset][key].filter(Boolean).length)));
  }, reprice(witness, weights, access, positions = months.map((_, i) => i)) {
    const missed = new Set(witness.missed);
    const starts = new Set(positions.map((index, i) => receipts[index].index + Number(missed.has(i))));
    const days = capacity.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
    return sum(Object.entries(weights).map(([key, weight]) => {
      const lags = positions.map((index, i) => {
        const offset = Number(missed.has(i));
        return i === witness.cancelled || (access !== undefined && access !== offset) ? 0 : delays[offset][key][index];
      });
      const basis = cutoffCostBasis(days, LOT, costs(key), lags);
      return weight * net(basis, premium) / basis.weight;
    }));
  } };
  for (const offset of validateEndpointPrices ? ACCESS : []) {
    const edges = scenarioEdges(panel, keys, offset ? months.map((_, i) => i) : [], null);
    if (keys.some((key) => Math.abs(edges[key] - endpoints[offset].edges[key]) > EPS)) {
      throw new Error("Monthly replay does not reconstruct all endpoint policy edges");
    }
  }
  return panel;
}

function scenarioEdges(panel, keys, missed, cancelled, access) {
  const late = new Set(missed), selected = panel.lanes.map((pair, i) => pair[Number(late.has(i))]);
  const weight = sum(selected.map((lane) => lane.weight));
  return Object.fromEntries(keys.map((key) => [key,
    sum(selected.map((lane, i) => i === cancelled || (access !== undefined && access !== Number(late.has(i))) ?
      0 : lane.payoff[key])) / weight]));
}

function worstWitness(panels, weights, cancelOne, maxMissed = null) {
  let worst = null;
  for (const panel of panels) {
    const parts = Array.isArray(weights) ? weights.map((row) => Object.entries(row)) : ACCESS.map(() => Object.entries(weights));
    const mixed = panel.lanes.map((pair) => pair.map(({ weight, payoff }, access) => ({ weight, movedPayoff: 0,
      grossPayoff: sum(parts[access].map(([key, fraction]) => fraction * payoff[key])) })));
    const slots = cancelOne ? [null, ...panel.months.map((_, i) => i)] : [null];
    for (const cancelled of slots) {
      const result = maxMissed === null ? weakestCutoffFee(mixed, 0, cancelled) :
        weakestCutoffWithMissLimit(mixed, 0, cancelled, maxMissed);
      if (!worst || result.edgePercent < worst.edgePercent) worst = { panel, ...result };
    }
  }
  return worst;
}

function describeWitness({ panel, missed, cancelled }) {
  return { panel: panel.id, missed: missed.map((i) => panel.months[i]),
    cancelled: cancelled === null ? null : panel.months[cancelled] };
}

function checkWitnessPrice(witness, weights) {
  if (!witness.panel.reprice) return;
  const repriced = Array.isArray(weights) ? sum(weights.map((row, access) => witness.panel.reprice(witness, row, access))) :
    witness.panel.reprice(witness, weights);
  if (Math.abs(repriced - witness.edgePercent) > EPS) throw new Error("The mixed-policy lower witness does not reconcile to the full queue");
}

function withGrossQuota(capacity, grossCents) {
  if (!Number.isSafeInteger(grossCents) || grossCents < 0) throw new Error("Modeled gross quota must be a nonnegative cent amount");
  return capacity.map((row) => {
    const ordinaryCents = row.grossCents - row.headroom;
    if (!Number.isSafeInteger(ordinaryCents) || ordinaryCents < 0 || ordinaryCents > grossCents) {
      throw new Error("A flat-quota comparison must preserve the dated ordinary fills");
    }
    return { ...row, grossCents, headroom: grossCents - ordinaryCents };
  });
}

function fixedPlanTransferAttribution({ market, southern, wide, protocol, policies }) {
  const prices = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const indexMarks = (capacity) => capacity.map((row) => {
    const nav = prices.get(row.date);
    if (!(nav > 0)) throw new Error("Counterfactual pricing needs exact same-day index closes");
    return { ...row, nav };
  });
  const flat = withGrossQuota(southern.capacity, MODELED_CAP_CENTS);
  const scenarios = { announcedNav: southern.capacity, announcedIndex: indexMarks(southern.capacity),
    flatNav: flat, flatIndex: indexMarks(flat) };
  const cases = wide.filter((lane) => lane.panel === "southern" && lane.id.endsWith(":0"));
  const sets = Object.fromEntries(Object.entries(scenarios).map(([caseName, capacity]) => [caseName,
    cases.map((early) => {
      const id = early.id.slice(0, -2), late = wide.find((lane) => lane.id === id + ":1");
      return buildCohortPanel({ id, endpoints: [early, late], capacity, receipts: southern.receipts, protocol,
        validateEndpointPrices: caseName === "announcedNav" });
    })]));
  const score = (witness, weights) => Array.isArray(weights) ? sum(weights.map((p, a) => witness.panel.reprice(witness, p, a))) :
    witness.panel.reprice(witness, weights);
  return Object.fromEntries(Object.entries(policies).map(([key, weights]) => {
    const original = worstWitness(sets.announcedNav, weights, true);
    const result = Object.fromEntries(Object.entries(sets).map(([name, panels]) => {
      const worst = worstWitness(panels, weights, true), panel = panels.find(({ id }) => id === original.panel.id);
      const replay = { ...original, panel };
      checkWitnessPrice(worst, weights);
      return [name, { sameSchedulePercent: score(replay, weights), weakestPercent: worst.edgePercent, worst: describeWitness(worst) }];
    }));
    if (Math.abs(result.announcedNav.sameSchedulePercent - original.edgePercent) > EPS) {
      throw new Error("Fixed-schedule pricing must reproduce the original announced-NAV outcome");
    }
    const value = (name) => result[name].sameSchedulePercent;
    return [key, { ...result, sameScheduleEffects: {
      quotaAtIndexPoints: value("announcedIndex") - value("flatIndex"),
      navAtFlatQuotaPoints: value("flatNav") - value("flatIndex"),
      jointInteractionPoints: value("announcedNav") - value("announcedIndex") - value("flatNav") + value("flatIndex")
    } }];
  }));
}

function auditQuotaGuard({ southern, wide, protocol, policies }) {
  const cases = wide.filter((lane) => lane.panel === "southern" && lane.id.endsWith(":0"));
  const variants = { original: {}, match200: { guard: "match200" }, keepFirstFill: { guard: "keepFirstFill" },
    maxTailQuarter: { maxReservePercent: 25 } };
  const panels = Object.fromEntries(Object.entries(variants).map(([name, options]) => [name, cases.map((early) => {
    const id = early.id.slice(0, -2), late = wide.find((lane) => lane.id === id + ":1");
    return buildCohortPanel({ id, endpoints: [early, late], ...southern, protocol,
      validateEndpointPrices: name === "original", ...options });
  })]));
  const score = (cohorts, weights, cancelOne) => {
    const witness = worstWitness(cohorts, weights, cancelOne);
    checkWitnessPrice(witness, weights);
    return { edgePercent: witness.edgePercent, ...describeWitness(witness) };
  };
  return { scope: "fixed_earlier_fit_with_causal_quota_veto_or_smaller_tail",
    exactCapMonthsByAccess: ACCESS.map((offset) => southern.receipts
      .filter(({ index }) => southern.capacity[index + offset].grossCents === MODELED_CAP_CENTS).length),
    policies: Object.fromEntries(Object.entries(policies).map(([key, weights]) => [key,
      Object.fromEntries(Object.entries(panels).map(([name, sample]) => [name, {
        allCutoffs: score(sample, weights, false), oneSharedSkip: score(sample, weights, true),
        expectedWaits: Object.fromEntries(sample.map((panel) => [panel.id, panel.expectedWaits(weights)]))
      }]))])) };
}

function quotaTrainingPanels({ earlier, wide, protocol, wideByCap = null }) {
  const receipts = earlier.receipts;
  return Object.fromEntries([MODELED_CAP_CENTS, 40000, 100000].map((cap) => [cap, FUNDS.map((fund, i) => {
    const id = `transfer:${fund}`;
    const replay = wideByCap?.[cap] ?? wide;
    const endpoints = ACCESS.map((offset) => replay.find(({ id: title }) => title === `${id}:${offset}`));
    return buildCohortPanel({ id: id + ":cap" + cap, endpoints, receipts, protocol,
      capacity: withGrossQuota(earlier.capacity[i], cap), validateEndpointPrices: cap === MODELED_CAP_CENTS || Boolean(wideByCap?.[cap]) });
  })]));
}

function auditQuotaTraining({ panels, keys, byCap, priorRegret, redecided = false }) {
  const training = Object.values(byCap).flat();
  const southern = panels.filter(({ id }) => id.startsWith("southern:"));
  const helpers = { scenarioEdges, worstWitness, checkWitnessPrice };
  const describe = (sample, weights) => summarizeCutoffPolicy(sample, keys, weights, true, helpers);
  const budgets = [0, 5].map((bps) => {
    const lossLimit = bps / 100;
    const originalWeights = priorRegret.budgets.find((entry) => entry.bps === bps).earlierOnly.fit.weights;
    const fit = solveCutoffRegret(training, keys, true, { ...helpers, lossLimit });
    const southernResult = describe(southern, fit.weights);
    return { bps, fit, oldFitUnderQuotaStress: describe(training, originalWeights),
      southern: { ...southernResult, respectedLimit: southernResult.worstEdgeVersusEarliestPercent >= -lossLimit - EPS } };
  });
  const maximin = solveSharedCutoffBound(training, keys, true);
  const maximinSouthern = describe(southern, maximin.weights);
  return { scope: redecided ? "quota_specific_decisions_with_settled_earlier_only_weights" :
    "historical_quota_stress_for_frozen_release_schedules_and_earlier_only_weights",
    modeledGrossCapsCents: Object.keys(byCap).map(Number), cohorts: training.map(({ id, months }) => ({ id, months: months.length })),
    maximin, maximinSouthern, budgets };
}

function auditQuotaPaths({ byCap, receipts, keys, southern, constantFit }) {
  const states = Object.keys(byCap).map(Number).flatMap((grossCents) => ACCESS.map((access) => ({ grossCents, access })));
  const panels = FUNDS.map((fund, fundIndex) => {
    const sources = states.map(({ grossCents }) => byCap[grossCents][fundIndex]), [first] = sources;
    const lanes = first.months.map((_, i) => states.map(({ access }, k) => sources[k].lanes[i][access]));
    return { id: "transfer:" + fund, months: first.months, states, lanes, reprice(witness, weights) {
      const starts = new Set(receipts.map(({ index }, i) => index + states[witness.states[i]].access));
      let month = 0;
      const days = first.execution.capacity.map((row, i) => {
        while (receipts[month + 1]?.index <= i) month++;
        const other = sources[witness.states[month]].execution.capacity[i];
        if (row.date !== other.date || row.nav !== other.nav || row.grossCents - row.headroom !== other.grossCents - other.headroom) {
          throw new Error("Switching quota cannot change dates, NAV or ordinary fills");
        }
        return { ...other, i, deposit: starts.has(i) };
      });
      return sum(Object.entries(weights).map(([key, fraction]) => {
        const lags = receipts.map((_, i) => i === witness.cancelled ? 0 :
          sources[witness.states[i]].execution.delays[states[witness.states[i]].access][key][i]);
        const basis = cutoffCostBasis(days, LOT, first.execution.costs(key), lags);
        return fraction * net(basis) / basis.weight;
      }));
    } };
  });
  const run = (cancelOne) => {
    const prior = evaluateQuotaPath(panels, constantFit.weights, cancelOne);
    const refitted = solveQuotaPathBound(panels, keys, cancelOne);
    const actual = worstWitness(southern, refitted.weights, cancelOne);
    checkWitnessPrice(actual, refitted.weights);
    return { priorFitUnderVariableQuotas: { edgePercent: prior.edgePercent, ...describeQuotaPath(prior) },
      refitted, southern: { edgePercent: actual.edgePercent, ...describeWitness(actual) } };
  };
  return { scope: "hypothetical_monthly_quota_access_paths_before_independent_southern_replay",
    statesPerMonth: states, monthsPerFund: receipts.length, allCutoffs: run(false), oneSharedSkip: run(true) };
}

function solveSharedCutoffBound(panels, keys, cancelOne, { routed = false, pivotOptions, maxMissed = null } = {}) {
  const scenarios = [], seen = new Set();
  const add = ({ panel, missed, cancelled }) => {
    const id = `${panel.id}:${missed.join(",")}:${cancelled}`;
    if (seen.has(id)) throw new Error("A separating schedule must extend the active set");
    seen.add(id);
    const edges = routed ? ACCESS.map((access) => scenarioEdges(panel, keys, missed, cancelled, access)) :
      scenarioEdges(panel, keys, missed, cancelled);
    scenarios.push({ panel: panel.id, missed, cancelled, edges });
  };
  for (const panel of panels) for (const offset of ACCESS) {
    if (offset && maxMissed !== null && maxMissed < panel.months.length) continue;
    add({ panel, missed: offset ? panel.months.map((_, i) => i) : [], cancelled: null });
  }
  const byId = new Map(panels.map((panel) => [panel.id, panel]));
  for (let iteration = 0; iteration < 500; iteration++) {
    const result = routed ? solveAccessConvex(keys, scenarios.map(({ edges }) => edges)) :
      solveConvexCeiling(Object.fromEntries(keys.map((key) => [key, scenarios.map(({ edges }) => edges[key])])), pivotOptions);
    const witness = worstWitness(panels, result.weights, cancelOne, maxMissed);
    if (Math.abs(result.upperPercent - witness.edgePercent) <= EPS) {
      checkWitnessPrice(witness, result.weights);
      const certificate = result.scenarioWeights.flatMap((weight, i) => {
        if (weight <= EPS) return [];
        const scenario = scenarios[i], panel = byId.get(scenario.panel);
        const states = routed ? ACCESS : [undefined];
        if (panel.reprice && states.some((access) => keys.some((key) => Math.abs(
          panel.reprice(scenario, { [key]: 1 }, access) - (routed ? scenario.edges[access][key] : scenario.edges[key])) > EPS))) {
          throw new Error("A supporting upper-certificate scenario does not reconcile to the full queue");
        }
        return [{ weight, ...describeWitness({ ...scenario, panel }) }];
      });
      return { casesCheckedByOptimizer: scenarios.length, weights: result.weights,
        achievedPercent: witness.edgePercent, upperPercent: result.upperPercent, worst: describeWitness(witness),
        certificate };
    }
    add(witness);
  }
  throw new Error("Common-cutoff mixture failed to certify within the iteration limit");
}

function auditSharedCutoffBound({ report, rows, protocol, transfer, includeAccessRouting = false, includeCutoffRegret = false,
  includeRegretBudget = false, includeTransferAttribution = false, includeQuotaGuard = false, includeQuotaTraining = false,
  quotaTransferReports = null, includeQuotaPaths = false, includeRollingCutoffs = false, includeOnlineCutoffs = false,
  includeFeeEnvelope = false, includeMissEnvelope = false, includeArrivalVote = false }) {
  if (!transfer) throw new Error("The common-cutoff bound needs all three earlier fund valuations");
  const wide = buildWideBoundLanes(report, true);
  const earlier = buildTransferCohort({ ...transfer, from: report.actionableNetTransfer.frozen.from,
    through: report.actionableNetTransfer.frozen.through });
  const southern = { capacity: configureCapacity(rows, protocol, "announced"),
    receipts: actionablePaydaySchedule(rows, rows[0].date, rows.at(-1).date, { accessOffset: 1 }) };
  if ((includeAccessRouting || includeCutoffRegret || includeFeeEnvelope || includeMissEnvelope || includeArrivalVote) &&
      earlier.capacity[0].at(-1).date >= rows[0].date) {
    throw new Error("The earlier mixture training must settle before Southern validation begins");
  }
  const buildPanels = (premium) => wide.filter((lane) => lane.id.endsWith(":0")).map((base) => {
    const id = base.id.slice(0, -2), counterpart = wide.find((lane) => lane.id === id + ":1");
    const cohort = base.panel === "southern" ? southern :
      { receipts: earlier.receipts, capacity: earlier.capacity[FUNDS.indexOf(id.split(":")[1])] };
    return buildCohortPanel({ id, endpoints: [base, counterpart], protocol, ...cohort, premium, validateEndpointPrices: premium === 10 });
  });
  const panels = buildPanels(10);
  const keys = Object.keys(wide[0].edges);
  const base = { scope: "shared_cutoff_schedule_and_optional_shared_skipped_wait_whole_rule_mixture",
    candidates: keys.length, cohorts: panels.map(({ id, months }) => ({ id, months: months.length })),
    allCutoffs: solveSharedCutoffBound(panels, keys, false),
    oneSharedSkip: solveSharedCutoffBound(panels, keys, true) };
  if (includeRollingCutoffs) {
    const solve = (sample, names, cancelOne) => solveSharedCutoffBound(sample, names, cancelOne,
      { pivotOptions: { strongestPivot: true, tolerance: 1e-10 } });
    const helpers = { solve, worstWitness, checkWitnessPrice };
    base.rollingCutoffWeights = Object.fromEntries(["transfer", "southern"].map((name) => [name,
      auditRollingCutoffWeights(panels.filter(({ id }) => id.startsWith(name + ":")), keys, helpers)]));
  }
  if (includeOnlineCutoffs) {
    base.onlineCutoffWeights = Object.fromEntries(["transfer", "southern"].map((name) => [name,
      auditOnlineCutoffWeights(panels.filter(({ id }) => id.startsWith(name + ":")), keys, { worstWitness, checkWitnessPrice })]));
  }
  if (includeFeeEnvelope) {
    const solve = (sample, names, cancelOne) => solveSharedCutoffBound(sample, names, cancelOne,
      { pivotOptions: { strongestPivot: true, tolerance: 1e-10 } });
    base.feeEnvelope = auditCutoffFeeEnvelope((premium) => premium === 10 ? panels : buildPanels(premium), keys,
      { solve, worstWitness, checkWitnessPrice }, base);
  }
  if (includeMissEnvelope) {
    const solve = (sample, names, cancelOne, maxMissed) => {
      let failure;
      for (const pivotOptions of [{ tolerance: 1e-10 }, { tolerance: 1e-9 }, { strongestPivot: true, tolerance: 1e-9 }]) {
        try {
          return solveSharedCutoffBound(sample, names, cancelOne, { maxMissed, pivotOptions });
        } catch (error) {
          if (!/solver did not converge|Primal weights are infeasible|scenario certificate does not match/.test(error.message)) throw error;
          failure = error;
        }
      }
      throw failure;
    };
    base.missEnvelope = auditCutoffMissEnvelope(panels, keys, { solve, worstWitness, checkWitnessPrice });
  }
  if (includeArrivalVote) base.arrivalVote = auditArrivalVote(panels, LOT, { worstWitness, checkWitnessPrice });
  if (includeCutoffRegret) base.regret = auditCutoffRegret(panels, keys, { scenarioEdges, worstWitness, checkWitnessPrice, includeRegretBudget });
  if (includeQuotaTraining) {
    const priorRegret = base.regret?.oneSharedSkip;
    if (!priorRegret?.budgets) throw new Error("Quota stress requires the earlier settled regret-budget fit");
    base.quotaTraining = auditQuotaTraining({ panels, keys, byCap: quotaTrainingPanels({ earlier, wide, protocol }), priorRegret });
    if (quotaTransferReports) {
      const wideByCap = Object.fromEntries([40000, 100000].map((cap) => [cap, buildWideBoundLanes(quotaTransferReports[cap], true, cap)]));
      const countChanges = (lane, alt) => keys.reduce((sum, key) => sum +
        Number(JSON.stringify(lane.waitsByRule[key]) !== JSON.stringify(alt.waitsByRule[key])), 0);
      const changedPoliciesByCap = Object.fromEntries(Object.entries(wideByCap).map(([cap, replay]) => [cap,
        ACCESS.map((offset) => {
          // Transfer decisions use a common calendar; the named fund affects valuation only.
          const id = "transfer:cathay:" + offset;
          return countChanges(wide.find((row) => row.id === id), replay.find((row) => row.id === id));
        })]));
      const byCap = quotaTrainingPanels({ earlier, wide, protocol, wideByCap });
      base.quotaRedecision = { ...auditQuotaTraining({ panels, keys, byCap, priorRegret, redecided: true }), changedPoliciesByCap };
      if (includeQuotaPaths) base.quotaPaths = auditQuotaPaths({ byCap, receipts: earlier.receipts, keys,
        southern: panels.filter(({ id }) => id.startsWith("southern:")), constantFit: base.quotaRedecision.maximin });
    }
  }
  if (!includeAccessRouting) return base;
  const solve = (p, cancelOne) => solveSharedCutoffBound(p, keys, cancelOne, { routed: true });
  const earlierPanels = panels.filter(({ id }) => id.startsWith("transfer:"));
  const southernPanels = panels.filter(({ id }) => id.startsWith("southern:"));
  const transferWeights = (cancelOne) => {
    const trained = solve(earlierPanels, cancelOne), witness = worstWitness(southernPanels, trained.weights, cancelOne);
    checkWitnessPrice(witness, trained.weights);
    return { earlier: trained, southern: { edgePercent: witness.edgePercent, ...describeWitness(witness) } };
  };
  const accessRouting = { allCutoffs: solve(panels, false), oneSharedSkip: solve(panels, true),
    earlierWeightsOnSouthern: { allCutoffs: transferWeights(false), oneSharedSkip: transferWeights(true) } };
  if (!includeTransferAttribution && !includeQuotaGuard) return { ...base, accessRouting };
  const budgets = base.regret?.oneSharedSkip?.budgets;
  if (!budgets) throw new Error("Transfer diagnostics require the settled earlier loss-budget fits");
  const policies = { zeroBudget: budgets[0].earlierOnly.fit.weights, fiveBpsBudget: budgets[1].earlierOnly.fit.weights,
    accessRouting: accessRouting.earlierWeightsOnSouthern.oneSharedSkip.earlier.weights };
  return { ...base, accessRouting,
    ...(includeTransferAttribution ? { transferAttribution: fixedPlanTransferAttribution({ market: transfer.market,
      southern, wide, protocol, policies }) } : {}),
    ...(includeQuotaGuard ? { quotaGuard: auditQuotaGuard({ southern, wide, protocol, policies }) } : {}) };
}

module.exports = { auditSharedCutoffBound, solveSharedCutoffBound, scenarioEdges, worstWitness, checkWitnessPrice,
  fixedPlanTransferAttribution, quotaGuardLag, withGrossQuota };
