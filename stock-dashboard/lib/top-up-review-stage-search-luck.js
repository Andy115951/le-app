const { makePanels, chooseFrontier, measure } = require("./top-up-review-stage-terminal-frontier");

const EPS = 1e-8, MAX_EPISODES = 12;
const BUCKETS = [0.05, 0.25];
const quantile = (values, p) => {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.ceil(p * sorted.length) - 1];
};

function auditSearchLuck(panels, keys) {
  const lists = Object.values(panels);
  if (!lists.length || lists.some((rows) => !rows.length)) return null;
  const episodes = [...new Set(lists.flat().map(({ episode }) => episode))];
  if (episodes.length > MAX_EPISODES || episodes.some((id) => !id)) throw new Error("Need a bounded set of dated episode clusters");
  const baselinePanels = makePanels(panels, keys);
  const designs = [false, true].flatMap((restore) => [false, true].map((routed) => {
    const result = chooseFrontier(baselinePanels, keys, restore, routed);
    return { restore, routed, entries: result.points.filter(({ maximumWeakestLossPercent }) => BUCKETS.includes(maximumWeakestLossPercent))
      .map((observed) => ({ observed, nullValues: [], fixedTail: 0 })) };
  }));
  const assignments = 2 ** episodes.length;
  for (let mask = 0; mask < assignments; mask++) {
    const sign = new Map(episodes.map((id, i) => [id, mask & (1 << i) ? -1 : 1]));
    const flipped = mask ? makePanels(panels, keys, sign) : baselinePanels;
    for (const { restore, routed, entries } of designs) {
      const retuned = chooseFrontier(flipped, keys, restore, routed);
      for (const entry of entries) {
        const { maximumWeakestLossPercent: cap, timelyPercent, rule15, rule20 } = entry.observed;
        const best = retuned.points.find(({ maximumWeakestLossPercent }) => maximumWeakestLossPercent === cap);
        const same = flipped.map((panel) => measure(panel, rule15, rule20, restore));
        if (same.every((value) => value.weakestPercent >= -cap - EPS && value.timelyPercent >= timelyPercent - EPS)) entry.fixedTail++;
        entry.nullValues.push(best.timelyPercent);
      }
    }
  }
  return { episodeClusters: episodes.length, assignments, panelNames: Object.keys(panels),
    scores: designs.flatMap(({ restore, routed, entries }) => entries.map(({ observed, nullValues, fixedTail }) => {
      const familyTail = nullValues.filter((value) => value >= observed.timelyPercent - EPS).length;
      if (familyTail < fixedTail || familyTail < 1 || Math.abs(nullValues[0] - observed.timelyPercent) > EPS) {
        throw new Error("A selected rule must lie inside its exact family null");
      }
      return { restore, routed, observed, familyTailCount: familyTail, unadjustedTailCount: fixedTail,
        nullMedianPercent: quantile(nullValues, 0.5), nullP95Percent: quantile(nullValues, 0.95) };
    })) };
}

function auditCombinedSearchLuck(training, later, keys) {
  return { scope: "episode_cluster_sign_flip_symmetric_payoff_diagnostic_not_prospective_or_causal",
    earlier: auditSearchLuck({ index: training }, keys),
    laterCore: auditSearchLuck({ ndxCapped: later.ndxCapped ?? [], cathayCapped: later.cathayCapped ?? [] }, keys) };
}

module.exports = { auditSearchLuck, auditCombinedSearchLuck };
