const test = require("node:test");
const assert = require("node:assert/strict");
const { auditClosingRise } = require("../lib/top-up-closing-rise-audit");

function sample() {
  const receipts = [0, 3, 6].map((index, i) => ({ index, nominal: `2024-0${i + 1}-01` }));
  const rows = [[80, "rise"], [99.85, "rise"], [105, "neither"]].flatMap(([laterNav, bucket], i) =>
    [100, laterNav, 100].map((nav, j) => ({
      date: `2024-0${i + 1}-0${j + 1}`, nav, bucket: j === 0 ? bucket : "neither", headroom: 4000, minOrderCents: 100
    })));
  return { rows, receipts };
}

test("exact mixed cutoff stress can miss the winner while retaining the cost-sensitive wait", () => {
  const r = auditClosingRise(sample());
  assert.deepEqual(r.triggers.map(({ month }) => month), ["2024-01", "2024-02"]);
  assert.ok(r.allTimelyAt10BpsPercent > 0);
  assert.equal(r.mixed[10].allSchedules.edgePercent, 0);
  assert.equal(r.mixed[10].allowOneSkip.edgePercent, 0);
  assert.ok(r.mixed[25].allSchedules.edgePercent < 0);
  assert.deepEqual(r.mixed[25].atMostOneMiss.missed, ["2024-01"]);
  assert.ok(r.mixed[25].atMostOneMiss.edgePercent < 0);
  assert.ok(r.mixed[25].allSchedules.missed.includes("2024-01"));
  assert.ok(!r.mixed[25].allSchedules.missed.includes("2024-02"));
});

test("blind waits count unique equal-amount assignments and compare against the same principal", () => {
  const r = auditClosingRise(sample());
  assert.equal(r.blindWaits.exactYearAndAmount.assignments, "3");
  assert.equal(r.blindWaits.exactYearAndAmount.tiedOrBetter, 1);
  assert.ok(r.blindWaits.exactYearAndAmount.signalVsMeanPoints > 0);
  assert.equal(r.blindWaits.exactYearAndAmount.signalPercent, r.allTimelyAt10BpsPercent);
});

test("an unsettled control before another receipt is rejected, not used as an edge", () => {
  const { rows, receipts } = sample();
  rows[2].headroom = rows[1].headroom = 0;
  assert.throws(() => auditClosingRise({ rows, receipts }), /overlaps the next receipt/);
});

test("recheck follows the next accessible signal and charges its discretionary wait only", () => {
  const { rows, receipts } = sample();
  rows[1].bucket = "rise";
  const { execution } = auditClosingRise({ rows, receipts, includeAccessAudit: true });
  assert.deepEqual(execution.refreshedTriggerMonths, ["2024-01"]);
  assert.deepEqual([execution.accessOnly.lateBetter, execution.accessOnly.lateWorse], [2, 1]);
  assert.ok(execution.accessOnly.allMissedVsAllTimelyEarliestPercent > 0);
  const { singleMiss } = execution.accessOnly;
  assert.deepEqual(singleMiss.worst.missed, ["2024-03"]);
  assert.deepEqual(singleMiss.best.missed, ["2024-01"]);
  assert.ok(singleMiss.worst.edgePercent < 0);
  assert.ok(singleMiss.best.edgePercent > 0);
  const at10 = execution.refresh[10];
  assert.ok(at10.allMissedVsSameCutoffEarliestPercent < 0);
  assert.ok(at10.allMissedVsAllTimelyEarliestPercent > 0);
  assert.ok(at10.mixed.edgePercent < 0);
  assert.ok(at10.allowOneSkip.edgePercent <= at10.mixed.edgePercent);
  assert.ok(execution.refresh[25].mixed.edgePercent < at10.mixed.edgePercent);
});

test("block and episode deletion omit matching principal from both arms", () => {
  const { rows, receipts } = sample();
  const months = ["1989-01", "1990-02", "1990-03"];
  const episodeByClose = new Map();
  for (const [i, month] of months.entries()) {
    receipts[i].nominal = month + "-01";
    for (let j = 0; j < 3; j++) {
      const row = rows[3 * i + j];
      row.date = month + "-0" + (j + 2);
      row.priorCloseDate = month + "-0" + (j + 1);
      episodeByClose.set(row.priorCloseDate, i === 0 ? "synthetic-drawdown" : null);
    }
  }
  const { stability } = auditClosingRise({ rows, receipts, episodeByClose });
  assert.deepEqual(stability.calendarBlocks.map(({ id }) => id), ["1987-1989", "1990-1992"]);
  assert.equal(stability.knownEpisodeMonths, 1);
  assert.equal(stability.full.months, 3);
  const block = stability.calendarBlocks[0];
  assert.deepEqual(stability.drawdownEpisodes[0].without, block.without);
  assert.equal(block.only.waits + block.without.waits, stability.full.waits);
  assert.ok(block.without.allTimelyPercent < stability.full.allTimelyPercent);
  rows[0].priorCloseDate = rows[0].date;
  assert.throws(() => auditClosingRise({ rows, receipts, episodeByClose }), /strictly prior market state/);
});
