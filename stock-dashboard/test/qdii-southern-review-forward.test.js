const assert = require("node:assert/strict");
const test = require("node:test");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { buildSouthernReviewForward } = require("../lib/qdii-southern-review-forward");
const { buildReviewCollection } = require("../lib/qdii-review-collection");
const { implementationDigest } = require("../scripts/study-qdii-southern-review-forward");
const protocol = require("../research-protocols/qdii-southern-review-forward-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const day = (i) => new Date(Date.UTC(2026, 11, i)).toISOString().slice(0, 10);
const marketDates = Array.from({ length: 60 }, (_, i) => day(i - 5))
  .filter((date) => ![0, 6].includes(new Date(date).getUTCDay()));
const asOf = "2027-01-06T05:30:00.000Z";
const witness = { through: day(1), capturedAt: day(2) + "T03:30:00.000Z", hash: "a".repeat(64) };

function fixture({ count = 25, preStart = false, captures = [witness] } = {}) {
  const market = marketDates.map((date) => ({ date,
    adjustedClose: date >= (preStart ? day(0) : day(1)) ? 84 : 100 }));
  const receipts = [];
  const closes = market.filter(({ date }) => date >= protocol.start && date < asOf.slice(0, 10)).slice(0, count);
  const record = (entry, recordedAt) => {
    receipts.push(makeReceipt({ protocol: southern, receipts, entry: { ...entry, shareCode: "021000" }, recordedAt }));
  };
  for (const { date } of closes) {
    const prior = market.findLast((row) => row.date < date);
    record({ date, kind: "open", cutoffLocal: "14:30", limitCents: 20000, minOrderCents: 100,
      priorCloseDate: prior.date, priorClose: prior.adjustedClose }, date + "T05:00:00.000Z");
    const tomorrow = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
    record({ date, kind: "nav", reinvestedNav: date === day(3) ? 80 : 100 }, tomorrow + "T04:00:00.000Z");
  }
  return { protocol, southern, asOf, market, checkedMarket: { calendarVerifiedThrough: "2027-12-31", waitingForConfirmedCloses: [] },
    archive: { receipts, archivedReceipts: receipts.length }, captures };
}

test("a pre-cutoff capture and a settled day-22 mark can score a strictly new review", () => {
  assert.equal(implementationDigest(), protocol.implementationSha256);
  const result = buildSouthernReviewForward(fixture());
  assert.equal(result.scope, "forward_observation_only_no_adoption_no_orders");
  assert.equal(result.scoredReviews, 1);
  assert.equal(result.scoredChangedFills, 1);
  const [row] = result.observations;
  assert.equal(row.date, day(2));
  assert.equal(row.triggerDate, day(1));
  assert.equal(row.level, 15);
  assert.equal(row.marketCaptureSha256, witness.hash);
  assert.equal(row.edgeVsEarliestPercent, 12.5);
  assert.equal(row.edgeVsFixedOnePoints, 0);
});

test("a late capture cannot repair availability and a partial NAV path is not scored", () => {
  const late = buildSouthernReviewForward(fixture({ captures: [{ ...witness, capturedAt: day(2) + "T06:00:00.000Z" }] }));
  assert.equal(late.observations[0].scoreStatus, "missing_pre_cutoff_market_capture");
  assert.equal(late.scoredReviews, 0);
  assert.equal(late.meanEdgeVsEarliestPercentByEpisode, null);
  const partial = buildSouthernReviewForward(fixture({ count: 10 }));
  assert.equal(partial.observations[0].scoreStatus, "awaiting_day22_nav");
  assert.equal(partial.scoredReviews, 0);
});

test("first-day preview and the matured frozen queue reconcile on the same verified receipts", () => {
  const input = fixture();
  input.market = input.market.filter(({ date }) => date < asOf.slice(0, 10));
  const forward = buildSouthernReviewForward(input);
  const collection = { ...input, forward, receipts: input.archive.receipts,
    checkedMarket: { ...input.checkedMarket, through: input.market.at(-1).date },
    captureHistory: [{ ...witness, status: "verified_saved_inputs" }],
    pullback: { start: protocol.start }, calendar: { calendarVerifiedThrough: "2027-12-31", closedDates: [] } };
  const report = buildReviewCollection(collection);
  assert.equal(report.reviewExecutionPreview.rows[0].changesVsEarliest, true);
  assert.equal(report.reviewConfirmation.state, "one_changed_fill_block");
  const wrong = { ...forward, observations: [{ ...forward.observations[0], level: 20 }] };
  assert.throws(() => buildReviewCollection({ ...collection, forward: wrong }), /does not reconcile/);
});

test("a pre-start threshold is not replayed after launch and source gaps fail closed", () => {
  const before = buildSouthernReviewForward(fixture({ preStart: true }));
  assert.equal(before.observedReviews, 0);
  const options = fixture({ count: 3 });
  assert.throws(() => buildSouthernReviewForward({ ...options,
    archive: { ...options.archive, firstUnarchived: { date: day(1) } } }), /incomplete source archive/);
});
