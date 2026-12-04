const EPS = 1e-10;

function maximizeWeakestActions(actions, scenarioCount) {
  if (!Number.isSafeInteger(scenarioCount) || scenarioCount < 1 || actions.some((row) => !row.length ||
      row[0].some((x) => x !== 0) || row.some((gain) => gain.length !== scenarioCount || !gain.every(Number.isFinite)))) {
    throw new Error("Use finite aligned payoffs and an earliest action with zero edge");
  }
  const maxima = actions.map((row) => Array.from({ length: scenarioCount }, (_, s) => Math.max(...row.map((a) => a[s]))));
  const suffix = [Array(scenarioCount).fill(0)];
  for (let i = actions.length - 1; i >= 0; i--) suffix.unshift(maxima[i].map((x, s) => x + suffix[0][s]));
  let best = { edgePercent: 0, choices: actions.map(() => 0) }, visited = 0, pruned = 0;
  const choice = [];
  const visit = (partial, i) => {
    visited++;
    const optimistic = Math.min(...partial.map((value, s) => value + suffix[i][s]));
    if (optimistic <= best.edgePercent + EPS) { pruned++; return; }
    if (i === actions.length) { best = { edgePercent: optimistic, choices: choice.slice() }; return; }
    const branches = actions[i].map((gain, action) => {
      const values = partial.map((value, s) => value + gain[s]);
      return { action, values, limit: Math.min(...values.map((value, s) => value + suffix[i + 1][s])) };
    }).toSorted((a, b) => b.limit - a.limit || a.action - b.action);
    // Each remaining action is optimistically chosen separately in every scenario.
    for (const { action, values } of branches) {
      choice.push(action);
      visit(values, i + 1);
      choice.pop();
    }
  };
  visit(suffix.at(-1), 0);
  return { ...best, visited, pruned, tolerancePercent: EPS };
}

module.exports = { maximizeWeakestActions };
