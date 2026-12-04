const test = require("node:test");
const assert = require("node:assert/strict");
const { replayDay28Queue } = require("../lib/top-up-day28-southern-queue");
const { auditQueueArrivalSpread, compareArrivalPlan } = require("../lib/top-up-day28-queue-arrival");
const protocol = { waitSessions: 22, reservePercent: 50, purchaseFeeBps: 0, ordinaryCents: 16000 };

function series(capacity) {
  const market = Array.from({ length: 410 }, (_, i) => ({
    date: new Date(Date.UTC(2019, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 + i
  }));
  const rows = market.slice(370).map(({ date }, index) => ({
    date, index, nav: 1 + index / 100, headroom: capacity(index), minOrderCents: 100
  }));
  return { market, rows, deposits: [{ index: 0, nominal: "2020-01-28", date: rows[0].date }], lot: 4000, protocol };
}

test("capacity can make early and delayed release produce the same actual modeled fills", () => {
  const masked = replayDay28Queue(series((i) => i < 22 ? 0 : 4000));
  assert.equal(masked.status, "fully_matched");
  assert.equal(masked.nearHighLots, 1);
  assert.equal(masked.policies.pullbackOne.changedFillDays, 0);
  assert.equal(masked.policies.pullbackOne.edgePercent, 0);
  const uncapped = replayDay28Queue(series(() => Infinity));
  assert.equal(uncapped.matchedPrincipalCents, 4000);
  assert.ok(uncapped.policies.pullbackOne.edgePercent < uncapped.policies.nearHighFive.edgePercent);
  assert.ok(uncapped.earliest.terminalCents > masked.earliest.terminalCents);
});

test("returns are suppressed if the held tail cannot clear the quota", () => {
  const report = replayDay28Queue(series((i) => i === 0 ? 4000 : 0));
  assert.equal(report.status, "unmatched_principal");
  assert.equal(report.earliest.investedCents, 4000);
  assert.equal(report.policies.nearHighFive.waitingCents, 2000);
  assert.equal(report.policies.nearHighFive.edgePercent, null);
});

test("hindsight retains earliest as a feasible choice when all possible waits make unit cost higher", () => {
  const report = replayDay28Queue({ ...series(() => Infinity), includeFrontier: true });
  assert.equal(report.hindsight.status, "priced");
  assert.ok(report.policies.pullbackOne.edgePercent < 0);
  for (const bound of Object.values(report.hindsight.bounds)) assert.equal(bound.upperPercent, 0);
  const missing = replayDay28Queue({ ...series(() => 0), includeFrontier: true });
  assert.equal(missing.hindsight.status, "earliest_unmatched_principal");
});

test("a masked release has no simulated fee and unmatched principal has no relative edge", () => {
  const check = (capacity) => {
    const input = series(capacity);
    return compareArrivalPlan({ ...input, arrivals: input.deposits, lags: [22], markIndex: 28 });
  };
  const masked = check((i) => i < 22 ? 0 : 4000);
  assert.equal(masked.matched, true);
  assert.equal(masked.changedFillDays, 0);
  assert.equal(masked.reallocatedCents, 0);
  assert.equal(masked.netEdgePercent, 0);
  assert.deepEqual(masked.breakEvenSurcharge, { status: "no_finite_limit", bps: null });
  const unmatched = check((i) => i === 0 ? 4000 : 0);
  assert.equal(unmatched.matched, false);
  assert.equal(unmatched.netEdgePercent, null);
  assert.deepEqual(unmatched.breakEvenSurcharge, { status: "unmatched_principal", bps: null });
  assert.equal(unmatched.earliestUnfilledCents, 0);
  assert.equal(unmatched.candidateUnfilledCents, 2000);
});

test("the scenario charge applies only to fills gained on a different date", () => {
  const input = series(() => Infinity);
  const result = compareArrivalPlan({ ...input, arrivals: input.deposits, lags: [22], markIndex: 29 });
  const delayedShareCost = 0.5 / input.rows[22].nav * (10 / 10010);
  assert.equal(result.reallocatedCents, 2000);
  assert.ok(Math.abs(result.grossEdgePercent - result.netEdgePercent - delayedShareCost * 100) < 1e-10);
  assert.deepEqual(result.breakEvenSurcharge, { status: "already_behind", bps: null });
});

test("a positive moved fill has an exact fee threshold and a gross tie cannot pay any fee", () => {
  const input = series(() => Infinity);
  const check = () => compareArrivalPlan({ ...input, arrivals: input.deposits, lags: [22], markIndex: 29 });
  input.rows[22].nav = 0.97;
  const { breakEvenSurcharge } = check();
  assert.equal(breakEvenSurcharge.status, "finite");
  const netUnits = (bps) => 2000 + 2000 / (0.97 * (1 + bps / 10000));
  assert.ok(Math.abs(netUnits(breakEvenSurcharge.bps) - 4000) < 1e-8);
  assert.ok(netUnits(breakEvenSurcharge.bps - 1) > 4000);
  assert.ok(netUnits(breakEvenSurcharge.bps + 1) < 4000);
  input.rows[22].nav = 1;
  assert.deepEqual(check().breakEvenSurcharge, { status: "finite", bps: 0 });
});

test("one and two monthly offsets are enumerated once and keep both arms on the same mark", () => {
  const input = series(() => Infinity);
  input.rows = input.market.slice(280).map(({ date }, index) => ({ date, index, nav: 1 + index / 100,
    headroom: Infinity, minOrderCents: 100 }));
  input.deposits = [8, 38, 68].map((index, i) => ({ index, nominal: `2019-${10 + i}-28` }));
  const report = auditQueueArrivalSpread(input);
  assert.equal(report.fundingMonths.length, 3);
  assert.equal(report.stress.oneChangedMonth.scenarios, 12);
  assert.equal(report.stress.twoChangedMonths.scenarios, 48);
  assert.equal(report.stress.twoChangedMonths.matched, 48);
  assert.equal(report.stress.twoChangedMonths.worstNet.shifts.length, 2);
  for (const row of input.rows) row.nav = 2 - row.index / 100;
  const favorable = auditQueueArrivalSpread(input).onTimeOnly.stress.twoChangedMonths;
  assert.equal(favorable.grossWorse, 0);
  assert.equal(favorable.commonSurchargeLimit.status, "finite");
  assert.ok(favorable.commonSurchargeLimit.bps > 0);
  assert.equal(favorable.commonSurchargeLimit.bps, favorable.lowestFiniteBreakEven.bps);
  for (const row of input.rows) row.headroom = 0;
  const uninvested = auditQueueArrivalSpread(input).onTimeOnly.stress.twoChangedMonths;
  assert.deepEqual(uninvested.commonSurchargeLimit, { status: "incomplete_principal_match", bps: null });
});

test("an off-plan arrival vetoes the wait but never removes the funded lot", () => {
  const input = series(() => Infinity);
  input.deposits = [{ index: 4, nominal: "2020-01-28" }];
  const report = auditQueueArrivalSpread(input);
  const guard = report.onTimeOnly;
  assert.deepEqual(guard.fixed[0], report.fixed[0]);
  for (const offset of [-2, -1, 1, 2]) {
    const row = guard.fixed[offset];
    assert.equal(row.matched, true);
    assert.equal(row.candidateUnfilledCents, 0);
    assert.equal(row.changedFillDays, 0);
    assert.equal(row.netEdgePercent, 0);
  }
  assert.equal(guard.stress.oneChangedMonth.matched, 4);
  assert.equal(guard.stress.oneChangedMonth.unchangedFills, 4);
  assert.equal(guard.stress.oneChangedMonth.grossWorse, 0);
  assert.deepEqual(guard.stress.oneChangedMonth.commonSurchargeLimit, { status: "no_finite_limit", bps: null });
  assert.equal(report.stress.oneChangedMonth.grossWorse, 4);
  assert.deepEqual(report.stress.oneChangedMonth.commonSurchargeLimit, { status: "already_behind", bps: null });
  assert.deepEqual(guard.stress.twoChangedMonths.commonSurchargeLimit, { status: "no_scenarios", bps: null });
  assert.deepEqual(guard.paired.oneChangedMonth, { pricedInBoth: 4, guardBetter: 4, guardWorse: 0, ties: 0 });
});
