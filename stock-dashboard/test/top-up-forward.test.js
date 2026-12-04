const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpForward, completedCloseThrough, parseFredNdxCsv, seriesHash } = require("../lib/top-up-forward");

function weekdays(from, through, price) {
  const rows = [];
  for (let time = Date.parse(from); time <= Date.parse(through); time += 86_400_000) {
    const day = new Date(time);
    if (day.getUTCDay() === 0 || day.getUTCDay() === 6) continue;
    rows.push({ date: day.toISOString().slice(0, 10), adjustedClose: price(rows.length) });
  }
  return rows;
}

function fixture() {
  const market = weekdays("2023-01-01", "2025-12-12", () => 100);
  return { market, capturedAt: "2025-12-15T17:00:00.000Z", protocol: {
    version: 1, id: "synthetic-forward", frozenAt: "2025-12-15T16:00:00.000Z", start: "2026-01-01",
    anchor: { through: "2025-12-12", sessions: market.length, marketSha256: seriesHash(market) },
    calendar: { verifiedThrough: "2026-12-31", closedDates: ["2025-12-25"] },
    settings: { budgetCents: 1000, reservePercent: 50, waitSessions: 63, minOrderCents: 1,
      purchaseFeeBps: 0, cashAnnualYieldPercent: 0 },
    horizons: [12, 36, 60, 120], gate: { primaryMonths: 60, minEndValueEdgePercent: 0.5 }
  } };
}

test("only final elapsed New York dates can enter the append-only replay, including across DST", () => {
  assert.equal(completedCloseThrough("2027-06-08T19:59:59.999Z"), "2027-06-07");
  assert.equal(completedCloseThrough("2027-06-08T20:00:00.000Z"), "2027-06-08");
  assert.equal(completedCloseThrough("2027-01-11T20:59:59.999Z"), "2027-01-10");
  assert.equal(completedCloseThrough("2027-01-11T21:00:00.000Z"), "2027-01-11");
  assert.deepEqual(parseFredNdxCsv("observation_date,NASDAQ100\n2029-01-01,.\n2029-01-02,100.000\n"),
    [{ date: "2029-01-02", adjustedClose: 100 }]);
  assert.throws(() => parseFredNdxCsv("observation_date,NASDAQ100\n2029-01-02,100\n2029-01-02,100"), /ascending/);
});

test("a fresh freeze is not a validation sample; captures of the same official prefix are no-ops", () => {
  const options = fixture();
  const first = buildTopUpForward(options);
  assert.equal(first.report.validationSessions, 0);
  assert.equal(first.report.primaryTestMature, false);
  assert.ok(first.report.horizons.every((x) => x.status === "awaiting_start" && x.fundedMonths === 0));
  const second = buildTopUpForward({ ...options, journal: first.journal });
  assert.deepEqual(first.journal, second.journal);
});

test("stale publication is visible but an internal missing or unclosed session cannot be skipped", () => {
  const options = fixture();
  const late = { ...options, capturedAt: "2025-12-16T22:00:00.000Z" };
  assert.deepEqual(buildTopUpForward(late).report.waitingForConfirmedCloses, ["2025-12-15", "2025-12-16"]);
  const hole = { ...late, market: [...options.market, { date: "2025-12-16", adjustedClose: 99 }] };
  assert.throws(() => buildTopUpForward(hole), /No gaps/);
  const premature = { ...options, market: [...options.market, { date: "2025-12-15", adjustedClose: 99 }] };
  assert.throws(() => buildTopUpForward(premature), /unverified sessions/);
});

test("frozen data and earlier captures detect a provider revision, deletion or protocol edit", () => {
  const options = fixture();
  const initial = buildTopUpForward(options);
  const next = { ...options, capturedAt: "2025-12-15T22:00:00.000Z", journal: initial.journal,
    market: [...options.market, { date: "2025-12-15", adjustedClose: 101 }] };
  const later = buildTopUpForward(next);
  assert.equal(later.journal.captures.length, 2);
  assert.equal(later.journal.captures[1].previous, initial.journal.captures[0].hash);
  const revised = { ...next, journal: later.journal, market: next.market.map((row) =>
    row.date === "2025-12-15" ? { ...row, adjustedClose: 100 } : row) };
  assert.throws(() => buildTopUpForward(revised), /Previously captured index closes/);
  revised.market[0] = { ...revised.market[0], adjustedClose: 99 };
  assert.throws(() => buildTopUpForward(revised), /frozen anchor/);
  assert.throws(() => buildTopUpForward({ ...next, protocol: { ...options.protocol, asset: "another series" } }), /different protocol/);
});

test("forward checkpoints use the same contributions and short-term results cannot promote a challenger", () => {
  const options = fixture();
  const extension = weekdays("2025-12-15", "2031-03-19", (i) => 100 * 0.998 ** i).filter((row) => row.date !== "2025-12-25");
  const report = buildTopUpForward({ ...options, market: [...options.market, ...extension], capturedAt: "2031-03-19T22:00:00.000Z",
    calendarExtension: { verifiedThrough: "2031-12-31", closedDates: [] } }).report;
  const [year, three, five, ten] = report.horizons;
  assert.equal(year.status, "mature");
  assert.equal(three.status, "mature");
  assert.equal(five.status, "mature");
  assert.equal(ten.status, "provisional");
  assert.equal(report.primaryTestMature, true);
  assert.ok(Object.values(year.policies).every((row) => row.contributions === 12_000 && row.review === "no_adoption"));
  assert.ok(Object.values(five.policies).every((row) => row.contributions === 60_000));
  assert.equal(five.policies.calendarReserve.review, "candidate_for_independent_validation");
  assert.equal(five.policies.arrival.review, "no_adoption");
});
