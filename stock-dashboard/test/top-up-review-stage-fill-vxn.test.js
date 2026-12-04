const test = require("node:test");
const assert = require("node:assert/strict");
const { withVxnRanks, auditFillVxn, VXN_MENU } = require("../lib/top-up-review-stage-fill-vxn");
const { simulateFillSignal } = require("../lib/top-up-review-stage-fill-signal");

const gate = "all:rise1:50:strict:high";

test("VXN ranking uses only earlier sessions under both publication proxies", () => {
  const market = [];
  const day = 86400000;
  for (let t = Date.parse("2001-12-01"); t <= Date.parse("2005-03-31"); t += day) {
    const date = new Date(t);
    if (date.getUTCDay() % 6) market.push({ date: date.toISOString().slice(0, 10) });
  }
  const row = { date: "2005-02-02", priorCloseDate: "2005-02-01" };
  const observations = market.map(({ date }) => ({ date, value: date === row.priorCloseDate ? 30 : 15 }));
  const [value] = withVxnRanks([row], market, observations);
  assert.deepEqual(value.vxnRanks, { 0: 100, 1: 0 });
  const changed = observations.map((v) => v.date >= row.date ? { ...v, value: 90 } : v);
  assert.deepEqual(withVxnRanks([row], market, changed), [value]);
});

test("high VXN is inclusive at p90 and cannot permit a split without matching capacity", () => {
  const policy = VXN_MENU.find(({ id }) => id === `${gate}:1`);
  const rows = [{ date: "2005-02-01", priorCloseDate: "2005-01-31", previousReturnPercent: 2,
    headroom: 5, minOrderCents: 1, nav: 10, nextCapacityFloor: { room: 4, minOrderCents: 1 },
    vxnRanks: { 1: 90 } }, { date: "2005-02-02", nav: 9, headroom: 5, minOrderCents: 1 }];
  const replay = () => simulateFillSignal(rows, [4, 0], new Set([0]), policy, 10);
  assert.deepEqual(replay().amounts, [2, 2]);
  rows[0].nextCapacityFloor.room = 1;
  assert.deepEqual(replay().amounts, [4, 0]);
  rows[0].vxnRanks[1] = null;
  assert.equal(replay().missingVxnDays, 1);
});

test("pair both release proxies and compare within each cutoff path", () => {
  const sample = (missing) => ({
    fillSignalPaths: [0, 1].map((i) => Object.fromEntries(VXN_MENU.map(({ id, vxnGate }) => [id, {
      edgePercent: id === "all:rise1:50:strict" ? [4, 0][i] : id.startsWith(gate) ? [3, 1][i] : 0,
      overdueDays: 0, unsettledCents: 0, carriedDays: 0, afterReceiptDays: 0, missingVxnDays: vxnGate && missing ? 1 : 0
    }])))
  });
  const study = auditFillVxn([sample(true), sample(false)], {}).earlier;
  assert.equal(study.matchedRounds, 1);
  assert.equal(study.excludedCoverage, 1);
  assert.equal(study.gates[gate].byLag[1].score.weakestPercent, 1);
  assert.equal(study.gates[gate].byLag[1].weakestPairedVsUngated.meanPercent, -1);
});
