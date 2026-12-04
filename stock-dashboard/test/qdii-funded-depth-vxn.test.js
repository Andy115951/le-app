const test = require("node:test");
const assert = require("node:assert/strict");
const { vxnWaitContrast, buildRanks, exactMatchedWaitPlacebos, matchedPriceControl,
  stressVxnPublication, studyFundedDepthVxn } = require("../lib/qdii-funded-depth-vxn");
const { summarizeVxnPaydays } = require("../lib/qdii-funded-depth-vxn-paydays");
const { vxnCandidates, worstThreshold, fitThresholds, thresholdMixBook } = require("../lib/qdii-funded-depth-vxn-thresholds");

test("The VXN placebo keeps the same wait count separately within each market round and valuation", () => {
  const groups = new Map([["a", [{ nominal: "one", ranks: [90, 85], gains: [8, -5] },
    { nominal: "two", ranks: [80, 99], gains: [-2, 3] }]],
  ["b", [{ nominal: "three", ranks: [92, 90], gains: [4, 7] }]]]);
  assert.deepEqual(vxnWaitContrast(groups, 2, 0, true), {
    gated: [12, 2], blind: [7, 6], price: [10, 5], retained: ["one", "three"], variedRounds: 1, variedEpisodes: ["a"]
  });
  assert.deepEqual(vxnWaitContrast(groups, 2, 0, false), {
    gated: [-2, 3], blind: [3, -1], price: [10, 5], retained: ["two"], variedRounds: 1, variedEpisodes: ["a"]
  });
});

test("Prior VXN ranks exclude the dealing date and extra lag changes which prior close can be used", () => {
  const days = Array.from({ length: 510 }, (_, i) => new Date(Date.UTC(2028, 0, 1 + i)).toISOString().slice(0, 10));
  const market = days.map((date) => ({ date }));
  const observations = days.map((date, i) => ({ date, value: i === 507 ? 99 : i === 509 ? 1000 : 10 }));
  assert.deepEqual(buildRanks([days[509]], market, observations).get(days[509]), [100, 0]);
  assert.deepEqual(buildRanks([days[509]], market, observations.filter(({ date }) => date !== days[507])).get(days[509]), [null, 0]);
});

test("Exact placebo uses identical placements across valuations, preserves each round's count and includes ties", () => {
  const row = (nominal, gains) => ({ nominal, gains });
  const groups = new Map([["first", [row("a", [9, 2]), row("b", [4, 7])]],
    ["second", [row("c", [2, 4]), row("d", [2, 4])]], ["fixed", [row("e", [2, 2])]]]);
  const same = exactMatchedWaitPlacebos(groups, ["a", "c", "e"], [100, 100]);
  assert.equal(same.plans, 4);
  assert.equal(same.variedRounds, 2);
  assert.equal(same.observedWeakestPercent, 8);
  assert.equal(same.bestWeakestPercent, 8);
  assert.equal(same.strictlyHigherWeakest, 0);
  assert.equal(same.tiedWeakest, 4);
  assert.equal(same.strictlyBetterEveryValuation, 0);
  assert.equal(exactMatchedWaitPlacebos(groups, ["e"], [100, 100]).status, "only_observed_placement");
  assert.throws(() => exactMatchedWaitPlacebos(groups, ["missing"], [100, 100]), /Unknown wait/);
});

test("Exact control reports rather than silently truncates large comparison sets", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ nominal: String(i), gains: [1] }));
  const result = exactMatchedWaitPlacebos(new Map([["only", rows]]), rows.slice(0, 15).map(({ nominal }) => nominal), [100]);
  assert.deepEqual(result, { status: "enumeration_limit", plans: "155117520", variedRounds: 1 });
});

