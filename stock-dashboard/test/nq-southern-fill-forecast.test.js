const assert = require("node:assert/strict");
const test = require("node:test");
const { planHolds, evaluateFillRules, evaluateHorizonChoice, prepareCathayTransfer, sweepHorizonCosts,
  matchedVolatilityInputs, planTailHolds, evaluateTailRules, exactTailHorizonBound } = require("../lib/nq-southern-fill-forecast");

const protocol = { budgetCents: 400, ordinaryCents: 160, purchaseFeeBps: 0 };
const rows = [200, 200, 200, 200].map((headroom, i) => ({
  i, date: `2030-01-0${i + 1}`, nav: [10, 10, 10, 8][i],
  grossCents: 200, minOrderCents: 10, headroom, deposit: i === 0, bucket: i === 1 ? "drop" : "neither"
}));

test("guard holds nothing while the earliest queue has backlog larger than assumed spare", () => {
  const plan = rows.map((row, i) => (i === 0 ? { ...row, headroom: 40 } : row));
  const baseline = [40, 200, 160, 0];
  assert.deepEqual(planHolds(plan, baseline, protocol, () => true), [0, 0, 40, 0]);
  const r = evaluateFillRules(plan, protocol, { blind: () => true });
  assert.equal(r.actionableDays, 1);
  assert.deepEqual(r.forecastsAtAction.fixed, { available: 0, positive: 0, maxPredictedNetPercent: null });
  assert.equal(r.results.blind.holdDays, 1);
  assert.equal(r.results.blind.movedCents, 40);
  assert.ok(r.results.blind.edgePercent > 2.4 && r.results.blind.edgePercent < 2.5);
  assert.equal(r.results.blind.worstCancelOneHoldPercent, 0);
  const zero = evaluateFillRules(plan, protocol, { blind: () => true }, [], 0);
  assert.ok(Math.abs(zero.results.blind.edgePercent - 2.5) < 1e-8);
});

test("a later cap loss invalidates a previously chosen hold rather than backdating the decision", () => {
  const plan = rows.map((row, i) => ({ ...row, headroom: i === 3 ? 0 : i === 0 ? 40 : 200 }));
  const baseline = [40, 200, 160, 0];
  assert.deepEqual(planHolds(plan, baseline, protocol, () => true), [0, 0, 40, 0]);
  const r = evaluateFillRules(plan, protocol, { blind: () => true, earliest: () => false });
  assert.equal(r.results.blind.violations, 1);
  assert.equal(r.results.blind.edgePercent, null);
  assert.equal(r.results.earliest.edgePercent, 0);
});

test("Tail-only shifts require an earlier partial fill and do not touch a full first-day fill", () => {
  const partial = rows.map((row, i) => i ? row : { ...row, headroom: 40 });
  assert.deepEqual(planTailHolds(partial, [40, 200, 160, 0], protocol), [0, 0, 40, 0]);
  const smaller = { ...protocol, budgetCents: 40 };
  assert.deepEqual(planTailHolds(rows, [40, 0, 0, 0], smaller), [0, 0, 0, 0]);
  const accessDelay = partial.map((row, i) => ({ ...row, headroom: i === 0 ? 0 : 200 }));
  assert.deepEqual(planTailHolds(accessDelay, [0, 40, 0, 0], smaller), [0, 0, 0, 0]);
});

test("Tail-only shifts do not touch combined old backlog and a fresh deposit", () => {
  const plan = rows.map((row, i) => ({ ...row, deposit: i === 0 || i === 1, grossCents: 300 }));
  assert.deepEqual(planTailHolds(plan, [150, 200, 200, 250], protocol), [0, 0, 0, 0]);
});

test("The tail bound excludes a failed next-day fill without changing the causal choices", () => {
  const partial = rows.map((row, i) => i ? row : { ...row, headroom: 40 });
  const okay = evaluateTailRules(partial, protocol, { blind: () => true, drop: ({ bucket }) => bucket === "drop" }, 0);
  assert.equal(okay.actionableTails, 1);
  assert.ok(Math.abs(okay.hindsight.edgePercent - 2.5) < 1e-8);
  assert.equal(okay.results.blind.movedCents, 40);
  assert.equal(okay.results.drop.movedCents, 0);
  assert.equal(okay.actualNextCapacityBound.movedCents, 160);
  assert.ok(Math.abs(okay.actualNextCapacityBound.edgePercent - 10) < 1e-8);
  const blocked = evaluateTailRules(partial.map((row, i) => i === 3 ? { ...row, headroom: 0 } : row),
    protocol, { blind: () => true }, 0);
  assert.equal(blocked.actionableTails, 1);
  assert.equal(blocked.feasibleWithHindsight, 0);
  assert.equal(blocked.hindsight.edgePercent, 0);
  assert.equal(blocked.actualNextCapacityBound.movedCents, 0);
  assert.equal(blocked.results.blind.holdDays, 1);
  assert.equal(blocked.results.blind.edgePercent, null);
});

