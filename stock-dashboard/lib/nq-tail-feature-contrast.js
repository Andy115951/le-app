const EPS = 1e-8;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const range = (values) => values.length ? [Math.min(...values), Math.max(...values)] : null;

function compareLanes(reference, challenger, model) {
  if (reference.size !== challenger.size || [...reference.keys()].some((key) => !challenger.has(key))) {
    throw new Error("Tail attribution requires the same dated cap, amount and funding scenarios");
  }
  const lanes = [], dateSet = new Set(), actions = { addedWait: 0, removedWait: 0, changedLag: 0 };
  for (const [lane, base] of reference) {
    const a = base.models?.[model], b = challenger.get(lane).models?.[model];
    if (!Number.isFinite(a?.edgePercent) || !Number.isFinite(b?.edgePercent)) continue;
    if (JSON.stringify(a.eligible) !== JSON.stringify(b.eligible)) throw new Error("Match actual dates and eligible tail cents, not only counts");
    const prior = new Map(a.choices.map((row) => [row.date, row]));
    const next = new Map(b.choices.map((row) => [row.date, row]));
    const differences = new Map();
    for (const date of new Set([...prior.keys(), ...next.keys()])) {
      const first = prior.get(date), second = next.get(date);
      if (first && second && first.amount !== second.amount) throw new Error("A feature can choose a lag but cannot change the tail budget");
      if (first?.lag === second?.lag) {
        if (Math.abs(first.edge - second.edge) > EPS) throw new Error("Same moved amount and date must have the same result");
        continue;
      }
      actions[!first ? "addedWait" : !second ? "removedWait" : "changedLag"]++;
      dateSet.add(date);
      differences.set(date, (second?.edge ?? 0) - (first?.edge ?? 0));
    }
    const delta = b.edgePercent - a.edgePercent;
    if (Math.abs(delta - sum([...differences.values()])) > EPS) throw new Error("Paired date attribution must reproduce the settled lane difference");
    lanes.push({ delta, candidate: b.edgePercent, differences });
  }
  const changed = lanes.filter((row) => row.differences.size);
  const beatsBoth = (row, drop) => {
    const removed = row.differences.get(drop) ?? 0;
    return row.delta - removed > EPS && row.candidate - removed > EPS;
  };
  const wins = changed.filter((row) => beatsBoth(row)).length;
  const removeOne = [...dateSet].map((day) => changed.filter((row) => beatsBoth(row, day)).length);
  return { comparableLanes: lanes.length, unscoredLanes: reference.size - lanes.length, changedLanes: changed.length,
    distinctChangedDates: dateSet.size, actions, changedDeltaPointsRange: range(changed.map(({ delta }) => delta)),
    allLaneMeanDeltaPoints: lanes.length ? sum(lanes.map(({ delta }) => delta)) / lanes.length : null,
    changedLanesBeatingReference: changed.filter(({ delta }) => delta > EPS).length,
    changedLanesLosingToReference: changed.filter(({ delta }) => delta < -EPS).length,
    lanesBeatingReferenceAndEarliest: wins,
    minWinsAfterOneDateBackToReference: removeOne.length ? Math.min(wins, ...removeOne) : null };
}

function auditTailFeatureContrast(variants, keys) {
  const pairs = [["price", "implied"], ["price", "realized"], ["realized", "implied"]];
  return { scope: "paired_changed_tail_actions_historical_attribution_not_new_validation", premiumBps: 10,
    comparisons: Object.fromEntries(pairs.map(([base, candidate]) => [candidate + "Vs" + base[0].toUpperCase() + base.slice(1),
      Object.fromEntries(keys.map((key) => [key, compareLanes(variants[base], variants[candidate], key)]))])) };
}

module.exports = { compareLanes, auditTailFeatureContrast };
