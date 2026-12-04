const { traceReviewAccess } = require("./top-up-review-round-access");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const HORIZONS = [1, 2, 5], EPS = 1e-8;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const money = (x) => Number.isSafeInteger(x) && x >= 0;

function fillBand(previous, next, order, ceiling, floor, min, max, slope, intercept) {
  if (min > max) return;
  const deque = new Int32Array(previous.values.length);
  let read = floor - max, head = 0, tail = 0;
  const weight = (x) => previous.values[x - previous.floor] - x * slope;
  for (let spent = floor; spent <= ceiling; spent++) {
    while (head < tail && deque[head] < spent - max) head++;
    for (read = Math.max(read, spent - max, previous.floor); read <= spent - min && read <= previous.ceiling; read++) {
      const value = weight(read);
      if (!Number.isFinite(value)) continue;
      while (head < tail && weight(deque[tail - 1]) <= value) tail--;
      deque[tail++] = read;
    }
    if (head === tail) continue;
    const value = spent * slope + intercept + weight(deque[head]);
    if (value <= next[spent - floor]) continue;
    next[spent - floor] = value;
    order[spent - floor] = spent - deque[head];
  }
}

function bestDelayedFills(rows, baseline, maxDelay, premiumBps, { sameFillDates = false, extraVisitCostCents = null } = {}) {
  const principal = sum(baseline);
  const allowVisit = extraVisitCostCents !== null;
  if (!rows.length || rows.length !== baseline.length || !money(maxDelay) || !money(principal) ||
      principal > 1000000 || !Number.isFinite(premiumBps) || premiumBps < 0 ||
      (allowVisit && (!sameFillDates || !Number.isFinite(extraVisitCostCents) || extraVisitCostCents < 0)) ||
      rows.some(({ headroom, minOrderCents, nav }, i) =>
        (!money(headroom) && headroom !== Infinity) || !money(minOrderCents) || !minOrderCents ||
        !Number.isFinite(nav) || nav <= 0 || !money(baseline[i]) || baseline[i] > headroom ||
        (baseline[i] > 0 && baseline[i] < minOrderCents))) {
    throw new Error("Expected a feasible cent-valued earliest queue and a nonnegative delay");
  }
  const cumulative = [];
  for (const [i, amount] of baseline.entries()) cumulative.push((cumulative[i - 1] ?? 0) + amount);
  let previous = (allowVisit ? [0, -Infinity] : [0]).map((value) =>
    ({ floor: 0, ceiling: 0, values: Float64Array.of(value) }));
  const back = rows.map(({ headroom, minOrderCents, nav }, i) => {
    // FIFO matching of cents enforces that no original fill is advanced or delayed past its deadline.
    const ceiling = cumulative[i];
    const floor = i === rows.length - 1 ? principal : cumulative[i - maxDelay] ?? 0;
    const cap = Math.min(headroom, principal);
    const full = 1 / nav, moved = full * (10000 / (10000 + premiumBps));
    const states = previous.map((prior, used) => {
      const values = new Float64Array(ceiling - floor + 1).fill(-Infinity);
      const order = new Int32Array(values.length);
      if (!sameFillDates || baseline[i] === 0) {
        for (let spent = Math.max(floor, prior.floor); spent <= Math.min(ceiling, prior.ceiling); spent++) {
          values[spent - floor] = prior.values[spent - prior.floor];
        }
      }
      if (!sameFillDates || baseline[i] > 0) {
        fillBand(prior, values, order, ceiling, floor, minOrderCents, Math.min(cap, baseline[i]), full, 0);
        fillBand(prior, values, order, ceiling, floor, Math.max(minOrderCents, baseline[i] + 1), cap, moved,
          baseline[i] * (full - moved));
      } else if (used === 1) {
        // A positive purchase on an originally empty date must consume the single new visit.
        fillBand(previous[0], values, order, ceiling, floor, minOrderCents, cap, moved, -extraVisitCostCents * full);
      }
      return { values, order, floor, ceiling };
    });
    previous = states;
    return { floor, ceiling, orders: states.map(({ order }) => order) };
  });
  let used = allowVisit && previous[1].values[0] > previous[0].values[0] ? 1 : 0;
  const optimum = previous[used].values[0];
  let extraDateUnitsPerCent = 0;
  let spent = principal;
  const amounts = new Array(rows.length);
  for (let i = rows.length - 1; i >= 0; i--) {
    const { floor, ceiling, orders } = back[i];
    if (spent < floor || spent > ceiling) throw new Error("Delay bound witness exhausted its allowed cash corridor");
    const amount = orders[used][spent - floor];
    const additional = allowVisit && baseline[i] === 0 && amount > 0;
    if (additional) {
      if (used !== 1) throw new Error("Additional visit must use the remaining visit budget");
      used = 0;
      extraDateUnitsPerCent = 1 / rows[i].nav;
    }
    if (amount > rows[i].headroom || (amount && amount < rows[i].minOrderCents) ||
        (sameFillDates && !additional && Boolean(amount) !== Boolean(baseline[i]))) {
      throw new Error("Delay bound witness must obey the quota and order minimum");
    }
    amounts[i] = amount;
    spent -= amount;
  }
  const trace = rows.map(({ nav }, i) => ({ date: i, nav, earliestCents: baseline[i], candidateCents: amounts[i] }));
  const cost = costExposure([trace]);
  const objective = cost.candidateUnits - cost.movedUnits * premiumBps / (10000 + premiumBps) -
    extraDateUnitsPerCent * (extraVisitCostCents ?? 0);
  if (used !== 0 || spent !== 0 || !Number.isFinite(optimum) || Math.abs(objective - optimum) > EPS * Math.max(1, objective) ||
      objective < cost.earliestUnits - EPS * Math.max(1, objective)) {
    throw new Error("Delay bound witness must reproduce the optimum and dominate the earliest queue");
  }
  const edge = cost.earliestUnits ? netEdge((cost.candidateUnits / cost.earliestUnits - 1) * 100,
    cost.movedUnits / cost.earliestUnits, extraDateUnitsPerCent / cost.earliestUnits, premiumBps, extraVisitCostCents ?? 0) : 0;
  return { edgePercent: Math.max(0, edge), amounts, ...(allowVisit ? { extraVisitUsed: extraDateUnitsPerCent > 0 } : {}) };
}

