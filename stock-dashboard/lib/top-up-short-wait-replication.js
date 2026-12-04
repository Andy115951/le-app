const { isDate } = require("./drawdown-vxn-study");

const DAYS = [1, 7, 14, 21, 28];
const POLICIES = ["fixedOne", "fixedFive", "pooled", "atArrival", "sequential", "depthConditioned"];
const EPS = 1e-8;

function checkedStage({ id, from, through, fit, series }) {
  const end = series[0]?.report;
  if (fit?.status !== "trained" || !isDate(fit.trainMark) || fit.trainMark >= from ||
      series.some(({ report }) => report?.status !== "priced" || !isDate(report.mark) ||
        report.mark < from || report.mark > through || report.trainMark !== fit.trainMark ||
        !Number.isSafeInteger(report.principalCents) || report.principalCents <= 0 ||
        !Number.isSafeInteger(report.lots) || report.lots <= 0 || report.mark !== end.mark ||
        report.principalCents !== end.principalCents || report.lots !== end.lots)) {
    throw new Error(`Missing chronological or matched valuation evidence for ${id}`);
  }
  return { id, from, through, mark: end.mark, principalCents: end.principalCents, lots: end.lots, series };
}

function scoreStage(stage, policy) {
  const edges = Object.fromEntries(stage.series.map(({ basis, report, depthKey, depth }) => {
    if (policy !== "depthConditioned") return [basis, report.policies?.[policy]?.edgeVsEarliestPercent];
    const result = depth?.evaluation?.[depthKey];
    if (result?.status !== "priced" || result.mark !== report.mark || result.principalCents !== report.principalCents ||
        result.lots !== report.lots ||
        Math.abs(result.parent?.edgeVsEarliestPercent - report.policies.sequential.edgeVsEarliestPercent) > EPS ||
        !Number.isFinite(result.parent?.edgeVsEarliestPercent)) throw new Error(`Unmatched depth replay: ${stage.id}:${basis}`);
    return [basis, result.augmented?.edgeVsEarliestPercent];
  }));
  const values = Object.values(edges);
  if (!values.length || !values.every(Number.isFinite)) throw new Error(`Missing edge for ${policy} in ${stage.id}`);
  const worst = Math.min(...values), best = Math.max(...values);
  return { edgesVsEarliestPercent: edges, worstEdgePercent: worst,
    result: worst > EPS ? "lead_on_all_bases" : best < -EPS ? "trail_on_all_bases" :
      values.every((n) => Math.abs(n) <= EPS) ? "tie_on_all_bases" : "mixed_bases" };
}

function regretReplay(rows) {
  const ids = Object.keys(rows[0].byStage);
  const policies = ["earliest", ...rows.map(({ policy }) => policy)];
  const stages = ids.map((id) => {
    const { from, through, mark, edgesVsEarliestPercent } = rows[0].byStage[id];
    const scenarios = Object.keys(edgesVsEarliestPercent).map((basis) => {
      const edges = Object.fromEntries([["earliest", 0], ...rows.map(({ policy, byStage }) => [policy, byStage[id].edgesVsEarliestPercent[basis]])]);
      return { edges, best: Math.max(...Object.values(edges)) };
    });
    return { id, from, through, mark, scenarios };
  });
  if (stages.some((stage, i) => i > 0 && stages[i - 1].through >= stage.from)) throw new Error("Regret replay requires ordered, disjoint stages");
  const decision = (history) => {
    const worstRegretPoints = Object.fromEntries(policies.map((policy) => [policy,
      Math.max(...history.flatMap(({ scenarios }) => scenarios.map(({ edges, best }) => best - edges[policy])))]));
    const min = Math.min(...Object.values(worstRegretPoints));
    return { worstRegretPoints, lowestHistoricalRegret: policies.filter((name) => worstRegretPoints[name] <= min + EPS) };
  };
  const forward = stages.map((stage, i) => {
    const history = stages.slice(0, i).filter(({ mark }) => mark < stage.from);
    const chosen = history.length >= 2 ? decision(history).lowestHistoricalRegret[0] : "earliest";
    const worstEdgePercent = Math.min(...stage.scenarios.map(({ edges }) => edges[chosen]));
    return { id: stage.id, chosen, using: history.map(({ id }) => id), worstEdgePercent,
      edgeRangePercent: [worstEdgePercent, Math.max(...stage.scenarios.map(({ edges }) => edges[chosen]))] };
  });
  return { retrospective: decision(stages), rollingFromCompletedStages: forward,
    testsBeatingEarliestOnAllBases: forward.filter(({ worstEdgePercent }) => worstEdgePercent > EPS).length };
}

