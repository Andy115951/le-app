const assert = require("node:assert/strict");
const test = require("node:test");
const { buildShortWaitReplication, scoreStage, regretReplay } = require("../lib/top-up-short-wait-replication");

test("multiple valuations of one period count as one win, and a weak basis cannot be hidden", () => {
  const stage = (values) => ({ id: "sample", series: values.map(([basis, value]) =>
    ({ basis, report: { policies: { fixedOne: { edgeVsEarliestPercent: value } } } })) });
  assert.equal(scoreStage(stage([["first", 0.1], ["second", 0.2]]), "fixedOne").result, "lead_on_all_bases");
  assert.equal(scoreStage(stage([["first", 0.1], ["second", -0.2]]), "fixedOne").result, "mixed_bases");
  assert.equal(scoreStage(stage([["first", 0], ["second", 0]]), "fixedOne").result, "tie_on_all_bases");
  assert.throws(() => scoreStage(stage([["first", 0.1], ["second", null]]), "fixedOne"), /Missing edge/);
});

test("rolling regret cannot select with test-period outcomes, and disjoint date order is mandatory", () => {
  function rows(nextEdge) {
    return ["fixedOne", "fixedFive"].map((policy) => ({ policy, byStage: Object.fromEntries(
      Array.from({ length: 3 }, (_, i) => {
        const year = 2030 + i;
        return [year, { from: `${year}-01-01`, through: `${year}-12-31`, mark: `${year}-12-03`,
          edgesVsEarliestPercent: { base: policy === "fixedOne" ? [0.3, 0.3, nextEdge][i] : 0 } }];
      })) }));
  }
  const result = regretReplay(rows(-0.6));
  assert.deepEqual(result.retrospective.lowestHistoricalRegret, ["earliest", "fixedFive"]);
  assert.deepEqual(result.rollingFromCompletedStages.map(({ chosen }) => chosen), ["earliest", "earliest", "fixedOne"]);
  assert.equal(result.rollingFromCompletedStages[2].worstEdgePercent, -0.6);
  assert.equal(regretReplay(rows(0.8)).rollingFromCompletedStages[2].chosen, "fixedOne");
  const invalid = rows(0.1);
  invalid[0].byStage[2031].through = "2032-01-01";
  assert.throws(() => regretReplay(invalid), /ordered, disjoint/);
});

test("replication uses seven windows, excluding overlapping fund transfer and rejecting mismatched principal", () => {
  const policies = Object.fromEntries(["fixedOne", "fixedFive", "pooled", "atArrival", "sequential"]
    .map((policy) => [policy, { edgeVsEarliestPercent: 0 }]));
  const fit = (trainMark) => ({ status: "trained", trainMark, evaluations: {}, depthConditioned: { evaluation: {} } });
  const legacy = (day) => {
    const old = { pre2000: fit("1999-12-01"), pre2008: fit("2007-12-01") };
    for (const [vintage, block, mark] of [
      ["pre2000", "years2000to2002", "2002-12-01"], ["pre2000", "years2003to2007", "2007-12-01"],
      ["pre2008", "years2008to2009", "2009-12-01"], ["pre2008", "years2010to2014", "2014-12-01"],
      ["pre2008", "fundTransfer2011to2014", "2014-12-01"]
    ]) {
      const f = old[vintage];
      const overlapping = block.startsWith("fundTransfer");
      const row = { status: "priced", mark, lots: 6, principalCents: 2400, trainMark: f.trainMark, policies };
      f.evaluations[block] = Object.fromEntries((overlapping ? ["indexClose", "indexGross", "cathay"] : ["indexClose", "indexGross"])
        .map((basis) => {
          f.depthConditioned.evaluation[`${block}:${basis}`] = { ...row, parent: { edgeVsEarliestPercent: 0 },
            augmented: { edgeVsEarliestPercent: overlapping ? 1 : day === 7 ? 0.01 : 0 } };
          return [basis, { ...row }];
        }));
    }
    return old;
  };
  const modern = (day) => {
    const latest = { earlier: fit("2014-12-01"), main: fit("2019-12-01") };
    for (const [name, key, mark] of [
      ["earlier", "cathay2015to2019", "2019-12-01"], ["main", "cathay2020to2024", "2024-12-01"],
      ["main", "cathayFrom2025", "2026-09-01"], ["main", "southernFrom2025", "2026-09-01"]
    ]) {
      const f = latest[name];
      const row = { status: "priced", mark, lots: 6, principalCents: 2400, trainMark: f.trainMark, policies };
      f.evaluations[key] = { ...row };
      f.depthConditioned.evaluation[key] = { ...row, parent: { edgeVsEarliestPercent: 0 },
        augmented: { edgeVsEarliestPercent: day === 7 ? 0.01 : 0 } };
    }
    return latest;
  };
  const days = [1, 7, 14, 21, 28];
  const vintage = { scope: "early_vintage_chronological_proxy_and_same_market_fund_transfer_not_prospective", through: "2014-12-31",
    paydays: Object.fromEntries(days.map((d) => [d, legacy(d)])) };
  const recent = { scope: "historical_fixed_stopping_policy_no_prospective_evidence", maxWait: 5, through: "2026-10-01",
    paydays: Object.fromEntries(days.map((d) => [d, modern(d)])) };
  const report = buildShortWaitReplication({ vintage, recent });
  assert.equal(report.compared, 30);
  assert.deepEqual(report.reviewCandidates, [{ policy: "depthConditioned", day: 7 }]);
  const tied = report.scored.find(({ policy, day }) => policy === "depthConditioned" && day === 1);
  assert.equal(tied.wins, 0);
  assert.equal(tied.overlappingFundTransfer.result, "lead_on_all_bases");
  recent.paydays[7].main.evaluations.southernFrom2025.principalCents++;
  assert.throws(() => buildShortWaitReplication({ vintage, recent }), /matched valuation evidence for pairedFrom2025/);
});
