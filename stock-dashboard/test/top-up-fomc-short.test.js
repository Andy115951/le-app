const assert = require("node:assert/strict");
const test = require("node:test");
const { announcedDates, scoreFomcBlock } = require("../lib/top-up-fomc-short");
const calendar = require("../research-protocols/fomc-announced-schedule-2015-2026.json");

test("calendar uses original tentative dates rather than adding unscheduled actions or filling missing years", () => {
  const dates = announcedDates(calendar, "2020-01-01", "2020-12-31");
  assert.equal(dates.size, 8);
  assert.equal(dates.has("2020-03-18"), true);
  assert.equal(dates.has("2020-03-15"), false);
  assert.throws(() => announcedDates(calendar, "2014-01-01", "2020-12-31"), /No originally announced meeting schedule/);
  assert.throws(() => announcedDates({ years: [{ ...calendar.years[0], announced: "2015-01-01" }] },
    "2015-01-01", "2015-12-31"), /published before their year/);
});

test("only a funded, modeled open event date triggers, without moving cash or dropping untriggered lots", () => {
  const protocol = { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 };
  const dates = Array.from({ length: 100 }, (_, i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10))
    .filter((date) => date !== "2030-02-14");
  const rows = dates.map((date, index) => ({ date, index, deposit: date.endsWith("-01"), nav: date === "2030-01-15" ? 80 : 100,
    netCapacityCents: 400, minOrderCents: 100 }));
  const result = scoreFomcBlock(rows, new Set(["2030-01-14", "2030-02-14"]), protocol);
  assert.equal(result.eligibleEventDates, 1);
  assert.equal(result.unavailableEventDates, 1);
  assert.equal(result.placeboPairs, 1);
  assert.equal(result.eventMeanEdgePercent, 12.5);
  const { event, fixed, lots, principalCents } = result.paydays[14];
  assert.equal(event.waits, 1);
  assert.equal(fixed.waits, lots);
  assert.equal(principalCents, lots * protocol.budgetCents);
  assert.ok(event.edgeVsEarliestPercent > 0);
  assert.ok(Object.values(result.paydays).some(({ event }) => event.waits === 0));
});
