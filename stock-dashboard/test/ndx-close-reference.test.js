const assert = require("node:assert/strict");
const test = require("node:test");
const { buildNdxCloseReference } = require("../lib/ndx-close-reference");
const terms = require("../research-protocols/southern-i-announced-terms-2026.json");
const extension = require("../research-protocols/nasdaq-calendar-extension-2027.json");

const run = (asOf, ...closes) => buildNdxCloseReference(closes.map((market_date) => ({ market_date, close: 100 })), new Date(asOf));
const through = (date) => {
  const closed = new Set([...terms.nasdaqCalendar.closedDates, ...extension.closedDates, "2026-11-26", "2026-12-25"]);
  const rows = [];
  for (let d = Date.parse("2026-01-01"); d <= Date.parse(date); d += 86400000) {
    const day = new Date(d), stamp = day.toISOString().slice(0, 10);
    if (![0, 6].includes(day.getUTCDay()) && !closed.has(stamp)) rows.push(stamp);
  }
  return rows;
};

test("uses the last scheduled close across closures, weekends, and daylight saving time", () => {
  assert.deepEqual(run("2026-11-28T08:00:00Z", "2026-11-25"),
    { status: "latest_close_unconfirmed", expectedDate: "2026-11-27", validUntil: null });
  assert.deepEqual(run("2026-11-28T08:00:00Z", ...through("2026-11-27").reverse()),
    { status: "current", expectedDate: "2026-11-27", validUntil: "2026-11-30T21:00:00.000Z" });
  assert.deepEqual(run("2027-07-05T22:00:00Z", ...through("2027-07-02")),
    { status: "current", expectedDate: "2027-07-02", validUntil: "2027-07-06T20:00:00.000Z" });
});

test("at the scheduled half-day close, require a new close instead of keeping the old reference valid", () => {
  for (const [date, previous, next] of [
    ["2026-11-27", "2026-11-25", "2026-11-30"],
    ["2026-12-24", "2026-12-23", "2026-12-28"],
    ["2027-11-26", "2027-11-24", "2027-11-29"]
  ]) {
    const old = through(previous);
    const before = date + "T17:59:59.999Z";
    const at = date + "T18:00:00.000Z";
    assert.deepEqual(run(before, ...old), { status: "current", expectedDate: previous, validUntil: at });
    assert.deepEqual(run(before, ...old, date),
      { status: "latest_close_unconfirmed", expectedDate: previous, validUntil: null });
    assert.deepEqual(run(at, ...old), { status: "latest_close_unconfirmed", expectedDate: date, validUntil: null });
    assert.deepEqual(run(at, ...old, date),
      { status: "current", expectedDate: date, validUntil: next + "T21:00:00.000Z" });
  }
});

test("fails closed on an ahead-of-calendar close or unverified market dates", () => {
  assert.equal(run("2026-11-30T20:59:59Z", ...through("2026-11-30")).status, "latest_close_unconfirmed");
  assert.equal(run("2028-01-01T00:00:00Z", "2027-12-31").status, "calendar_unverified");
  assert.equal(run("2025-12-31T22:00:00Z", "2025-12-31").status, "calendar_unverified");
});

test("a current latest close cannot hide a missing session or a closing record on a holiday", () => {
  const dates = through("2026-11-27");
  const now = "2026-11-28T08:00:00Z";
  assert.deepEqual(run(now, ...dates.filter((date) => date !== "2026-11-19")), { status: "close_history_unconfirmed",
    expectedDate: "2026-11-27", validUntil: null, issueDate: "2026-11-19", issue: "missing_session" });
  assert.deepEqual(run(now, ...dates, "2026-11-26"), { status: "close_history_unconfirmed",
    expectedDate: "2026-11-27", validUntil: null, issueDate: "2026-11-26", issue: "unexpected_session" });
  assert.equal(run(now, ...dates).status, "current");
});
