const assert = require("node:assert/strict");
const test = require("node:test");
const { replaySouthernHeadroomImpact } = require("../lib/qdii-southern-headroom-impact");
const { replaySingleCutoff } = require("../lib/qdii-southern-single-cutoff");

function fixture() {
  const rows = [600, 1000, 1000].map((headroom, index) => ({
    index, date: `2030-01-0${index + 2}`, headroom, minOrderCents: 100, nav: index === 0 ? 10 : 20
  }));
  return { rows, deposits: [{ date: rows[0].date, index: 0, bucket: "drop" }], budgetCents: 1000,
    protocol: { purchaseFeeBps: 0, reservePercent: 50 } };
}

test("the extra-only capacity contrast preserves principal and prices the surcharge on the overflow only", () => {
  const report = replaySouthernHeadroomImpact(fixture());
  const { datedEarliest, nextDealingDay, postDropWaitOne, additional200 } = report.arms;
  assert.equal(report.principalCents, 1000);
  assert.equal(datedEarliest.valueCents, 1600);
  assert.equal(datedEarliest.cashWeightedDealingDays, 0.4);
  assert.equal(nextDealingDay.cashWeightedDealingDays, 1);
  assert.equal(nextDealingDay.valueCents, 1000);
  assert.equal(postDropWaitOne.valueCents, 1500);
  assert.equal(additional200.valueCents, 2000);
  assert.equal(additional200.cashDaysSavedVsDatedEarliest, 0.4);
  assert.equal(additional200.aboveDatedCapacityMarkedCents, 800);
  assert.deepEqual(additional200.overflowSurcharge, { status: "estimated", breakEvenBps: 10000 });
  assert.equal(additional200.valueCents - 800 + 800 / (1 + 10000 / 10000), datedEarliest.valueCents);
});

test("additional execution capacity can hurt on falling prices and has no positive surcharge budget", () => {
  const input = fixture();
  input.rows[0].nav = 25;
  const { arms } = replaySouthernHeadroomImpact(input);
  assert.ok(arms.additional200.edgeVsDatedEarliestPercent < 0);
  assert.ok(arms.additional200.cashDaysSavedVsDatedEarliest > 0);
  assert.deepEqual(arms.additional200.overflowSurcharge, { status: "no_positive_edge", breakEvenBps: null });
});

test("the no-cap case does not receive a value edge if the dated queue would leave unmatched cash", () => {
  const input = fixture();
  input.rows[1].headroom = 0;
  input.rows[2].headroom = 0;
  const { arms } = replaySouthernHeadroomImpact(input);
  assert.equal(arms.datedEarliest.unspentCents, 400);
  assert.equal(arms.extraOnlyUncapped.unspentCents, 0);
  assert.equal(arms.extraOnlyUncapped.edgeVsDatedEarliestPercent, null);
  assert.equal(arms.extraOnlyUncapped.cashDaysSavedVsDatedEarliest, null);
});

test("one missed cutoff moves more principal than a half wait on the same originally funded day", () => {
  const result = replaySingleCutoff(fixture());
  const { date, priorDrop, halfWait, missedCutoff } = result.replays[0];
  assert.equal(date, "2030-01-02");
  assert.equal(priorDrop, true);
  assert.deepEqual(result.counts, { bothChange: 1, missedCutoffOnly: 0, neitherChanges: 0 });
  assert.equal(halfWait.firstFillReducedCents, 100);
  assert.equal(halfWait.shiftedPrincipalCents, 100);
  assert.equal(halfWait.addedCashDaysPerLot, 0.1);
  assert.equal(halfWait.edgeVsEarliestPercent, -6.25);
  assert.equal(missedCutoff.firstFillReducedCents, 600);
  assert.equal(missedCutoff.shiftedPrincipalCents, 600);
  assert.equal(missedCutoff.addedCashDaysPerLot, 0.6);
  assert.equal(missedCutoff.edgeVsEarliestPercent, -37.5);
});

test("existing capacity or carried cash can make a half wait inert without making a cutoff miss inert", () => {
  const config = fixture();
  config.rows[0].headroom = 500;
  const first = replaySingleCutoff(config);
  assert.deepEqual(first.counts, { bothChange: 0, missedCutoffOnly: 1, neitherChanges: 0 });
  assert.equal(first.replays[0].halfWait.edgeVsEarliestPercent, 0);
  assert.equal(first.replays[0].missedCutoff.firstFillReducedCents, 500);
  config.rows[0].headroom = 0;
  const closed = replaySingleCutoff(config);
  assert.deepEqual(closed.counts, { bothChange: 0, missedCutoffOnly: 0, neitherChanges: 1 });
  config.deposits.push({ date: config.rows[1].date, index: 1 });
  const carried = replaySingleCutoff(config);
  assert.equal(carried.replays[1].missedCutoff.firstFillReducedCents, 0);
  assert.equal(carried.replays[1].missedCutoff.changedFillDays, 0);
});

