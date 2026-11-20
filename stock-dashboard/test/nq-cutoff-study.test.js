const test = require("node:test");
const assert = require("node:assert/strict");
const { buildNqCutoffStudy } = require("../lib/nq-cutoff-study");

function quote(observedAt, availableAt, price, contract = "NQZ25") {
  return { observedAt, availableAt, price, contract };
}

function session(date, previousDate, dst = false) {
  const closeTime = dst ? "T20:00:00Z" : "T21:00:00Z";
  const previousCloseAt = previousDate + closeTime;
  return {
    date,
    qqq: { previousCloseAt, openAt: date + (dst ? "T13:30:00Z" : "T14:30:00Z"), closeAt: date + closeTime, previousClose: 100, open: 103, close: 101 },
    nq: {
      reference: quote(previousCloseAt, previousDate + (dst ? "T20:01:00Z" : "T21:01:00Z"), 200),
      snapshot: quote(date + "T06:50:00Z", date + "T06:54:59Z", 204)
    }
  };
}

function study(rows, overrides = {}) {
  return buildNqCutoffStudy({ rows, evaluationStart: "2025-01-01", evaluationEnd: "2025-12-31", ...overrides });
}

test("distinguishes opening gap, closing direction, and movement after the open", function () {
  const a = session("2025-11-10", "2025-11-07");
  const b = session("2025-11-11", "2025-11-10");
  Object.assign(b.qqq, { open: 99, close: 102 });
  b.nq.snapshot.price = 199;
  const report = study([a, b]);
  assert.equal(report.pairedSessions, 2);
  assert.deepEqual(Object.values(report.results).map((stat) => stat.directionAccuracyPercent), [100, 50, 0]);
  assert.deepEqual(Object.values(report.results).map((stat) => stat.alwaysUpAccuracyPercent), [50, 100, 50]);
});

test("omits late, stale, switched-contract and missing quotes without using market outcomes", function () {
  const a = session("2025-11-10", "2025-11-07");
  const b = session("2025-11-11", "2025-11-10");
  const c = session("2025-11-12", "2025-11-11");
  const d = session("2025-11-13", "2025-11-12");
  a.nq.snapshot.availableAt = "2025-11-10T06:55:01Z";
  b.nq.snapshot.contract = "NQH26";
  c.nq.snapshot.observedAt = "2025-11-12T06:39:59Z";
  delete d.nq.snapshot;
  const report = study([a, b, c, d]);
  assert.deepEqual(report.exclusions, { availableAfterCutoff: 1, differentContract: 1, staleSnapshot: 1, missingQuote: 1 });
  assert.equal(report.results.openGapPercent.directionAccuracyPercent, null);
});

test("keeps Beijing cutoff constant through US daylight time and excludes flat targets from both scores", function () {
  const a = session("2025-07-07", "2025-07-03", true);
  a.qqq.close = a.qqq.previousClose;
  a.nq.snapshot.availableAt = "2025-07-07T06:55:00Z";
  const report = study([a]);
  assert.equal(report.pairedSessions, 1);
  assert.equal(report.results.closeVsPreviousPercent.scored, 0);
  assert.equal(report.results.closeVsPreviousPercent.flatNqOrTarget, 1);
  assert.throws(() => study([a], { cutoffBeijing: "22:00" }), /Invalid QQQ session or cutoff/);
});
