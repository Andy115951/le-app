const assert = require("node:assert/strict");
const test = require("node:test");
const { buildShortWaitStudy, attachShortWaitSignals } = require("../lib/top-up-short-wait");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

test("a move is observable only after that Nasdaq date and the 2 percent boundary is inclusive", () => {
  const market = [
    { date: "2031-01-01", adjustedClose: 100 },
    { date: "2031-01-02", adjustedClose: 98 },
    { date: "2031-01-03", adjustedClose: 99.96 },
    { date: "2031-01-06", adjustedClose: 50 }
  ];
  const days = [{ date: "2031-01-03", nav: 999 }, { date: "2031-01-06", nav: 1 }];
  const signs = attachShortWaitSignals(days, market);
  assert.deepEqual(signs.map(({ bucket, priorCloseDate }) => [bucket, priorCloseDate]),
    [["drop", "2031-01-02"], ["rise", "2031-01-03"]]);
  assert.deepEqual(attachShortWaitSignals(days, market.slice(0, -1)), signs);
  assert.throws(() => attachShortWaitSignals([{ date: "2031-01-02" }], market), /two earlier Nasdaq closes/);
});

function marketHistory(change) {
  return Array.from({ length: 365 * 7 }, (_, i) => ({
    date: new Date(Date.UTC(2029, 11, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 * change ** i
  })).filter((row) => ![0, 6].includes(new Date(row.date).getUTCDay()));
}

test("prices identical funded lots at day 22 and reschedules closed paydays across calendar months", () => {
  const market = marketHistory(1.001);
  const result = buildShortWaitStudy({ market, from: "2030-01-01", through: "2035-06-01", protocol });
  const first = result.paydays[1];
  const late = result.paydays[28];
  const january = first.lots[0];
  const slipped = late.lots.find((row) => row.scheduledDate.slice(0, 7) !== row.from.slice(0, 7));
  assert.ok(slipped);
  assert.ok(slipped.from > slipped.scheduledDate);
  assert.equal(january.end - january.index, 22);
  assert.ok(january.differences.fixed1 < 0);
  const open = market.findIndex(({ date }) => date === january.from);
  const expectedFixed1 = ((1 + market[open].adjustedClose / market[open + 1].adjustedClose) / 2 - 1) * 100;
  assert.ok(Math.abs(january.differences.fixed1 - expectedFixed1) < 1e-8);
  assert.ok(january.differences.fixed2 < january.differences.fixed1);
  assert.equal(january.differences.afterDrop, 0);
  assert.equal(first.all.groups.drop.meanOneDayEdgePercent, null);
  assert.equal(first.all.lots, first.all.comparableLots);
  assert.equal(first.cumulative.scoredBlocks, 1);
  assert.ok(first.cumulative.meanRelativeValuePercent.fixed1 < 0);
});

test("a large previous drop affects only its conditional arm, and NAV cannot affect the signal", () => {
  const market = marketHistory(0.97);
  const input = { market, from: "2030-01-01", through: "2033-06-01", protocol };
  const study = buildShortWaitStudy(input);
  const flat = buildShortWaitStudy({ ...input, nav: market.map(({ date }) => ({ date, nav: 10 })) });
  const base = study.paydays[14].lots[0], other = flat.paydays[14].lots[0];
  assert.equal(base.bucket, "drop");
  assert.equal(other.bucket, base.bucket);
  assert.equal(other.priorCloseDate, base.priorCloseDate);
  assert.ok(base.differences.afterDrop > 0);
  assert.equal(base.differences.afterDrop, base.differences.fixed1);
  assert.equal(base.differences.afterRise, 0);
  assert.equal(other.differences.afterDrop, 0);
  assert.equal(study.paydays[14].cumulative.meanRelativeValuePercent.afterDrop,
    study.paydays[14].cumulative.meanRelativeValuePercent.fixed1);
});
