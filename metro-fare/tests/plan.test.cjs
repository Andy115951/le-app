const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { runInNewContext } = require("node:vm");

const source = ["calendar.js", "fare.js", "plan.js"]
  .map((file) => readFileSync(join(__dirname, "..", file), "utf8"))
  .join("\n");
const { dayNumber, monthlySchedule, compareFares, planCommute, scanRide, useActivePass } = runInNewContext(
  source + "\n({ dayNumber, monthlySchedule, compareFares, planCommute, scanRide, useActivePass });",
);

function monthlySpend(plan, month) {
  return plan.steps.filter((step) => step.month === month).reduce((sum, step) => sum + step.amount, 0);
}

test("matches the public 46-trip and 30-trip fare comparisons", () => {
  const longCommute = compareFares(900, 46);
  assert.equal(longCommute.best.total, 21900);
  assert.equal(longCommute.best.passes[0].rides, 45);
  assert.equal(longCommute.best.extraRides, 1);
  assert.equal(longCommute.scan.total, 38160);

  const shortCommute = compareFares(600, 30);
  assert.equal(shortCommute.best.type, "scan");
  assert.equal(shortCommute.scan.total, 17100);
  assert.equal(shortCommute.scan.fullPriceRides, 15);
  assert.equal(shortCommute.scan.discountedRides, 15);
});

test("monthly planning keeps a tied December pass that saves January fares", () => {
  const trips = [];
  for (const [month, first, last] of [[0, "2026-12-18", "2026-12-31"], [1, "2027-01-04", "2027-01-08"]]) {
    for (const { day, defaultRides } of monthlySchedule[month].days) {
      if (!defaultRides || day < dayNumber(first) || day > dayNumber(last)) continue;
      trips.push({ day, month, fare: 900 }, { day, month, fare: 1100 });
    }
  }

  const plan = planCommute(trips, { objective: "monthly" });
  assert.equal(monthlySpend(plan, 0), 19000);
  assert.equal(monthlySpend(plan, 1), 0);
  assert.equal(plan.steps[0].action, 0);
  assert.equal(plan.steps.filter(({ month, action }) => month === 1 && action === useActivePass).length, 10);
});

test("monthly planning prioritizes December even when annual planning can spend less overall", () => {
  const firstDay = dayNumber("2026-12-31");
  const trips = Array.from({ length: 36 }, (_, index) => ({
    day: firstDay + Math.floor(index / 2), month: index < 2 ? 0 : 1, fare: 600,
  }));
  const monthly = planCommute(trips, { objective: "monthly" });
  const annual = planCommute(trips, { objective: "annual" });
  assert.equal(monthlySpend(monthly, 0), 1200);
  assert.equal(monthlySpend(monthly, 1), 19000);
  assert.equal(annual.total, 19600);
});

test("a trip reaching ¥90 is full price and the next calendar month resets the discount", () => {
  const day = dayNumber("2026-12-31");
  const trips = [
    { day, month: 0, fare: 600 }, { day, month: 0, fare: 800 }, { day: day + 1, month: 1, fare: 800 },
  ];
  const plan = planCommute(trips, { alreadyPaid: 8400 });
  assert.deepEqual(Array.from(plan.steps, (step) => step.amount), [600, 720, 800]);
});

test("carried rides can be used on the expiry date but not the next day", () => {
  const day = dayNumber("2026-12-31");
  const trips = [{ day, month: 0, fare: 600 }, { day: day + 1, month: 1, fare: 600 }];
  const plan = planCommute(trips, { previousPass: { remaining: 2, expires: day }, objective: "monthly" });
  assert.deepEqual(Array.from(plan.steps, (step) => step.action), [useActivePass, scanRide]);
  assert.equal(plan.total, 600);
});
