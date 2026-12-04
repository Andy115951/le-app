const assert = require("node:assert/strict");
const test = require("node:test");
const { auditMonthlyLagRotation, auditProxyQueueHistory } = require("../lib/top-up-proxy-queue-history");

const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 4000, purchaseFeeBps: 0 };

test("rotate only the waits, preserving funding, weights and terminal mark", () => {
  const rows = Array.from({ length: 10 }, (_, index) => ({ index, nav: index === 1 ? 50 : 100, headroom: Infinity, minOrderCents: 100 }));
  const deposits = [rows[0], rows[4]];
  const args = { rows, deposits, lags: [1, 0], protocol };
  const comparison = auditMonthlyLagRotation(args);
  assert.equal(comparison.edgeVsEarliestPercent, 25);
  assert.deepEqual(comparison.rotations, { alternatives: 1, meanEdgePercent: 0, signalVsMeanPoints: 25, beaten: 1 });
  assert.equal(comparison.seasonalRotations, null);
  assert.equal(comparison.edgeWithoutBestWaitPercent, 0);
  assert.throws(() => auditMonthlyLagRotation({ ...args, rows: rows.map((row) => ({ ...row, headroom: 1 })) }), /matched/);
});

test("historical blocks share fund decision dates, use full months, and disjoint blocks include settlement", () => {
  const market = Array.from({ length: 1600 }, (_, i) => ({
    date: new Date(Date.UTC(2019, 11, i + 25)).toISOString().slice(0, 10), adjustedClose: 150 + Math.sin(i / 11)
  })).filter(({ date }) => ![6, 0].includes(new Date(date).getUTCDay()));
  const cathay = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const other = cathay.map(({ date, nav }) => ({ date, nav: nav * 2 }));
  const fit = { through: "2019-12-19", testFrom: "2020-01-01", matchedTrainingLots: 1000, decide: (_, { date }) =>
    date === "2020-01-01" || date === "2022-06-01" ? 1 : 0 };
  const result = auditProxyQueueHistory({ market, cathay, other, protocol, fit });
  assert.equal(result.full.months, 48);
  assert.equal(result.full.paydays[1].xndx.halfLotDealingDays, 2);
  assert.equal(result.full.paydays[1].xndx.cathay.rotations.alternatives, 47);
  assert.equal(result.full.paydays[1].xndx.cathay.seasonalRotations.alternatives, 3);
  assert.deepEqual(result.full.paydays[1].xndx.cathay, result.full.paydays[1].xndx.other);
  assert.ok(result.disjoint[0].mark < result.disjoint[1].from);
  assert.throws(() => auditProxyQueueHistory({ market, cathay, other: other.filter(({ date }) => date !== "2024-03-28"),
    protocol, fit }), /settlement endpoint/);
});