test("Price matching prevents substitutions across drop, depth or realized-volatility buckets", () => {
  const row = (nominal, depth20, drop2, rv, gain) => ({ nominal, episode: "same", state: { depth20, drop2 },
    realizedRanks: { 1: rv }, gains: [gain] });
  const rows = [row("a", true, false, 96, 5), row("b", true, false, 85, 3), row("c", true, false, 91, 1),
    row("d", true, true, 95, 60), row("e", false, false, 95, 70)];
  const price = matchedPriceControl(rows, ["a"], [100], ["index"], 1, false, true);
  assert.equal(price.mixedStrata, 1);
  assert.equal(price.ranking.plans, 3);
  assert.equal(price.deltaVsBlindPoints.index, 2);
  const vol = matchedPriceControl(rows, ["a"], [100], ["index"], 1, true, true);
  assert.equal(vol.mixedStrata, 1);
  assert.equal(vol.ranking.plans, 2);
  assert.equal(vol.ranking.variedStrata, 1);
  assert.deepEqual(vol.informativeRounds, ["same"]);
  assert.equal(vol.deltaVsBlindPoints.index, 2);
  const noAlternatives = matchedPriceControl(rows, ["d"], [100], ["index"], 1, true, true);
  assert.equal(noAlternatives.mixedStrata, 0);
  assert.equal(noAlternatives.deltaVsBlindPoints, null);
  assert.equal(matchedPriceControl(rows, ["a"], [100], ["index"], 0, true, true).status, "incomplete_price_state");
});

test("VXN outage bounds use one shared observation per outage and preserve the price-only buys", () => {
  const row = (nominal, date, gains) => ({ nominal, sourceDates: [date, date], gains });
  const a = "2030-02-27", b = "2030-03-27", c = "2030-04-26";
  const rows = [row("a", a, [4, 1]), row("a2", a, [2, -2]), row("b", b, [2, 5]), row("c", c, [-3, 3])];
  const priceOnly = [...rows, row("without-vxn", null, [10, 5])];
  const out = stressVxnPublication(rows, rows.map(({ nominal }) => nominal), priceOnly, [100, 100], ["index", "fund"], 0);
  assert.deepEqual(out.index[1], { vsEarliestPercent: -1, vsPricePoints: -16,
    missingVxnDates: [a], cancelledWaits: ["a", "a2"] });
  assert.deepEqual(out.index[2].missingVxnDates, [a, b]);
  assert.deepEqual(out.fund[2].missingVxnDates, [b, c]);
  assert.equal(out.fund[0].vsPricePoints, -5);
  assert.throws(() => stressVxnPublication(priceOnly, ["without-vxn"], priceOnly, [100, 100], ["index", "fund"], 0), /exact VXN/);
});

test("The payday panel keeps funded principal but disables waiting on unmatched market rounds", () => {
  const lane = (episode) => ({ lags: [0, 2], menus: [{ nominal: "2030-01-28", episode,
    firstOpening: "2030-01-28", lateOpening: "2030-01-29", timelyState: { depth20: true }, lateState: { depth20: true },
    timely: [{ base: 100, gain: 0 }, { base: 100, gain: 2 }], late: [{ base: 100, gain: 0 }, { base: 100, gain: 2 }] }],
  replay: ({ selected }) => { assert.equal(selected.size, 0); return 0; } });
  const lanes = { index: lane("2030-01-04"), fund: lane("2030-01-05") };
  const market = [{ date: "2030-01-25", adjustedClose: 100 }];
  assert.equal(studyFundedDepthVxn(lanes, market, []).status, "unmatched_receipts");
  const shared = studyFundedDepthVxn(lanes, market, [], { intersectEpisodes: true, includeExact: false });
  assert.equal(shared.nominalMonths, 1);
  assert.equal(shared.receiptsWithoutSharedRound, 1);
  assert.equal(shared.onTime.eligible, 0);
  assert.equal(shared.sourceOutages.onTime.conservativeLag1.highOnly[0].vsEarliestPercent.vsEarliestPercent, 0);
});

test("Payday summaries count ties and unavailable matched controls separately from losses", () => {
  const summary = summarizeVxnPaydays([{ payday: 5, onTime: 0, matchedPriceUnderMiss: null },
    { payday: 7, onTime: -0.02, matchedPriceUnderMiss: 0.04 }, { payday: 28, onTime: 0.01, matchedPriceUnderMiss: -0.03 }]);
  assert.deepEqual(summary.onTime, { compared: 3, ahead: 1, behind: 1,
    best: { payday: 28, value: 0.01 }, weakest: { payday: 7, value: -0.02 } });
  assert.equal(summary.matchedPriceUnderMiss.compared, 2);
  assert.equal(summary.matchedPriceUnderMiss.behind, 1);
});

