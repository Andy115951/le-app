const { stageFillWindows } = require("./top-up-review-stage-fill-signal");

const EPS = 1e-8;
const DAYS = [1, 2, 3, 4, 5], ROUTES = ["both", "15", "20"];

function prepareCentPanels(panels, lot, protocol) {
  if (!Number.isSafeInteger(lot) || lot < 1 || lot > 80000) throw new Error("Use a bounded integral lot");
  return Object.fromEntries(Object.entries(panels).map(([name, { rows, cases }]) => {
    const indices = new Map(rows.map(({ date }, i) => [date, i]));
    const rounds = cases.filter(({ status }) => status === "matched").map(({ entries, stages, mark, episode }) => {
      const reviews = entries.map((date, i) => ({ index: indices.get(date), level: stages[i] }));
      const lanes = stageFillWindows(rows, reviews, indices.get(mark), lot, protocol);
      if (lanes.some((lane) => !lane)) throw new Error("Every included cutoff needs fully settled earliest principal");
      return { episode, entries, mark, lanes: lanes.slice(0, entries.length + 1).map(({ span, receiptIndices, baseline }) => {
        const full = new Float64Array(span.length);
        const arrivals = receiptIndices.map((index, i) => {
          full[index] += lot;
          return { index, stage: String(stages[i]), timely: span[index].date === entries[i] };
        });
        const prices = Float64Array.from(span, ({ nav }) => 1 / nav);
        return { arrivals, full, baseline, prices,
          headroom: Float64Array.from(span, ({ headroom }) => headroom),
          minimum: Float64Array.from(span, ({ minOrderCents }) => minOrderCents),
          baseUnits: baseline.reduce((sum, cents, i) => sum + cents * prices[i], 0) };
      }) };
    });
    if (!rounds.length) throw new Error("Each evaluation panel needs at least one matched mature review");
    return [name, rounds];
  }));
}

function centLane(lane, route, days) {
  const coeff = new Int8Array(lane.full.length);
  let outside = false;
  for (const { index, stage, timely } of lane.arrivals) {
    if (!timely || route !== "both" && route !== stage) continue;
    coeff[index]--;
    if (index + days >= coeff.length) outside = true;
    else coeff[index + days]++;
  }
  return { ...lane, coeff, outside };
}

function scoreCentLane(lane, hold, premiumBps) {
  if (lane.outside && hold) return null;
  let waiting = 0, units = 0, movedUnits = 0, movedCents = 0;
  for (let i = 0; i < lane.full.length; i++) {
    waiting += lane.full[i] + hold * lane.coeff[i];
    const order = Math.min(waiting, lane.headroom[i]);
    if (order < lane.minimum[i]) continue;
    waiting -= order;
    units += order * lane.prices[i];
    const moved = Math.max(0, order - lane.baseline[i]);
    movedCents += moved;
    movedUnits += moved * lane.prices[i];
  }
  return waiting ? null : { gain: 100 * (units - lane.baseUnits - movedUnits * premiumBps / (10000 + premiumBps)),
    units: lane.baseUnits, movedCents };
}

function measureCentPanel(rounds, hold, premiumBps) {
  const lanes = rounds.map(({ lanes }) => lanes.map((lane) => scoreCentLane(lane, hold, premiumBps)));
  if (lanes.some((xs) => xs.some((x) => x === null))) return null;
  const timely = lanes.map(([score]) => score);
  const sum = timely.reduce((acc, score) => ({ gain: acc.gain + score.gain, units: acc.units + score.units,
    movedCents: acc.movedCents + score.movedCents }), { gain: 0, units: 0, movedCents: 0 });
  const initial = sum.gain / sum.units;
  let weakest = initial, guarded = (sum.gain - Math.max(0, ...timely.map(({ gain }) => gain))) / sum.units;
  for (const [i, [first, ...misses]] of lanes.entries()) {
    if (!misses.length) continue;
    const bestOther = Math.max(0, ...timely.map(({ gain }, j) => j === i ? 0 : gain));
    for (const miss of misses) {
      const units = sum.units - first.units + miss.units, gain = sum.gain - first.gain + miss.gain;
      weakest = Math.min(weakest, gain / units);
      guarded = Math.min(guarded, (gain - Math.max(bestOther, miss.gain)) / units);
    }
  }
  return { timely: initial, oneMiss: weakest, guarded, timelyMovedCents: sum.movedCents };
}

function scanCentReleaseProfiles({ panels, lot, protocol, premiumBps = 10 }) {
  const ready = prepareCentPanels(panels, lot, protocol);
  const fields = ["timely", "oneMiss", "guarded"];
  const modes = { earlier: (rows, field) => rows.earlier?.[field],
    cathay: (rows, field) => rows.cathay?.[field],
    jointSouthernTimely: (rows, field) => Math.min(rows.cathay?.[field], rows.southern?.timely, rows.southern200?.timely) };
  const init = () => Object.fromEntries(fields.map((field) => [field, { route: "earliest", days: 0, heldCents: 0, percent: 0 }]));
  const best = Object.fromEntries(Object.keys(modes).map((mode) => [mode, init()]));
  const b = Object.fromEntries(Object.entries(ready).map(([key, value]) => [key, value.map(({ episode, entries, mark }) => ({ episode, entries, mark }))]));
  const counts = Object.fromEntries(Object.keys(ready).map((key) => [key, { paired: 0, timelySameFills: 0 }]));
  const thresholds = {};
  let candidates = 0;
  for (const days of DAYS) for (const route of ROUTES) {
    const plans = Object.fromEntries(Object.entries(ready).map(([key, rounds]) => [key,
      rounds.map(({ lanes }) => ({ lanes: lanes.map((lane) => centLane(lane, route, days)) }))]));
    const firstChanged = Object.fromEntries(Object.keys(ready).map((key) => [key, null]));
    for (let heldCents = 1; heldCents <= lot; heldCents++) {
      candidates++;
      const complete = Object.fromEntries(Object.entries(plans).map(([key, rounds]) => {
        const result = measureCentPanel(rounds, heldCents, premiumBps);
        if (result) {
          counts[key].paired++;
          if (!result.timelyMovedCents) counts[key].timelySameFills++;
          else firstChanged[key] ??= heldCents;
        }
        return [key, result];
      }));
      for (const [id, measure] of Object.entries(modes)) for (const field of fields) {
        const percent = measure(complete, field);
        if (percent > best[id][field].percent + EPS) best[id][field] = { route, days, heldCents, percent, panels: complete };
      }
    }
    thresholds[`${route}:${days}`] = firstChanged;
  }
  const excludedReviews = Object.fromEntries(Object.entries(panels).map(([name, { cases }]) => [name,
    cases.filter(({ status }) => status !== "matched").map(({ episode, status }) => ({ episode, status }))]));
  return { lotCents: lot, candidates, matureReviews: b, excludedReviews, pairedCandidates: counts, firstChangedHeldCents: thresholds, best };
}

module.exports = { prepareCentPanels, centLane, scoreCentLane, measureCentPanel, scanCentReleaseProfiles };