test("The expanded hindsight menu can choose a lag unavailable to the causal model", () => {
  const plan = Array.from({ length: 8 }, (_, i) => ({ ...rows[0], i, date: `2030-01-0${i + 1}`,
    nav: i === 5 ? 5 : 10, headroom: i === 0 ? 40 : 200, deposit: i === 0 }));
  const fixed = exactTailHorizonBound(plan, protocol, 0, [1, 2, 5]);
  const flexible = exactTailHorizonBound(plan, protocol, 0);
  assert.equal(fixed.edgePercent, 0);
  assert.equal(flexible.actionsByLag[3], 1);
  assert.equal(flexible.movedCents, 160);
  assert.ok(Math.abs(flexible.edgePercent - 40) < 1e-8);
  const forecast = evaluateHorizonChoice(plan, protocol, 0, (_, lag) => ({ model: lag === 2 ? 1 : 0 }), ["model"], true);
  assert.equal(forecast.actionableDays, 1);
  assert.equal(forecast.results.model.holdCounts[2], 1);
  assert.equal(forecast.results.model.movedCents, 40);
});

test("Do not certify independently maximizing tails that could share the same capacity", () => {
  const plan = Array.from({ length: 11 }, (_, i) => ({ ...rows[0], i, date: `2030-01-${String(i + 1).padStart(2, "0")}`,
    deposit: i === 0 || i === 3 }));
  assert.deepEqual(exactTailHorizonBound(plan, protocol, 0),
    { status: "overlapping_tail_windows_not_certified", tails: 2 });
});

test("two-day forecast cannot release on day one or inspect the eventual capacity at selection", () => {
  const plan = rows.map((row, i) => ({ ...row, headroom: i === 2 ? 1 : row.headroom, deposit: i === 0 }));
  const sizing = { ...protocol, budgetCents: 40 };
  const rules = { first: ({ i }) => i === 0 };
  assert.equal(evaluateFillRules(plan, sizing, rules, [], 0).results.first.edgePercent, 0);
  const two = evaluateFillRules(plan, sizing, rules, [], 0, 2).results.first;
  assert.equal(two.holdDays, 1);
  assert.equal(two.violations, 1);
  assert.equal(two.edgePercent, null);
});

test("mixed horizons lock on the source date, including a collision at later access", () => {
  const plan = Array.from({ length: 11 }, (_, i) => ({ ...rows[0], i, date: `2030-01-${String(i + 1).padStart(2, "0")}`,
    deposit: i === 0 || i === 3, nav: i === 5 ? 8 : 10, headroom: i === 5 ? 60 : 200 }));
  const predict = (row, lag) => ({ model: lag === (row.i === 0 ? 5 : 2) ? 3 : 1 });
  const score = (rowsAt) => evaluateHorizonChoice(rowsAt, { ...protocol, budgetCents: 40 }, 0, predict, ["model"]).results.model;
  const collided = score(plan);
  assert.deepEqual(collided.holdCounts, { 1: 0, 2: 1, 5: 1 });
  assert.equal(collided.violations, 1);
  assert.equal(collided.edgePercent, null);
  const repriced = score(plan.map((row) => ({ ...row, headroom: 200 })));
  assert.equal(repriced.edgePercent, 25);
  assert.equal(repriced.worstCancelOneHoldPercent, 12.5);
});

test("exact sweep replays the first settled score at a breakpoint, not just the two cost endpoints", () => {
  const lane = (key, nextNav, predictedEdge) => ({ key, protocol: { ...protocol, budgetCents: 40 },
    plan: Array.from({ length: 7 }, (_, i) => ({ ...rows[0], i, date: `2030-01-0${i + 1}`,
      deposit: i === 0, nav: i === 1 ? nextNav : 10,
      horizonZero: { 1: { fit: predictedEdge }, 2: { fit: 0 }, 5: { fit: 0 } } })) });
  const r = sweepHorizonCosts([lane("loses", 11, 0.02), lane("wins", 9, 0.05)], { modelKeys: ["fit"] }).models.fit;
  assert.equal(r.breakpoints, 4);
  assert.equal(r.zero.totalHoldDays, 2);
  assert.ok(r.zero.weakestPercent < 0);
  assert.equal(r.maxPremium.totalHoldDays, 0);
  assert.ok(Math.abs(r.bestActive.premiumBps - 2) < 0.00001);
  assert.equal(r.bestActive.weakestLane, "loses");
  assert.equal(r.bestActive.weakestPercent, 0);
  assert.equal(r.bestActiveAfterCancel.weakestAfterCancelPercent, 0);
});