function exactStageDelayPaths(rows, reviews, mark, lot, protocol, premiumBps) {
  const patterns = reviews.length === 1 ? [[0], [1]] : [[0, 0], [0, 1], [1, 0], [1, 1]];
  return patterns.map((offsets) => {
    const arrivals = reviews.map((review, i) => ({ ...review, index: review.index + offsets[i] }));
    const span = rows.slice(arrivals[0].index, mark + 1);
    const trace = traceReviewAccess(span, arrivals, lot, protocol, offsets.map(() => 0));
    if (trace.invested !== lot * reviews.length) return { offsets, status: "unsettled_earliest" };
    const edges = HORIZONS.map((cap) => bestDelayedFills(span, trace.amounts, cap, premiumBps).edgePercent);
    if (edges.some((edge, i) => i && edge < edges[i - 1] - EPS)) {
      throw new Error("A longer delay budget must contain every shorter feasible path");
    }
    return { offsets, status: "matched", edges };
  });
}

function summarizeStageDelayBounds(cases) {
  const matched = cases.filter(({ delayPaths }) => delayPaths && delayPaths.every(({ status }) => status === "matched"));
  return { matchedRounds: matched.length,
    excluded: cases.filter((c) => !matched.includes(c)).map(({ episode, status, delayPaths }) =>
      ({ episode, status: delayPaths?.some((path) => path.status !== "matched") ? "unsettled_earliest" : status })),
    horizons: HORIZONS.map((days, i) => {
      const rounds = matched.map(({ episode, delayPaths }) => ({ episode, timely: delayPaths[0].edges[i],
        weakest: Math.min(...delayPaths.map(({ edges }) => edges[i])) }));
      return { days, meanTimelyPercent: rounds.length ? sum(rounds.map(({ timely }) => timely)) / rounds.length : null,
        meanWeakestPercent: rounds.length ? sum(rounds.map(({ weakest }) => weakest)) / rounds.length : null,
        weakestAboveTenBps: rounds.filter(({ weakest }) => weakest > 0.10 + EPS).length, rounds };
    }) };
}

module.exports = { bestDelayedFills, exactStageDelayPaths, summarizeStageDelayBounds, fillBand };
