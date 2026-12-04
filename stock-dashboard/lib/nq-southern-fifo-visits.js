const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");
const { fillBand } = require("./top-up-review-stage-delay-bound");
const { solveFifoCorridor } = require("./nq-southern-fifo-ceiling");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const EPS = 1e-8, PREMIUM = 10;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const money = (n) => Number.isSafeInteger(n) && n >= 0;
const positive = (n) => n > 0;
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function visitBlockOptions(rows, base, delay, premiumBps) {
  const principal = sum(base);
  if (principal === 0) return [{ visits: 0, netUnits: 0, amounts: [...base] }];
  if (principal > 1000000 || rows.some(({ nav, headroom, minOrderCents }, i) =>
    !Number.isFinite(nav) || !(nav > 0) || (!money(headroom) && headroom !== Infinity) ||
    !money(minOrderCents) || !minOrderCents || !money(base[i]) || base[i] > headroom ||
    (base[i] > 0 && base[i] < minOrderCents))) throw new Error("Use valid FIFO cent-valued capacity and baseline orders");
  // Once order days are fixed the dated cash flow is integral in the common monetary quantum.
  const quantum = rows.reduce((q, r, i) => gcd(gcd(gcd(q, base[i]), Math.min(principal, r.headroom)), r.minOrderCents), principal);
  const baseline = base.map((amount) => amount / quantum);
  let held = 0;
  const prefix = baseline.map((amount) => (held += amount));
  let prior = [{ floor: 0, ceiling: 0, values: Float64Array.of(0) }];
  const back = rows.map((row, i) => {
    const ceiling = prefix[i], floor = i === rows.length - 1 ? principal / quantum : prefix[i - delay] ?? 0;
    const minimum = row.minOrderCents / quantum, maximum = Math.min(principal, row.headroom) / quantum;
    const fullSlope = 1 / row.nav, movedSlope = fullSlope * 10000 / (10000 + premiumBps);
    const next = Array(prior.length + 1).fill(null), orders = Array(next.length).fill(null);
    for (let k = 0; k < next.length; k++) {
      const skip = prior[k], add = prior[k - 1];
      if (!skip && !add) continue;
      const values = new Float64Array(ceiling - floor + 1).fill(-Infinity), order = new Int32Array(values.length);
      if (skip) for (let spent = Math.max(floor, skip.floor); spent <= Math.min(ceiling, skip.ceiling); spent++) {
        values[spent - floor] = skip.values[spent - skip.floor];
      }
      if (add) {
        fillBand(add, values, order, ceiling, floor, minimum, Math.min(maximum, baseline[i]), fullSlope, 0);
        fillBand(add, values, order, ceiling, floor, Math.max(minimum, baseline[i] + 1), maximum, movedSlope,
          baseline[i] * (fullSlope - movedSlope));
      }
      if (values.some(Number.isFinite)) {
        next[k] = { floor, ceiling, values };
        orders[k] = order;
      }
    }
    while (next.length && !next.at(-1)) next.pop();
    prior = next;
    return { floor, orders };
  });
  return prior.flatMap((state, visits) => {
    if (!state) return [];
    let spent = principal / quantum, remaining = visits;
    const amounts = Array(rows.length);
    for (let i = rows.length - 1; i >= 0; i--) {
      const { floor, orders } = back[i];
      const count = orders[remaining]?.[spent - floor];
      if (!Number.isInteger(count)) throw new Error("Cannot replay exact FIFO order-count witness");
      amounts[i] = count * quantum;
      if (count > 0) remaining--;
      spent -= count;
    }
    if (spent !== 0 || remaining !== 0) throw new Error("The order-count witness must account for every cent and order");
    return [{ visits, netUnits: state.values[0] * quantum, amounts }];
  });
}

