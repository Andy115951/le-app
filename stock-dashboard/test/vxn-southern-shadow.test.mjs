import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { buildVxnSouthernShadow, evaluateVxnShadowHorizon } from "../lib/vxn-southern-shadow.mjs";
import { assertVxnMeasurement, vxnMeasurementHash, vxnObservationReview } from "../lib/vxn-southern-measurement.mjs";
import southern from "../lib/qdii-southern-shadow.js";

const require = createRequire(import.meta.url);
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const rows = () => Array.from({ length: 23 }, (_, i) => ({ i, deposit: i === 0 || i === 21,
  date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10), nav: [10, 8, 12][i] ?? 10,
  minOrderCents: 100, headroom: 20000, direction: "down", rank: { status: "ranked_from_cutoff_snapshot", high: i === 1 } }));

test("VXN only ends a direction wait early and a later lot cannot enter a prior horizon", () => {
  const data = rows();
  data[2].rank = undefined;
  const result = evaluateVxnShadowHorizon(data, protocol, 1);
  assert.equal(result.status, "paired_observation");
  assert.equal(result.markDate, data.at(-1).date);
  assert.equal(result.changedFundingDecisions, 1);
  assert.deepEqual(result.outcomes.earliest, { principalCents: 4000, investedCents: 4000, valueCents: 4000, waits: 0 });
  assert.equal(result.outcomes.vxnVeto.valueCents, 4500);
  assert.ok(result.outcomes.directionOnly.valueCents < 4000);
  assert.equal(result.edgeVsEarliestPercent, 12.5);
});

test("incomplete observations, a missing mark, and unmatched cash are not scored", () => {
  const data = rows();
  assert.equal(evaluateVxnShadowHorizon(data.slice(0, 22), protocol, 1).status, "awaiting_common_mark");
  const missing = evaluateVxnShadowHorizon(data.map((row) => row.i === 1 ? { ...row, rank: null } : row), protocol, 1);
  assert.equal(missing.status, "missing_cutoff_rank");
  assert.equal(missing.firstMissing, data[1].date);
  assert.equal(missing.edgeVsDirectionPoints, null);
  const blocked = evaluateVxnShadowHorizon(data.map((row) => ({ ...row, headroom: row.i ? 0 : 4000 })), protocol, 1);
  assert.equal(blocked.status, "unmatched_principal");
  assert.equal(blocked.edgeVsEarliestPercent, null);
});

test("the observation report reuses the verified Southern start and never authorizes changes", () => {
  const market = Array.from({ length: 28 }, (_, i) => ({ date: new Date(Date.UTC(2026, 10, i + 3)).toISOString().slice(0, 10),
    adjustedClose: 100 + (i % 2) }));
  const open = southern.makeReceipt({ protocol, receipts: [], recordedAt: "2026-12-01T05:00:00.000Z", entry: {
    date: "2026-12-01", kind: "open", shareCode: "021000", cutoffLocal: "14:30", limitCents: 10000,
    minOrderCents: 100, priorCloseDate: market.at(-1).date, priorClose: market.at(-1).adjustedClose } });
  const nav = southern.makeReceipt({ protocol, receipts: [open], recordedAt: "2026-12-02T05:00:00.000Z", entry: {
    date: "2026-12-01", kind: "nav", shareCode: "021000", reinvestedNav: 2 } });
  const input = { protocol, market, checkedMarket: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] },
    asOf: "2026-12-02T06:00:00.000Z", rank: { details: [] }, archive: { receipts: [open, nav], archivedReceipts: 2 } };
  const report = buildVxnSouthernShadow(input);
  assert.equal(report.validationDealingDays, 1);
  assert.equal(report.firstMissingCutoffRank, open.entry.date);
  assert.equal(report.resolvedFundingDecisions, 0);
  assert.equal(report.horizons[0].status, "awaiting_common_mark");
  assert.equal(report.review.state, "awaiting_primary_matched_observation");
  assert.equal(report.authorizesChange, false);
  assert.throws(() => buildVxnSouthernShadow({ ...input, archive: { ...input.archive, archivedReceipts: 1 } }), /strict Southern/);
});

test("independent review needs broad changed decisions and survives reverting any one of them", () => {
  const prices = (when, priceAt) => Array.from({ length: 60 * 23 }, (_, i) => {
    const month = Math.floor(i / 23), day = i % 23;
    const high = day === 1 && when.includes(month);
    return { i, date: new Date(Date.UTC(2030, month, day + 1)).toISOString().slice(0, 10), deposit: day === 0,
      nav: high ? priceAt(month) : 10, headroom: 20000, minOrderCents: 100, direction: "down",
      rank: { status: "ranked_from_cutoff_snapshot", high } };
  });
  const fiveQuarters = [0, 3, 6, 9, 12];
  const robust = evaluateVxnShadowHorizon(prices(fiveQuarters, () => 8), protocol, 60);
  assert.equal(robust.changedFundingQuarters, 5);
  assert.equal(robust.omitOneChange.length, 5);
  assert.equal(vxnObservationReview(robust).state, "independent_review_required");
  assert.equal(vxnObservationReview(robust).authorizesChange, false);
  const clustered = evaluateVxnShadowHorizon(prices([0, 1, 2], () => 3), protocol, 60);
  assert.equal(vxnObservationReview(clustered).state, "insufficient_changed_quarters");
  const dominated = evaluateVxnShadowHorizon(prices(fiveQuarters, (month) => month === 0 ? 1 : 10.1), protocol, 60);
  assert.ok(dominated.edgeVsEarliestPercent >= 0.5);
  assert.ok(dominated.omitOneChange[0].edgeVsDirectionPoints < 0);
  assert.equal(vxnObservationReview(dominated).state, "single_decision_sensitive");
  assert.equal(vxnObservationReview({ ...robust, edgeVsDirectionPoints: 0 }).state, "did_not_beat_both_controls");
});

test("only the pre-start measurement attached to the actual parent and implementation is accepted", () => {
  const measurement = require("../research-protocols/qdii-southern-vxn-observation-v1.json");
  const options = { measurement, parent: protocol, asOf: "2026-12-02T06:00:00.000Z", implementationSha256: vxnMeasurementHash() };
  assert.doesNotThrow(() => assertVxnMeasurement(options));
  assert.throws(() => assertVxnMeasurement({ ...options, implementationSha256: "0".repeat(64) }), /pre-start measurement/);
  assert.throws(() => assertVxnMeasurement({ ...options, measurement: { ...measurement, recordedAt: "2026-11-30T16:00:00.000Z" } }),
    /pre-start measurement/);
  assert.throws(() => assertVxnMeasurement({ ...options, parent: { ...protocol, budgetCents: 99 } }), /parent protocol/);
});