function buildShortWaitReplication({ vintage, recent }) {
  if (vintage?.scope !== "early_vintage_chronological_proxy_and_same_market_fund_transfer_not_prospective" ||
      vintage.through !== "2014-12-31" || recent?.scope !== "historical_fixed_stopping_policy_no_prospective_evidence" ||
      !isDate(recent.through) || recent.through < "2026-01-01" || recent.maxWait !== 5) {
    throw new Error("Use the matching early-vintage and recent five-day reports");
  }
  const scored = DAYS.map((day) => {
    const old = vintage.paydays?.[day], modern = recent.paydays?.[day];
    const proxy = (fitKey, id, from, through, bases = ["indexClose", "indexGross"]) => {
      const fit = old?.[fitKey];
      return checkedStage({ id, from, through, fit, series: bases.map((basis) => ({
        basis, report: fit?.evaluations?.[id]?.[basis], depth: fit?.depthConditioned, depthKey: `${id}:${basis}` })) });
    };
    const fund = (fitKey, id, from, through, bases) => {
      const fit = modern?.[fitKey];
      return checkedStage({ id, from, through, fit, series: bases.map(([basis, key]) => ({
        basis, report: fit?.evaluations?.[key], depth: fit?.depthConditioned, depthKey: key })) });
    };
    const stages = [
      proxy("pre2000", "years2000to2002", "2000-01-01", "2002-12-31"),
      proxy("pre2000", "years2003to2007", "2003-01-01", "2007-12-31"),
      proxy("pre2008", "years2008to2009", "2008-01-01", "2009-12-31"),
      proxy("pre2008", "years2010to2014", "2010-01-01", "2014-12-31"),
      fund("earlier", "cathay2015to2019", "2015-01-01", "2019-12-31", [["cathay", "cathay2015to2019"]]),
      fund("main", "cathay2020to2024", "2020-01-01", "2024-12-31", [["cathay", "cathay2020to2024"]]),
      fund("main", "pairedFrom2025", "2025-01-01", recent.through, [["cathay", "cathayFrom2025"], ["southern", "southernFrom2025"]])
    ];
    const overlap = proxy("pre2008", "fundTransfer2011to2014", "2011-01-01", "2014-12-31", ["indexClose", "indexGross", "cathay"]);
    return POLICIES.map((policy) => {
      const byStage = Object.fromEntries(stages.map((stage) => {
        const { id, from, through, mark, principalCents, lots } = stage;
        return [id, { from, through, mark, principalCents, lots, ...scoreStage(stage, policy) }];
      }));
      const results = Object.values(byStage);
      const wins = results.filter(({ result }) => result === "lead_on_all_bases").length;
      return { policy, day, wins, worstEdgePercent: Math.min(...results.map(({ worstEdgePercent }) => worstEdgePercent)),
        allStagesLead: wins === results.length, byStage,
        overlappingFundTransfer: { overlaps: stages[3].id, ...scoreStage(overlap, policy) } };
    });
  }).flat();
  return { scope: "nonoverlapping_evaluation_stages_not_independent_or_prospective", through: recent.through,
    baseline: "earliest_eligible_extra_execution", productionChangeAuthorized: false, compared: scored.length,
    reviewCandidates: scored.filter(({ allStagesLead }) => allStagesLead).map(({ policy, day }) => ({ policy, day })),
    regretByFundingDay: Object.fromEntries(DAYS.map((day) => [day, regretReplay(scored.filter((row) => row.day === day))])), scored };
}

module.exports = { buildShortWaitReplication, scoreStage, regretReplay };
