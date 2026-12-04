import assert from "node:assert/strict";
import test from "node:test";
import { auditNdxReviewParity } from "../lib/ndx-review-parity.mjs";

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const market = (...closes) => closes.map((adjustedClose, i) => ({ date: day(i), adjustedClose }));

test("full history agrees on first hits and a cold opening can synthesize a new round when the old peak expires", () => {
  const r = auditNdxReviewParity(market(100, 80, 85, 90, 76, 70), { limit: 4 });
  assert.equal(r.studySignals, 1);
  assert.deepEqual(r.missingFromFullBoard, []);
  assert.deepEqual(r.unexpectedOnFullBoard, []);
  assert.deepEqual(r.coldOnly, [
    { date: day(4), level: 15, peakDate: day(3) },
    { date: day(5), level: 20, peakDate: day(3) }
  ]);
  assert.equal(r.latest.full.peakDate, day(0));
  assert.equal(r.latest.cold.peakDate, day(3));
  assert.equal(r.payoff.study.mature, 0);
});

test("a newly visible earlier hit is not scored as a new signal at the later cold-open date", () => {
  const r = auditNdxReviewParity(market(100, 94, 95, 79, 94), { limit: 4 });
  assert.equal(r.sharedSignals, 1);
  assert.deepEqual(r.coldOnly, []);
  assert.deepEqual(r.coldRetroactiveAppearances, [{ asOf: day(4), date: day(3), level: 15, peakDate: day(2) }]);
  assert.deepEqual(r.latest.cold.steps.map(({ level, date }) => [level, date]), [[15, day(3)]]);
});

test("a mature next-close wait marked from the same principal uses the real next two closes", () => {
  const r = auditNdxReviewParity(market(100, 85, 80, 64, ...Array(26).fill(85)));
  assert.deepEqual(r.missingFromFullBoard, []);
  assert.deepEqual(r.studyOnly, []);
  assert.equal(r.payoff.cold.mature, 2);
  assert.equal(r.payoff.cold.waits, 2);
  assert.equal(r.payoff.cold.episodes, 1);
  assert.ok(Math.abs(r.payoff.cold.meanByEpisodePercent - (12.5 + (64 / 85 - 1) * 50) / 2) < 1e-8);
});
