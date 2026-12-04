const test = require("node:test");
const assert = require("node:assert/strict");
const { studyFundedDepthShort, aggregate, worstSingleMiss } = require("../lib/qdii-funded-depth-short");

const time = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);

function run({ prior = 84, onOpen = 86, headroom = () => 4000 } = {}) {
  const market = [{ date: "2029-12-26", adjustedClose: 100 }, { date: "2029-12-28", adjustedClose: 85 },
    { date: "2029-12-31", adjustedClose: prior }, ...Array.from({ length: 45 }, (_, i) =>
      ({ date: time(i), adjustedClose: i ? 87 : onOpen }))];
  const rows = market.slice(3).map(({ date }, i) => ({ date, nav: i ? 1 : 2, headroom: headroom(i), minOrderCents: 100 }));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  return studyFundedDepthShort({ market, rows, protocol, size: 4000 }).schedules[0];
}

test("Use pre-opening depth; if a missed start loses that depth, shift both arms and fall back to earliest", () => {
  const [e] = run().events;
  assert.equal(e.firstOpening, time(0));
  assert.equal(e.lateUsesEarliest, true);
  assert.ok(Math.abs(e.onTime[1] - (0.5 * (2 / 1.001 - 1) * 100)) < 1e-8);
  assert.equal(e.late[1], 0);
  assert.equal(e.worstReceipt[1], 0);
  assert.equal(run({ prior: 80 }).existingDeepLots, 0);
});

test("All six execution arms share a denominator even if only late access cannot fully deploy", () => {
  const report = run({ headroom: (i) => i === 0 ? 2000 : i === 5 ? 2000 : 0 });
  assert.equal(report.existingDeepLots, 1);
  assert.equal(report.excludedUnmatched, 1);
  assert.equal(report.full.paths[1].onTime.meanByRoundPercent, null);
});

test("The largest drawdown round does not dominate a round-weighted payoff", () => {
  const lots = [{ episode: "2030-01-01", onTime: { 1: 4 } }, { episode: "2030-01-01", onTime: { 1: 4 } },
    { episode: "2031-01-01", onTime: { 1: -3 } }];
  const x = aggregate(lots, 1, "onTime");
  assert.equal(x.meanByLotPercent, 5 / 3);
  assert.equal(x.meanByRoundPercent, 0.5);
  assert.equal(x.withoutLargestRoundPercent, -3);
  assert.equal(x.worstOmitOneRoundPercent, -3);
});

test("A single missed cutoff changes one lot, not every receipt in its round", () => {
  const lots = [{ episode: "2030-01-01", onTime: { 1: 4 }, late: { 1: 0 } },
    { episode: "2030-01-01", onTime: { 1: 4 }, late: { 1: 0 } },
    { episode: "2031-01-01", onTime: { 1: 4 }, late: { 1: 3 } }];
  assert.equal(worstSingleMiss(lots, 1, 4), 3);
  assert.equal(worstSingleMiss([], 1, null), null);
});
