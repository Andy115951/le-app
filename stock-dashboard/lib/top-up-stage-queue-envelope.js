const { prepareCentPanels } = require("./top-up-cent-release-scan");

const TOL = 1e-7;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function compileLane(lane, days, premiumBps) {
  const spans = lane.arrivals.filter(({ stage, timely }) => timely && days[stage === "15" ? 0 : 1])
    .map(({ index, stage }) => ({ index, axis: stage === "15" ? 0 : 1 }))
    .map(({ index, axis }) => ({ index, axis, release: index + days[axis] }));
  const principal = sum(lane.full), prefix = [];
  lane.full.reduce((total, amount, i) => (prefix[i] = total + amount), 0);
  const fee = premiumBps / (10000 + premiumBps);
  const priorities = Array.from(lane.prices).flatMap((price, i) => [
    { i, first: true, rate: price }, { i, first: false, rate: price * (1 - fee) }
  ]).sort((a, b) => b.rate - a.rate);
  return { ...lane, spans, principal, prefix, priorities, fee };
}

const actualFill = (ready, quota, minimum) => {
  const fill = Math.min(Math.max(0, ready), quota);
  return fill >= minimum ? fill : 0;
};
const valueOrder = (lane, i, amount) => lane.prices[i] * (amount - Math.max(0, amount - lane.baseline[i]) * lane.fee);

function laneBounds(lane, box) {
  const first = [], last = [];
  let purchasedLow = 0, purchasedHigh = 0;
  for (let i = 0; i < lane.prefix.length; i++) {
    let releasedLow = lane.prefix[i], releasedHigh = lane.prefix[i];
    for (const { index, release, axis } of lane.spans) {
      if (index <= i && i < release) {
        releasedLow -= box[axis][1];
        releasedHigh -= box[axis][0];
      }
    }
    const low = actualFill(releasedLow - purchasedHigh, lane.headroom[i], lane.minimum[i]);
    const high = actualFill(releasedHigh - purchasedLow, lane.headroom[i], lane.minimum[i]);
    first.push(low);
    last.push(high);
    purchasedLow += low;
    purchasedHigh = Math.min(releasedHigh, purchasedHigh + high);
  }
  if (purchasedHigh < lane.principal) return -Infinity;
  let left = lane.principal - sum(first);
  let units = sum(first.map((amount, i) => valueOrder(lane, i, amount)));
  // Relax correlation between daily fills while keeping their bounds, total principal and marginal costs.
  for (const { i, first: base, rate } of lane.priorities) {
    const add = Math.min(left, base ? Math.max(0, Math.min(lane.baseline[i], last[i]) - first[i]) :
      Math.max(0, last[i] - Math.max(lane.baseline[i], first[i])));
    left -= add;
    units += add * rate;
    if (!left) break;
  }
  if (left) return -Infinity;
  return 100 * (units - lane.baseUnits);
}

function lanePoint(lane, held) {
  let purchased = 0, units = 0;
  for (let i = 0; i < lane.prefix.length; i++) {
    const released = lane.prefix[i] - sum(lane.spans.map(({ axis, index, release }) => index <= i && i < release ? held[axis] : 0));
    const order = actualFill(released - purchased, lane.headroom[i], lane.minimum[i]);
    purchased += order;
    units += valueOrder(lane, i, order);
  }
  return purchased === lane.principal ? 100 * (units - lane.baseUnits) : -Infinity;
}

function constraintsFor(panels, design) {
  const lanes = [], constraints = [];
  for (const [key, { rounds, stress }] of Object.entries(panels)) {
    const refs = rounds.map(({ lanes: alternatives }) => alternatives.slice(0, stress ? alternatives.length : 1).map((item) => {
      lanes.push(item);
      return lanes.length - 1;
    }));
    const add = (chosen, missedRound = null) => {
      const units = sum(chosen.map((id) => lanes[id].baseUnits));
      constraints.push({ key, ids: chosen, units, missedRound, restoredRound: null });
      if (stress && design.restore) chosen.forEach((_, i) => constraints.push({
        key, ids: chosen.filter((__, j) => i !== j), units, missedRound, restoredRound: rounds[i].episode
      }));
    };
    const timely = refs.map(([first]) => first);
    add(timely);
    if (stress) refs.forEach((options, i) => options.slice(1).forEach((id) =>
      add(timely.map((original, j) => i === j ? id : original), rounds[i].episode)));
  }
  return { lanes, constraints };
}

function constrainedMetric(entry, values) {
  if (values.includes(-Infinity)) return -Infinity;
  return Math.min(...entry.constraints.map(({ ids, units }) => sum(ids.map((i) => values[i])) / units));
}

function evaluateBox(entry, box) {
  return constrainedMetric(entry, entry.lanes.map((lane) => laneBounds(lane, box)));
}

function evaluatePoint(entry, held) {
  return constrainedMetric(entry, entry.lanes.map((lane) => lanePoint(lane, held)));
}