function changeCoverage(plan, baseline, cuts, blocks, budget, reference, sameCountEdge) {
  const baselineUnits = sum(baseline.map((n, i) => n / plan[i].nav));
  let states = [new Map([[0, 0]])];
  for (const [i, block] of blocks.entries()) {
    const base = baseline.slice(cuts[i], cuts[i + 1]);
    const units = sum(base.map((n, j) => n / plan[cuts[i] + j].nav));
    const options = [{ visits: base.filter(positive).length, changed: 0, gain: 0 }];
    for (const { visits, netUnits, amounts } of block) {
      if (amounts.some((n, j) => n !== base[j])) options.push({ visits, changed: 1, gain: netUnits - units });
    }
    const next = Array.from({ length: states.length + 1 }, () => new Map());
    for (const [k, byVisits] of states.entries()) for (const [used, gain] of byVisits) for (const choice of options) {
      const visits = used + choice.visits;
      if (visits > budget) continue;
      const bucket = next[k + choice.changed];
      const candidate = gain + choice.gain;
      if (candidate > (bucket.get(visits) ?? -Infinity)) bucket.set(visits, candidate);
    }
    states = next;
  }
  let best = 0;
  const upperEdgePercentByMaxChangedBlocks = states.map((byVisits) => {
    for (const gain of byVisits.values()) best = Math.max(best, gain);
    return 100 * best / baselineUnits;
  });
  if (Math.abs(upperEdgePercentByMaxChangedBlocks.at(-1) - sameCountEdge) > EPS) {
    throw new Error("Removing the changed-block limit must recover the same-order-count ceiling");
  }
  const first = upperEdgePercentByMaxChangedBlocks.findIndex((edge) => edge >= reference);
  return { referenceEdgePercent: reference, fundingBlocks: blocks.length,
    minimumChangedBlocksAtReference: first < 0 ? null : first, upperEdgePercentByMaxChangedBlocks };
}

function solveVisitCorridor(plan, baseline, delay, premiumBps, budgets, { reference = null } = {}) {
  if (!Number.isInteger(delay) || delay < 1 || !Number.isFinite(premiumBps) || premiumBps < 0 ||
      plan.length !== baseline.length || budgets.some((n) => !money(n) || n < baseline.filter(positive).length)) {
    throw new Error("Use a positive FIFO deadline and order-count budgets admitting the unchanged queue");
  }
  const cuts = [0, ...plan.flatMap(({ deposit }, i) => i > 0 && deposit &&
    baseline.slice(Math.max(0, i - delay), i).every((n) => n === 0) ? [i] : []), plan.length];
  const blocks = cuts.slice(1).map((end, i) =>
    visitBlockOptions(plan.slice(cuts[i], end), baseline.slice(cuts[i], end), delay, premiumBps));
  let found = new Map([[0, { value: 0, choices: [] }]]);
  for (const options of blocks) {
    const next = new Map();
    for (const [count, { value, choices }] of found) for (const opt of options) {
      const visits = count + opt.visits;
      if (visits > Math.max(...budgets)) continue;
      const units = value + opt.netUnits;
      if (!next.has(visits) || units > next.get(visits).value) next.set(visits, { value: units, choices: [...choices, opt] });
    }
    found = next;
  }
  const baseCount = baseline.filter(positive).length, total = sum(baseline);
  const unrestricted = solveFifoCorridor(plan, baseline, delay, premiumBps).edgePercent;
  const results = budgets.map((budget) => {
    const best = [...found].filter(([visits]) => visits <= budget)
      .reduce((a, b) => !a || b[1].value > a[1].value + EPS || (Math.abs(a[1].value - b[1].value) <= EPS && b[0] < a[0]) ? b : a, null);
    if (!best) throw new Error("The unchanged FIFO path is a feasible order-count witness");
    const [orders, witness] = best, amounts = witness.choices.flatMap((p) => p.amounts);
    let early = 0, delayed = 0;
    const prefix = [];
    for (const [i, value] of baseline.entries()) {
      early += value;
      prefix.push(early);
      delayed += amounts[i];
      if (delayed > early || delayed < (prefix[i - delay] ?? 0) || amounts[i] > plan[i].headroom ||
          (amounts[i] > 0 && amounts[i] < plan[i].minOrderCents)) throw new Error("Visit witness violates a FIFO or capacity constraint");
    }
    const price = costExposure(plan.map(({ nav }, i) => ({ date: i, nav, earliestCents: baseline[i], candidateCents: amounts[i] })));
    const edge = netEdge(100 * (price.candidateUnits / price.earliestUnits - 1),
      price.movedUnits / price.earliestUnits, 0, premiumBps, 0);
    if (delayed !== total || amounts.filter(positive).length !== orders || orders > budget ||
        Math.abs(witness.value - price.candidateUnits + price.movedUnits * premiumBps / (10000 + premiumBps)) >
          EPS * Math.max(1, witness.value) || edge < -EPS || edge > unrestricted + EPS) {
      throw new Error("The FIFO visit witness must reconcile with whole-queue units and the unrestricted ceiling");
    }
    return { budget, baselineOrderDates: baseCount, orderDates: orders, addedDates: price.extraDates,
      removedDates: baseline.filter((value, i) => value > 0 && amounts[i] === 0).length,
      upperEdgePercent: Math.max(0, edge), unrestrictedEdgePercent: unrestricted };
  });
  if (reference !== null) {
    if (!Number.isFinite(reference) || reference <= 0 || total <= 0 || !results.length) {
      throw new Error("The changed-block ceiling needs a positive edge reference and a funded order budget");
    }
    const primary = results[0];
    primary.changeCoverage = changeCoverage(plan, baseline, cuts, blocks, primary.budget, reference, primary.upperEdgePercent);
  }
  return results;
}

