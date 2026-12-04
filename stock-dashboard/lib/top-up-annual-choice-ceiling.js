const EPS = 1e-8;

function annualChoiceMenu(offers, price, maxLag, retainActions = false) {
  const base = price(-1, 0);
  if (!Number.isFinite(base.edge) || !base.shape.compatible) return null;
  let bestFixed = { edge: 0, receipt: -1, lag: 0 };
  let bestFlexible = bestFixed, rejected = 0, requested = 0;
  const fixed = new Map();
  const actions = retainActions ? offers.map(({ eligible }) => Array(maxLag).fill(eligible ? null : 0)) : null;
  for (const [receipt, { eligible }] of offers.entries()) {
    if (!eligible) continue;
    for (let lag = 1; lag <= maxLag; lag++) {
      requested++;
      const { edge, shape } = price(receipt, lag);
      if (!Number.isFinite(edge) || !shape.compatible) { rejected++; continue; }
      const alternative = { receipt, lag, edge };
      if (actions) actions[receipt][lag - 1] = edge;
      if (edge > bestFlexible.edge + EPS) bestFlexible = alternative;
      if (lag === maxLag) {
        fixed.set(receipt, edge);
        if (edge > bestFixed.edge + EPS) bestFixed = alternative;
      }
    }
  }
  const blindFixed = fixed.size ? [...fixed.values()].reduce((sum, n) => sum + n, 0) / fixed.size : null;
  return { bestFixed, bestFlexible, requested, rejected, fixed, blindFixed, ...(actions ? { actions } : {}) };
}

function annualStaticActionScores(lanes, months, maxLag) {
  if (lanes.some(({ menu }) => !menu || !menu.actions)) return null;
  const denominator = lanes.reduce((sum, { weight }) => sum + weight, 0);
  if (!(denominator > 0)) return null;
  return months.flatMap((month, i) => Array.from({ length: maxLag }, (_, j) => {
    const covered = lanes.every(({ menu }) => Number.isFinite(menu.actions[i][j]));
    const edge = covered ? lanes.reduce((sum, { menu, weight }) => sum + weight * menu.actions[i][j], 0) / denominator : null;
    return { month, lag: j + 1, edge };
  }));
}

function summarizeAnnualChoiceMenus(lanes, profiles, months) {
  const covered = lanes.filter(({ menu }) => menu);
  const weight = covered.reduce((sum, row) => sum + row.weight, 0);
  const complete = weight > 0 && covered.length === lanes.length;
  const mean = (at) => complete ? covered.reduce((sum, row) => sum + row.weight * at(row.menu), 0) / weight : null;
  const choiceMonths = (key) => {
    const counts = {};
    for (const { menu } of covered) if (menu[key].receipt >= 0) {
      const month = months[menu[key].receipt];
      counts[month] = (counts[month] ?? 0) + 1;
    }
    return counts;
  };
  return { scope: "retrospective_fixed_half_one_wait_choice_decomposition_not_executable", fullBaselinePaths: covered.length,
    checkedAlternatives: covered.reduce((sum, { menu }) => sum + menu.requested, 0),
    rejectedAlternatives: covered.reduce((sum, { menu }) => sum + menu.rejected, 0),
    anyProfitableChoicePaths: covered.filter(({ menu }) => menu.bestFlexible.edge > EPS).length,
    weightedFixedFiveBestPercent: mean(({ bestFixed }) => bestFixed.edge),
    weightedOneToFiveBestPercent: mean(({ bestFlexible }) => bestFlexible.edge),
    weightedExtraLagChoicePoints: mean(({ bestFlexible, bestFixed }) => bestFlexible.edge - bestFixed.edge),
    fixedFiveBestReceiptMonths: choiceMonths("bestFixed"), flexibleBestReceiptMonths: choiceMonths("bestFlexible"),
    ruleAttribution: Object.fromEntries(Object.entries(profiles).map(([key, rows]) => {
      if (rows.length !== lanes.length) throw new Error("Choice attribution must use the same cutoff paths");
      const scored = rows.flatMap(({ edge, shape, selected }, i) => {
        const { menu, weight } = lanes[i];
        if (!(menu && Number.isFinite(edge) && shape.compatible)) return [];
        if (selected >= 0 && (!menu.fixed.has(selected) || Math.abs(menu.fixed.get(selected) - edge) > EPS)) {
          throw new Error("A scored fixed wait must occur in its own menu");
        }
        if (menu.bestFixed.edge < edge - EPS) throw new Error("The fixed-date choice ceiling must include the rule's choice");
        return [{ edge, weight, selected, menu }];
      });
      const average = (at) => complete && scored.length === lanes.length ?
        scored.reduce((sum, row) => sum + row.weight * at(row), 0) / weight : null;
      const blindEdge = ({ selected, menu }) => selected < 0 ? 0 : menu.blindFixed;
      return [key, { matchedPaths: scored.length,
        signalBeatsCountMatchedBlindPaths: scored.filter((row) => row.selected >= 0 && row.edge > blindEdge(row) + EPS).length,
        signalLosesToCountMatchedBlindPaths: scored.filter((row) => row.selected >= 0 && row.edge < blindEdge(row) - EPS).length,
        weightedRuleEdgePercent: average(({ edge }) => edge),
        weightedCountMatchedBlindPercent: average(blindEdge),
        weightedSignalVsBlindPoints: average((row) => row.edge - blindEdge(row)),
        weightedGapToBestFixedFivePoints: average(({ edge, menu }) => menu.bestFixed.edge - edge) }];
    })) };
}

module.exports = { annualChoiceMenu, annualStaticActionScores, summarizeAnnualChoiceMenus };
