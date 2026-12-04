const assert = require("node:assert/strict");
const test = require("node:test");
const { auditShallowOneHistory, describeWindow, overlapClusters } = require("../lib/top-up-shallow-one-history");
const protocol = require("../research-protocols/qdii-southern-shallow-one-shadow-v1.json");

test("historical gate diagnostics agree with the actual frozen scoring status", () => {
  const phase = { status: "mature", versusEarliestPercent: 0.6, versusBestFixedWaitPercent: 0.1,
    versusBestRotationPercent: 0.1, edgeWithoutBestWaitPercent: 0.1, earlyDelayedTriggerQuarters: 6 };
  const score = { months: 60, commonMark: "2035-02-01", review: "candidate_for_independent_review",
    paydays: { 1: { ...phase }, 14: { ...phase }, 28: { ...phase } } };
  assert.ok(Object.values(describeWindow(score, "2030-01-01", protocol).checks).every(Boolean));
  score.paydays[14].versusBestRotationPercent = null;
  assert.throws(() => describeWindow(score, "2030-01-01", protocol), /agree with the frozen scorer/);
  const low = describeWindow({ ...score, review: "no_adoption" }, "2030-01-01", protocol);
  assert.equal(low.checks.clearsHurdle, true);
  assert.equal(low.checks.beatsRotations, false);
});

test("overlap includes the settlement date and does not inflate the number of historic pass clusters", () => {
  const rows = [{ from: "2030-01-01", mark: "2035-02-01" },
    { from: "2035-02-01", mark: "2040-03-01" }, { from: "2040-04-01", mark: "2045-05-01" }];
  assert.deepEqual(overlapClusters(rows), [{ from: "2030-01-01", lastMark: "2040-03-01", windows: 2 },
    { from: "2040-04-01", lastMark: "2045-05-01", windows: 1 }]);
});

test("historical runner keeps nominal months paired and excludes incomplete end windows", () => {
  const market = Array.from({ length: 2600 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  const rows = market.filter(({ date }) => date >= "2031-01-01").map(({ date, adjustedClose }) => ({
    date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100
  }));
  const model = { budgetCents: 4000, reservePercent: 50, purchaseFeeBps: 0 };
  const replay = (data) => auditShallowOneHistory({ rows: data, market, model, protocol, from: "2031-01-01" }).horizons[0];
  const report = replay(rows);
  assert.ok(report.rolling.windows > report.january.windows);
  assert.ok(report.rolling.windows > report.disjoint.windows);
  assert.ok(report.windows.every((row) => Object.values(row.paydays).every(({ fundedMonths }) => fundedMonths === 60)));
  assert.equal(report.rolling.meetsFullGate, 0);
  const all = auditShallowOneHistory({ rows, market, model, protocol, from: "2031-01-01", horizons: protocol.horizons }).horizons;
  assert.deepEqual(all.map(({ months }) => months), [12, 36, 60, 120]);
  assert.deepEqual(all[2], report);
  assert.ok(all[0].rolling.windows > all[1].rolling.windows && all[1].rolling.windows > report.rolling.windows);
  assert.ok(all[1].windows.every((row) => Object.values(row.paydays).every(({ fundedMonths }) => fundedMonths === 36)));
  assert.equal(all[3].rolling.windows, 0);
  assert.equal(all[3].rolling.best, null);
  assert.equal(replay(rows.slice(0, 400)).rolling.windows, 0);
  assert.throws(() => replay(rows.filter(({ date }) => !date.startsWith("2031-10"))), /omits a complete month/);
});