function heap() {
  const rows = [];
  return {
    top: () => rows[0],
    push: (item) => {
      let at = rows.length;
      rows.push(item);
      while (at) {
        const parent = (at - 1) >> 1;
        if (rows[parent].upper >= item.upper) break;
        rows[at] = rows[parent];
        at = parent;
      }
      rows[at] = item;
    },
    pop: () => {
      const first = rows[0], last = rows.pop();
      if (!rows.length) return first;
      let at = 0;
      while (at * 2 + 1 < rows.length) {
        let child = at * 2 + 1;
        if (rows[child + 1]?.upper > rows[child].upper) child++;
        if (rows[child].upper <= last.upper) break;
        rows[at] = rows[child];
        at = child;
      }
      rows[at] = last;
      return first;
    }
  };
}

function searchStageQueues({ panels, lot, restore = false, maxBoxes = 12000, maxDays = 5, premiumBps = 10 }) {
  const pending = heap();
  let best = { percent: 0, days: [0, 0], heldCents: [0, 0] }, boxes = 0, discardedUpper = 0, pointChecks = 0;
  const examine = (entry, heldCents) => {
    pointChecks++;
    const exact = evaluatePoint(entry, heldCents);
    if (exact > best.percent + TOL) best = { percent: exact, days: entry.days, heldCents };
  };
  const bound = (entry, box) => {
    const upper = evaluateBox(entry, box);
    boxes++;
    if (upper > best.percent + TOL) {
      examine(entry, box.map(([a, b]) => Math.floor((a + b) / 2)));
      if (upper > best.percent + TOL) { pending.push({ entry, box, upper }); return; }
    }
    discardedUpper = Math.max(discardedUpper, upper);
  };
  for (let a = 0; a <= maxDays; a++) for (let b = 0; b <= maxDays; b++) {
    const days = [a, b], setup = constraintsFor(panels, { restore });
    const entry = { ...setup, days, lanes: setup.lanes.map((lane) => compileLane(lane, days, premiumBps)) };
    for (const h of new Set([lot, Math.floor(lot / 2), Math.floor(lot * 0.95), Math.max(0, lot - 99)])) {
      if (a) examine(entry, [h, 0]);
      if (b) examine(entry, [0, h]);
      if (a && b) examine(entry, [h, h]);
    }
    bound(entry, days.map((d) => [0, d ? lot : 0]));
  }
  while (pending.top()?.upper > best.percent + TOL && boxes + 2 <= maxBoxes) {
    const { entry, box } = pending.pop();
    const width = box.map(([a, b]) => b - a);
    const axis = Number(width[1] > width[0]);
    if (!width[axis]) throw new Error("A single executable point cannot have a higher bound than its score");
    const [lo, hi] = box[axis], mid = Math.floor((lo + hi) / 2);
    bound(entry, box.map((range, i) => i === axis ? [lo, mid] : range));
    bound(entry, box.map((range, i) => i === axis ? [mid + 1, hi] : range));
  }
  const unresolved = pending.top();
  const upperPercent = Math.max(best.percent, discardedUpper, unresolved?.upper ?? 0);
  return { best, upperPercent, gapPercent: upperPercent - best.percent,
    status: upperPercent - best.percent <= TOL ? "certified_to_tolerance" : "bounded_not_resolved",
    boxes, pointChecks, unresolved: unresolved && { days: unresolved.entry.days, heldCentsBounds: unresolved.box, upperPercent: unresolved.upper } };
}

function auditStageQueueEnvelope({ panels, lot, protocol, maxBoxes = 12000, holdoutMaxBoxes = 48000 }) {
  const ready = prepareCentPanels(panels, lot, protocol);
  const lanePanel = (name, stress) => ({ rounds: ready[name], stress });
  return Object.fromEntries([false, true].map((restore) => {
    const setup = { lot, restore, maxBoxes };
    const training = searchStageQueues({ ...setup, panels: { earlier: lanePanel("earlier", true) } });
    const replay = (name, stress) => {
      const cut = constraintsFor({ [name]: lanePanel(name, stress) }, { restore });
      const { days, heldCents } = training.best;
      const percent = evaluatePoint({ ...cut, lanes: cut.lanes.map((lane) => compileLane(lane, days, 10)) }, heldCents);
      return Number.isFinite(percent) ? percent : null;
    };
    const holdout = searchStageQueues({ ...setup, maxBoxes: holdoutMaxBoxes, panels: { cathay: lanePanel("cathay", true),
      southern: lanePanel("southern", false), southern200: lanePanel("southern200", false) } });
    return [restore ? "oneMissAndRestore" : "oneMiss", { training,
      trainedOnLater: { cathay: replay("cathay", true), southern: replay("southern", false), southern200: replay("southern200", false) },
      hindsightHoldout: holdout }];
  }));
}

module.exports = { auditStageQueueEnvelope, searchStageQueues, compileLane, laneBounds, evaluateBox, evaluatePoint, constraintsFor };
