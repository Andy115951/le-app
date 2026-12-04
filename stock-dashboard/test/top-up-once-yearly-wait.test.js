const test = require("node:test");
const assert = require("node:assert/strict");
const { pickFirstVisit, sameVisitBudget, startAnnualVisitAudit } = require("../lib/top-up-once-yearly-wait");

test("An annual policy chooses the first eligible month without consulting a later signal", () => {
  const offers = [false, true, true, true].map((eligible, row) => ({ eligible, row }));
  const observed = [];
  assert.equal(pickFirstVisit(offers, (i) => {
    observed.push(i);
    return i >= 2;
  }), 2);
  assert.deepEqual(observed, [1, 2]);
  assert.equal(pickFirstVisit(offers, () => false), -1);
});

test("Split ceilings distinguish amount changes, additional visits and unacceptable delayed or removed fills", () => {
  const base = [4000, 0, 4000, 0, 0, 0, 0, 0, 0];
  assert.equal(sameVisitBudget(base, [3000, 1000, 4000, 0, 0, 0, 0, 0, 0]).compatible, true);
  assert.equal(sameVisitBudget(base, [3000, 500, 4000, 500, 0, 0, 0, 0, 0]).additions, 2);
  assert.equal(sameVisitBudget(base, [0, 4000, 4000, 0, 0, 0, 0, 0, 0]).removals, 1);
  assert.equal(sameVisitBudget(base, [3000, 0, 4000, 0, 0, 0, 0, 0, 1000]).withinDelay, false);
});

test("The budget is spent on at most one month, after today's capacity and minimum checks", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    i, date: `2026-01-${String(i + 1).padStart(2, "0")}`, headroom: i === 0 ? 5000 : 10000,
    grossCents: i === 0 ? 5000 : 10000, nav: 140 - i * 3, deposit: [0, 7, 14].includes(i)
  }));
  const signals = { pick: () => ({ blind: true, fittedPrice: true, nearHigh: false, drop2: false }) };
  const audit = startAnnualVisitAudit(["2026-01", "2026-02", "2026-03"], 10000,
    { reservePercent: 50, purchaseFeeBps: 0 }, signals);
  for (let mask = 0; mask < 8; mask++) audit.add(mask, rows);
  const result = audit.report().rules;
  assert.deepEqual(result.fittedPrice.selectedReceiptMonths, { "2026-02": 8 });
  assert.equal(result.fittedPrice.sameVisitBudgetPaths, 8);
  assert.ok(result.fittedPrice.weightedWithinBudgetPercent > 0);
  assert.equal(result.drop2.pathsChoosingWait, 0);
  assert.equal(result.drop2.weightedWithinBudgetPercent, 0);
});

test("Reservation rules use the nominal funding month even when access shifts into another month", () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    i, date: `2026-02-0${i + 1}`, nav: 100, deposit: i === 0, headroom: 10000, grossCents: 10000
  }));
  const audit = startAnnualVisitAudit(["2026-01"], 10000, { reservePercent: 50, purchaseFeeBps: 0 },
    { includeAnnualReservation: true, pick: (row, month) => {
      assert.equal(row.date, "2026-02-01");
      return { optionValue: month === "2026-01", flatOptionValue: false };
    } });
  for (let mask = 0; mask < 2; mask++) audit.add(mask, rows);
  assert.deepEqual(audit.report().rules.optionValue.selectedReceiptMonths, { "2026-01": 2 });
});