test("an unfilled alternative cannot claim a terminal edge and all named lots must have a retry opening", () => {
  const config = fixture();
  config.rows[0].headroom = 1000;
  config.rows[1].headroom = 400;
  config.rows[2].headroom = 0;
  const replays = replaySingleCutoff(config).replays;
  assert.equal(replays[0].halfWait.matched, false);
  assert.equal(replays[0].missedCutoff.edgeVsEarliestPercent, null);
  assert.equal(replays[0].missedCutoff.shiftedPrincipalCents, null);
  config.deposits.push({ date: config.rows[2].date, index: 2 });
  assert.throws(() => replaySingleCutoff(config), /settled/);
});

test("a larger hold can change a capped half-lot path without canceling the first buy", () => {
  const config = fixture();
  config.rows[0].headroom = 500;
  config.rows[0].nav = 30;
  const [result] = replaySingleCutoff({ ...config, holdEnvelope: true }).replays;
  assert.equal(result.halfWait.changedFillDays, 0);
  assert.equal(result.holdEnvelope.changed.smallestHeldCents, 501);
  assert.equal(result.holdEnvelope.trueSplit.smallestHeldCents, 501);
  assert.equal(result.holdEnvelope.trueSplit.best.heldCents, 900);
  assert.equal(result.holdEnvelope.settled.best.heldCents, 901);
  assert(result.holdEnvelope.settled.best.edgePercent > result.holdEnvelope.trueSplit.best.edgePercent);
  config.rows[0].minOrderCents = 500;
  const [allOrNothing] = replaySingleCutoff({ ...config, holdEnvelope: true }).replays;
  assert.equal(allOrNothing.holdEnvelope.trueSplit.amounts, 0);
  assert.equal(allOrNothing.holdEnvelope.changed.smallestHeldCents, 501);
});

test("exact affine hold partitions match a brute-force cent scan with carried cash and changing minimums", () => {
  let seed = 29;
  const draw = (count) => { seed = (48271 * seed) % 2147483647; return seed % count; };
  for (let k = 0; k < 35; k++) {
    const rows = Array.from({ length: 7 }, (_, index) => ({
      index, date: "2032-03-0" + (index + 1), nav: 1 + draw(10),
      headroom: index === 6 ? 100 : draw(18), minOrderCents: index === 6 ? 1 : 1 + draw(6)
    }));
    const budgetCents = 12, anchors = [0, 2, 4], funding = anchors.map((i) => rows[i]);
    const simulate = (anchor, held) => {
      let wallet = 0, units = 0;
      const fills = rows.map((r, i) => {
        if (anchors.includes(i)) wallet += budgetCents;
        if (i === anchor) wallet -= held;
        if (i === anchor + 1) wallet += held;
        let fill = Math.min(wallet, r.headroom);
        if (fill < r.minOrderCents) fill = 0;
        wallet -= fill;
        units += fill / r.nav;
        return fill;
      });
      assert.equal(wallet, 0);
      return { fills, units };
    };
    const base = simulate(-2, 0);
    const result = replaySingleCutoff({ rows, deposits: funding, budgetCents,
      protocol: { purchaseFeeBps: 0, reservePercent: 50 }, holdEnvelope: true });
    for (const [i, { holdEnvelope: report }] of result.replays.entries()) {
      const a = anchors[i], all = Array.from({ length: budgetCents + 1 }, (_, held) => {
        const { fills, units } = simulate(a, held);
        const moved = fills.reduce((total, fill, j) => total + Math.max(0, fill - base.fills[j]) / rows[j].nav, 0);
        return { held, first: fills[a], edge: 100 * (units - base.units - moved * 10 / 10010) / base.units };
      });
      const changed = all.filter((r) => r.first < base.fills[a]);
      for (const [key, expected] of [["settled", all], ["changed", changed],
        ["trueSplit", changed.filter((r) => r.first > 0 && r.held > 0 && r.held < budgetCents)]]) {
        assert.equal(report[key].amounts, expected.length);
        assert.equal(report[key].smallestHeldCents, expected[0]?.held ?? null);
        if (expected.length) {
          assert(Math.abs(report[key].best.edgePercent - Math.max(...expected.map((r) => r.edge))) < 1e-8);
          assert(Math.abs(report[key].worst.edgePercent - Math.min(...expected.map((r) => r.edge))) < 1e-8);
        }
      }
    }
  }
});