test("Threshold equivalence uses observed rank boundaries, and locks the old fit before evaluation", () => {
  const row = (rank, gain, date) => ({ ranks: [rank, rank + 1], gains: [gain], sourceDates: [date, date] });
  const panel = (era, gains) => ({ era, names: ["index"], scenarios: [{ missed: null, denom: [100],
    covered: [row(25, gains[0], "2030-01-25"), row(75, gains[1], "2030-02-27")] }] });
  const early = panel("early", [4, -2]), later = panel("later", [-6, 1]);
  const mode = { oneMiss: false, riskLags: [0], outage: false };
  const cells = vxnCandidates(early.scenarios, [0]);
  assert.equal(cells.length, 9);
  assert.ok(cells.every(({ threshold }) => threshold === null || [0, 25, 75, 100].includes(threshold)));
  const lock = fitThresholds([early], mode).strongest;
  assert.deepEqual(lock.rule, { direction: "below", threshold: 75 });
  assert.equal(lock.weakest.edgePercent, 4);
  assert.equal(worstThreshold([later], lock.rule, mode).edgePercent, -6);
  const joint = fitThresholds([early, later], mode);
  assert.equal(joint.strongest.rule.direction, "earliest");
  assert.ok(joint.strongestWithWaitInEveryEra.weakest.edgePercent < 0);
  assert.deepEqual(worstThreshold([early], lock.rule, { ...mode, outage: true }), {
    era: "early", valuation: "index", missed: null, publicationLag: 1, edgePercent: 0, missingVxnDate: "2030-01-25"
  });
});

function mixPanel(era, gains) {
  const covered = [25, 50, 75].map((rank, i) => ({ nominal: "lot" + i, ranks: [rank, rank], gains: [gains[i]],
    sourceDates: ["observation" + i, "observation" + i] }));
  return { era, names: ["index"], scenarios: [{ missed: null, denom: [100], covered }],
    lanes: { index: { replay: ({ selected }) => covered.reduce((sum, row) => sum + (selected.has(row.nominal) ? row.gains[0] : 0), 0) } } };
}

test("A fixed mixture of opposite rank gates may beat earliest even when no pure gate does", () => {
  const panels = [mixPanel("early", [4, -10, -1]), mixPanel("later", [-1, -10, 4])];
  const mode = { oneMiss: false, riskLags: [0], outage: false };
  const rules = vxnCandidates(panels.flatMap((p) => p.scenarios), mode.riskLags);
  assert.equal(fitThresholds(panels, mode).candidatesAhead, 0);
  const fit = thresholdMixBook(panels, rules, mode).certify();
  assert.equal(fit.certifiedUpperPercent, 1.5);
  assert.deepEqual(fit.certificate.map(({ weight }) => weight), [0.5, 0.5]);
  assert.deepEqual(fit.weights.map(({ weight }) => weight), [0.5, 0.5]);
  const early = thresholdMixBook(panels.slice(0, 1), rules, mode).certify();
  assert.equal(thresholdMixBook(panels.slice(1), rules, mode).weakest(early.solverWeights).edgePercent, -1);
});

test("A missing observation is common to all mixture rules, not picked separately for each rule", () => {
  const panels = [mixPanel("only", [4, -15, 4])];
  const mode = { oneMiss: false, riskLags: [0], outage: true };
  const rules = vxnCandidates(panels[0].scenarios, mode.riskLags);
  assert.equal(fitThresholds(panels, mode).candidatesAhead, 0);
  const fit = thresholdMixBook(panels, rules, mode).certify();
  assert.equal(fit.scenarios, 4);
  assert.equal(fit.certifiedUpperPercent, 2);
  assert.equal(fit.worst.edgePercent, 2);
});