function auditFifoVisitBudgets(rows, protocol, { from, recentFrom }) {
  const replay = (days, lots, budgetCents) => {
    if (!lots.length) return null;
    const dates = new Set(lots.map(({ date }) => date));
    const plan = days.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1)
      .map((day, i) => ({ ...day, i, deposit: dates.has(day.date) }));
    const base = fillTrace(plan, budgetCents, protocol);
    if (base.invested !== lots.length * budgetCents) return { status: "unsettled_earliest" };
    const visits = base.amounts.filter(positive).length;
    const onePerCalendarYear = new Set(lots.map(({ scheduledDate }) => scheduledDate.slice(0, 4))).size;
    return { status: "priced", funded: lots.length, mark: plan.at(-1).date, scenarios: [1, 2, 5].map((delay) => {
      const [same, plus] = solveVisitCorridor(plan, base.amounts, delay, PREMIUM, [visits, visits + onePerCalendarYear],
        { reference: protocol.minRelativeEdgePercent });
      if (same.upperEdgePercent > plus.upperEdgePercent + EPS) throw new Error("More visits cannot lower the optimized ceiling");
      return { delay, same, plus };
    }) };
  };
  return { scope: "exact FIFO hindsight with a total order-date budget, not a timed execution rule", premiumBps: PREMIUM,
    scenarios: Object.fromEntries(["announced", "constant200"].map((mode) => {
      const days = configureCapacity(rows, protocol, mode);
      return [mode, [protocol.budgetCents, 40000, 80000].map((budgetCents) => ({ budgetCents,
        bySchedule: Object.fromEntries([1, 14, 28].map((payday) => {
          const lots = fundingDates(days, payday).filter(({ scheduledDate, index }) =>
            scheduledDate >= from && days[index + protocol.waitSessions]);
          return [payday, { all: replay(days, lots, budgetCents),
            recent: replay(days, lots.filter(({ scheduledDate }) => scheduledDate >= recentFrom), budgetCents) }];
        })) }))];
    })) };
}

module.exports = { solveVisitCorridor, auditFifoVisitBudgets };
