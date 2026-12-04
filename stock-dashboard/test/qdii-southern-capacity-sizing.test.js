const test = require("node:test");
const assert = require("node:assert/strict");
const { capacityHold, replaySizing, buildCapacitySizingStudy } = require("../lib/qdii-southern-capacity-sizing");

test("Sizing clears the existing blocked fraction, leaves a viable first order, and protects earlier cash", () => {
  const row = { headroom: 20000, minOrderCents: 100 };
  assert.equal(capacityHold(0, 80000, row, 50), 70000);
  assert.equal(capacityHold(19000, 80000, row, 50), 79999);
  assert.equal(capacityHold(20000, 80000, row, 50), 0);
  assert.equal(capacityHold(0, 40, row, 50), 0);
  assert.equal(capacityHold(0, 110, row, 75), 10);
});

test("A missed first cutoff does not stack with another delay, and different actions share the same quota", () => {
  const plan = [200, 200, 800, 800, 800].map((headroom, i) => ({
    headroom, minOrderCents: 10, deposit: i === 0 || i === 1, nav: 3 - i / 2, bucket: "drop"
  }));
  const protocol = { purchaseFeeBps: 0 }, rule = { percent: 50, gated: true };
  assert.deepEqual(replaySizing(plan, 800, protocol, rule, 0).fills, [0, 200, 800, 600, 0]);
  const timely = replaySizing(plan, 800, protocol, rule, -1);
  assert.deepEqual(timely.fills, [100, 200, 800, 500, 0]);
  assert.equal(timely.effective, 1);
  assert.equal(timely.deployed, 1600);
});

test("Later price changes cannot influence the lock selected using only the settled earlier cohort", () => {
  const start = Date.parse("2024-07-01"), day = 86400000;
  const rows = Array.from({ length: 365 }, (_, i) => {
    const date = new Date(start + i * day).toISOString().slice(0, 10);
    return { date, deposit: date.endsWith("-01"), nav: i % 7 === 0 ? 2 : 1,
      bucket: i % 3 === 0 ? "drop" : "other", headroom: 500, minOrderCents: 15 };
  });
  const options = { rows, lots: [100, 800], protocol: { purchaseFeeBps: 0, reservePercent: 50 }, minimumTrailingSessions: 4 };
  const original = buildCapacitySizingStudy(options);
  const changed = buildCapacitySizingStudy({ ...options, rows: rows.map((row, i) =>
    row.date < original.split ? row : { ...row, nav: 1 + i % 5 }) });
  for (const mode of ["onTime", "atMostOneMiss"]) for (const key of ["lockedGated", "lockedBlind"]) {
    assert.deepEqual(original.modes[mode][key].trained, changed.modes[mode][key].trained);
  }
  assert.deepEqual(original.modes.atMostOneMiss.fixedCandidatesInLater.earliest.worst.edge, 0);
  assert.notDeepEqual(original.modes.onTime.fixedCandidatesInLater.always50, changed.modes.onTime.fixedCandidatesInLater.always50);
});