test("price and both rank variants use the same paired coverage and one extra US-session lag", () => {
  const row = { date: "2030-01-03", priorCloseDate: "2030-01-02",
    vxnRanks: { 0: 99, 1: 30 }, realizedRanks: { 0: 90, 1: 0 } };
  const incomplete = { ...row, date: "2030-01-04", vxnRanks: { 0: 99 } };
  const records = new Map([row, incomplete].map((r) => [r.date, r]));
  for (const [variant, expected] of [["price", []], ["implied", [30]], ["realized", [0]]]) {
    const select = matchedVolatilityInputs(records, variant);
    assert.deepEqual(select(row), expected);
    assert.equal(select(incomplete), null);
    assert.throws(() => select({ ...row, priorCloseDate: "2030-01-01" }), /paired prior close/);
  }
});

test("the nonlinear rank branches share the same price interactions with the no-rank control", () => {
  const row = { date: "2030-01-03", priorCloseDate: "2030-01-02", vxnRanks: { 1: 90 }, realizedRanks: { 1: 60 } };
  const registry = new Map([[row.date, row]]);
  const select = (key) => matchedVolatilityInputs(registry, key, { interactions: true })(row, [-5, 2, 0, 1, 17]);
  assert.deepEqual(select("price"), [5, 2, 2, -85, 34]);
  assert.deepEqual(select("implied"), [5, 2, 2, -85, 34, 90, 10, -2, 0.8, 0.8]);
  assert.deepEqual(select("realized"), [5, 2, 2, -85, 34, 60, 0, -0.5, 0.2, 0.2]);
});

test("paired fund and index training stays frozen across later evaluation years", () => {
  const market = Array.from({ length: 7000 }, (_, i) => ({
    date: new Date(Date.UTC(2009, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i / 50 + i % 9
  }));
  const cathay = market.filter(({ date }) => date >= "2011-01-01").map(({ date, adjustedClose }, i) =>
    ({ date, nav: adjustedClose + i % 7 }));
  const evaluation = ["2024-05-01", "2026-10-01"].map((date) => {
    const i = market.findIndex((row) => row.date === date);
    return { date, priorCloseDate: market[i - 1].date };
  });
  const report = prepareCathayTransfer(evaluation, market, cathay);
  assert.deepEqual(Object.keys(report.training.years), ["2024"]);
  assert.ok(report.training.years[2024].lastMark < "2023-12-18");
  assert.equal(report.training.years[2024].labelCeiling, "2023-12-18");
  assert.ok(report.observations.every(({ nextEntryForecasts }) => Object.values(nextEntryForecasts).length === 4));
  const revised = cathay.map((row) => row.date >= "2023-12-18" ? { ...row, nav: row.nav * 20 } : row);
  assert.deepEqual(prepareCathayTransfer(evaluation, market, revised), report);
  const noPremium = prepareCathayTransfer(evaluation, market, cathay, 0);
  for (const [i, { nextEntryForecasts }] of report.observations.entries()) for (const [key, net] of Object.entries(nextEntryForecasts)) {
    assert.ok(Math.abs(noPremium.observations[i].nextEntryForecasts[key] - ((net + 100) * 1.001 - 100)) < 1e-8);
  }
  assert.throws(() => prepareCathayTransfer([{ date: "2023-12-31" }], market, cathay), /post-training/);
  const matched1 = prepareCathayTransfer(evaluation, market, cathay, 10, { matchLag: 2 });
  const matched2 = prepareCathayTransfer(evaluation, market, cathay, 10, { labelLag: 2 });
  assert.deepEqual(matched1.training, matched2.training);
  assert.equal(matched1.training.fixed.trainingDays, report.training.fixed.trainingDays - 1);
  assert.notDeepEqual(matched1.observations, matched2.observations);
  const matched5 = prepareCathayTransfer(evaluation, market, cathay, 10, { labelLag: 5 });
  const matched1of5 = prepareCathayTransfer(evaluation, market, cathay, 10, { matchLag: 5 });
  assert.deepEqual(matched5.training, matched1of5.training);
  assert.equal(matched5.training.fixed.trainingDays, report.training.fixed.trainingDays - 4);
  const modes = ["matchedLinear", "conservativeSimilar", "similarNarrow", "similarWide"];
  const alteredMarket = market.map((r, i) => ({ ...r,
    adjustedClose: (100 + Math.sin(i * Math.PI / 3) + 2 * Math.cos(i * Math.PI / 17)) * (r.date === "2026-09-30" ? 10 : 1) }));
  const local = modes.map((similarMode) => prepareCathayTransfer(evaluation, alteredMarket, cathay, 10, { similarMode }));
  assert.ok(local.every((fit) => Object.keys(fit.observations[1].nextEntryForecasts).length === 0));
  assert.ok(local.every((fit) => Number.isFinite(fit.observations[0].nextEntryForecasts.fixedNav)));
  const [_, guarded, narrow, wide] = local.map((fit) => fit.observations[0].nextEntryForecasts.fixedNav);
  assert.equal(guarded, Math.min(narrow, wide));
});
