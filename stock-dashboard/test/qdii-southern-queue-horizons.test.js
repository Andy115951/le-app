const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSouthernQueueHorizons } = require("../lib/qdii-southern-queue-horizons");

test("use complete funding months and one settlement mark, even when the last lot rolls forward", () => {
  const rows = Array.from({ length: 157 }, (_, index) => ({
    date: new Date(Date.UTC(2030, 3, index + 2)).toISOString().slice(0, 10),
    index, headroom: 10000, minOrderCents: 100, nav: 1 + index / 1000
  }));
  const refs = new Map(rows.map((row) => [row.date, row]));
  const schedules = [1, 28].map((payday) => ({
    payday, deposits: ["04", "05", "06", "07", "08"].map((month) => {
      const scheduled = "2030-" + month + "-" + String(payday).padStart(2, "0");
      const day = scheduled === "2030-04-01" ? "2030-04-02" :
        scheduled === "2030-06-28" ? "2030-07-02" : scheduled;
      return { ...refs.get(day), scheduled };
    })
  }));
  const [result] = buildSouthernQueueHorizons({ rows, schedules, from: "2030-04-02", budgetCents: 2000,
    protocol: { waitSessions: 1, reservePercent: 50, purchaseFeeBps: 0 }, policies: ["earliest", "fixed1"],
    settlementSessions: 3, months: [2] });
  assert.equal(result.rolling.matched, 3);
  assert.equal(result.windows[0].start, "2030-05-01");
  assert.equal(result.windows[0].mark, "2030-07-05");
  assert.equal(result.windows[0].paydays[28].lastFunding, "2030-07-02");
  assert.equal(result.windows[0].paydays[1].lastFunding, "2030-06-01");
  assert.deepEqual(result.disjoint.starts, ["2030-05-01"]);
  assert.ok(result.rolling.paydays[28].fixed1.meanEdgePercent < 0);

  const gaps = [{ ...schedules[0], deposits: schedules[0].deposits.filter(({ scheduled }) => !scheduled.startsWith("2030-06")) }, schedules[1]];
  const [missing] = buildSouthernQueueHorizons({ rows, schedules: gaps, from: "2030-04-02", budgetCents: 2000,
    protocol: { waitSessions: 1, reservePercent: 50, purchaseFeeBps: 0 }, policies: ["earliest"],
    settlementSessions: 3, months: [2] });
  assert.deepEqual(missing.windows.map(({ start }) => start), ["2030-07-01"]);
});
