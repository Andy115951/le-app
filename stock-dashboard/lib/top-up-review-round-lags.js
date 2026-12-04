const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const LAG = 5, PREMIUM_BPS = 10;
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const same = (a, b) => a.every((value, i) => value === b[i]);

function roundReviewLags(reviews, drop, mode) {
  const early = mode === "dropOne" ? 1 : LAG;
  const lags = reviews.map((_, i) => drop[i] ? early : 0);
  const shallow = reviews.findIndex(({ level }) => level === 15);
  const deep = reviews.findIndex(({ level }) => level === 20);
  if (shallow >= 0 && deep > shallow && (mode === "releasePrior" || mode === "releaseAndBuyDeeper")) {
    // The deeper review, once observed, releases prior held cash; no earlier fill changes.
    lags[shallow] = Math.min(lags[shallow], reviews[deep].index - reviews[shallow].index);
  }
  if (deep >= 0 && (mode === "buyDeeper" || mode === "releaseAndBuyDeeper")) lags[deep] = 0;
  return lags;
}

function priceRoundReviewLags(rows, reviews, protocol, lot, mark) {
  const first = reviews[0].index, principal = lot * reviews.length;
  const receipts = new Set(reviews.map(({ index }) => index));
  const plan = rows.slice(first, mark + 1).map((row, i) => ({ ...row, i, deposit: receipts.has(first + i) }));
  const base = fillTrace(plan, lot, protocol);
  if (base.invested !== principal) return { status: "unmatched_principal" };
  const cache = new Map();
  const score = (lags) => {
    const key = lags.join(",");
    if (!cache.has(key)) {
      const actual = fillTrace(plan, lot, protocol, lags);
      if (actual.invested !== principal) { cache.set(key, null); return null; }
      const { earliestUnits, candidateUnits, movedUnits } = costExposure([plan.map(({ date, nav }, i) =>
        ({ date, nav, earliestCents: base.amounts[i], candidateCents: actual.amounts[i] }))]);
      cache.set(key, { amounts: actual.amounts, edgePercent: netEdge(100 * (candidateUnits / earliestUnits - 1),
        movedUnits / earliestUnits, 0, PREMIUM_BPS, 0) });
    }
    return cache.get(key);
  };
  const drop = reviews.map(({ index }) => rows[index].bucket === "drop");
  const lagsByPolicy = Object.fromEntries(["dropOne", "dropFive", "releasePrior", "buyDeeper", "releaseAndBuyDeeper"]
    .map((mode) => [mode, roundReviewLags(reviews, drop, mode)]));
  const priced = Object.fromEntries(Object.entries(lagsByPolicy).map(([mode, lags]) => [mode, score(lags)]));
  if (Object.values(priced).some((result) => !result)) return { status: "unmatched_principal" };
  const blind = [lagsByPolicy.dropFive];
  if (drop.length === 2 && drop[0] !== drop[1]) blind.push([...blind[0]].reverse());
  const blindResults = blind.map(score);
  const menu = Array.from({ length: LAG + 1 }, (_, i) => i);
  const all = reviews.length === 1 ? menu.map((lag) => [lag]) : menu.flatMap((a) => menu.map((b) => [a, b]));
  const hindsight = all.flatMap((lags) => {
    const result = score(lags);
    return result ? [result.edgePercent] : [];
  });
  const range = [Math.min(...hindsight), Math.max(...hindsight)];
  if (Object.values(priced).some(({ edgePercent }) => edgePercent < range[0] - 1e-8 || edgePercent > range[1] + 1e-8)) {
    throw new Error("The paired in-round rules must fall inside the priced hindsight range");
  }
  return { status: "matched", pricePremiumBps: PREMIUM_BPS, choicesPriced: hindsight.length, hindsightRangePercent: range,
    blindFiveMeanPercent: blindResults.every(Boolean) ? mean(blindResults.map(({ edgePercent }) => edgePercent)) : null,
    paths: Object.fromEntries(Object.entries(priced).map(([mode, { amounts, edgePercent }]) => [mode,
      { lags: lagsByPolicy[mode], edgePercent, changedFills: !same(amounts, base.amounts),
        changedFromDropFive: !same(amounts, priced.dropFive.amounts) }])) };
}

function summarizeRoundReviewLags(cases) {
  const matched = cases.filter(({ roundLags }) => roundLags?.status === "matched");
  const priced = matched.map(({ roundLags }) => roundLags);
  const modes = Object.keys(priced[0]?.paths ?? {});
  return { matchedEpisodes: matched.length, twoStageEpisodes: matched.filter(({ reviews }) => reviews.length === 2).length,
    earlyReleaseChangedFills: priced.filter(({ paths }) => paths.releasePrior.changedFromDropFive).length,
    meanEarlyReleaseVsUnlinkedPoints: mean(priced.map(({ paths }) => paths.releasePrior.edgePercent - paths.dropFive.edgePercent)),
    dropFiveVsSameCountBlindPoints: mean(priced.flatMap(({ paths, blindFiveMeanPercent }) =>
      blindFiveMeanPercent === null ? [] : [paths.dropFive.edgePercent - blindFiveMeanPercent])),
    meanHindsightLowPercent: mean(priced.map(({ hindsightRangePercent }) => hindsightRangePercent[0])),
    meanHindsightHighPercent: mean(priced.map(({ hindsightRangePercent }) => hindsightRangePercent[1])),
    policies: Object.fromEntries(modes.map((mode) => {
      const edges = priced.map(({ paths }) => paths[mode].edgePercent);
      const omit = edges.length > 1 ? edges.map((_, i) => mean(edges.filter((__, j) => i !== j))) : [];
      return [mode, { meanEdgePercent: mean(edges), positiveEpisodes: edges.filter((v) => v > 1e-8).length,
        weakestLeaveOneOutPercent: omit.length ? Math.min(...omit) : null }];
    })) };
}

module.exports = { roundReviewLags, priceRoundReviewLags, summarizeRoundReviewLags };
