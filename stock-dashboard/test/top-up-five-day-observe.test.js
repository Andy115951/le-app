const assert = require("node:assert/strict");
const { test } = require("node:test");
const { buildCheckpointObservation } = require("../lib/top-up-five-day-observe");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const fake = (width, edge) => ({ center: Array(width).fill(0), scale: Array(width).fill(1),
  intercepts: [0, edge], coefficients: [Array(width).fill(0), Array(width).fill(0)] });
const fundingMonth = "2026-12";
const lock = { start: fundingMonth + "-01", fundingYear: 2026, sha256: "a".repeat(64),
  models: [4000, 80000].map((budgetCents) => ({ budgetCents, initial: { fitted: { withRelative: fake(6, 1) } },
    checkpoints: [1, 2, 3, 4].map((offset) => ({ offset, fitted: { price: fake(4, offset < 2 ? 1 : -1),
      withRelative: fake(6, -1) } })) })) };

function fixture() {
  const dates = Array.from({ length: 620 }, (_, i) => new Date(Date.UTC(2025, 5, 1 + i)))
    .filter((d) => ![0, 6].includes(d.getUTCDay())).map((d) => d.toISOString().slice(0, 10));
  const market = dates.map((date) => ({ date, adjustedClose: 123 }));
  const planned = dates.filter((d) => d >= lock.start && d < "2027-02-06");
  const [receipts, captureHistory, conservativeDetails] = [[], [], []];
  for (const [i, date] of planned.entries()) {
    const priorCloseDate = dates[dates.indexOf(date) - 1];
    receipts.push({ recordedAt: date + "T05:20:00.000Z",
      entry: { kind: "open", date, priorCloseDate, priorClose: 123, limitCents: 150000, minOrderCents: 100 } });
    receipts.push({ recordedAt: "2027-02-07T05:00:00.000Z", entry: { kind: "nav", date, reinvestedNav: 1 + (i % 3) / 10 } });
    captureHistory.push({ through: priorCloseDate, capturedAt: date + "T05:00:00.000Z", status: "verified_saved_inputs" });
    conservativeDetails.push({ date, status: "ranked_from_cutoff_snapshot", lagSessions: 1, expectedDate: priorCloseDate,
      vxnPercentile: 50, vxnVixPercentile: 50 });
  }
  return { lock, protocol, asOf: "2027-02-07T05:00:00.000Z", fundArchive: { receipts }, market, captureHistory, conservativeDetails,
    checked: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] } };
}

test("observe the same principal at a common mark without adding new-year extra principal", () => {
  const input = fixture(), result = buildCheckpointObservation(input);
  assert.equal(result.scoredSchedules, 6);
  assert.equal(result.status, "all_schedules_matched");
  assert.equal(result.authorizesChange, false);
  assert.equal(new Set(result.outcomes.map(({ mark }) => mark)).size, 1);
  assert.equal(result.outcomes[0].mark, "2027-02-01");
  assert.equal(result.outcomes[0].decisions.withRelative.lag, 1);
  assert.equal(result.outcomes[0].decisions.price.lag, 2);
  assert.equal(result.outcomes[0].edges.earliest, 0);
  const latest = result.outcomes.find((arm) => arm.budgetCents === 4000 && arm.payday === 28);
  assert.equal(latest.fundingDate, "2026-12-28");
});

test("do not substitute a same-day rank, later NDX archive, missing NAV or unequal principal", () => {
  const input = fixture(), at = (report) => report.outcomes.find(({ payday }) => payday === 1);
  const ranks = input.conservativeDetails.map((row, i) => i === 0 ? { ...row, lagSessions: 0 } : row);
  assert.equal(at(buildCheckpointObservation({ ...input, conservativeDetails: ranks })).status, "missing_conservative_cutoff_pair");
  const archive = (test) => ({ receipts: input.fundArchive.receipts.filter(({ entry }) => test(entry)) });
  const withoutNav = archive((e) => e.kind !== "nav" || e.date !== lock.start);
  const nav = at(buildCheckpointObservation({ ...input, fundArchive: withoutNav }));
  assert.equal(nav.status, "awaiting_source_verified_nav");
  assert.equal(nav.edges, undefined);
  const withoutOpen = archive((e) => e.kind !== "open" || e.date !== lock.start);
  assert.equal(buildCheckpointObservation({ ...input, fundArchive: withoutOpen }).firstOpeningGap.reason, "missing_pre_cutoff_evidence");
  const tooNew = input.captureHistory.slice(1);
  assert.equal(buildCheckpointObservation({ ...input, captureHistory: tooNew }).firstOpeningGap.reason,
    "prior_official_close_not_verified_before_receipt");
  const lowCap = { receipts: input.fundArchive.receipts.map((r) =>
    ({ ...r, entry: r.entry.kind === "open" ? { ...r.entry, limitCents: 99 } : r.entry })) };
  assert.equal(at(buildCheckpointObservation({ ...input, fundArchive: lowCap })).status, "unmatched_principal");
});
