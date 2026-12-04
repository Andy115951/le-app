const assert = require("node:assert/strict");
const test = require("node:test");
const { settleReviewGap } = require("../lib/qdii-review-gap-settlement");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const rows = [
  { date: "2030-08-01", nav: 1, limitCents: 4500, minOrderCents: 100 },
  { date: "2030-08-02", nav: 0.99, limitCents: 1800, minOrderCents: 100 },
  { date: "2030-08-05", nav: 1.09, limitCents: 4000, minOrderCents: 100 }
];

test("the same priced review can have opposite edges across admissible ordinary queue balances", () => {
  const basis = { rows: rows.map((row) => ({ ...row, minOrderCents: 1 })), markAfter: 2, southern, waits: true };
  const bounds = settleReviewGap({ ...basis, startPending: [0, 1000] });
  assert.equal(bounds.status, "bounded_diagnostic_not_frozen_score");
  assert.equal(bounds.pairedStates, 1001);
  assert.ok(bounds.edgeVsEarliestPercent.low < 0);
  assert.ok(bounds.edgeVsEarliestPercent.high > 0);
  assert.equal(bounds.edgeVsEarliestPercent.direction, "direction_not_identified");
  assert.equal(bounds.edgeVsFixedOnePoints.direction, "tied_in_all_model_states");
  assert.equal(settleReviewGap({ ...basis, startPending: [0, 0] }).edgeVsEarliestPercent.direction, "ahead_in_all_model_states");
  assert.equal(settleReviewGap({ ...basis, startPending: [1000, 1000] }).edgeVsEarliestPercent.direction, "behind_in_all_model_states");
});

test("any potentially unmatched principal suppresses the result instead of dropping that balance", () => {
  const capped = [{ ...rows[0], limitCents: 2200 }, { ...rows[1], limitCents: 2000 }];
  const result = settleReviewGap({ rows: capped, markAfter: 1, startPending: [0, 300], southern, waits: true });
  assert.equal(result.status, "unmatched_principal_in_possible_state");
  assert.equal(result.pairedStates, 201);
  assert.equal(result.modelStartStates, 301);
  assert.equal("edgeVsEarliestPercent" in result, false);
});

test("lacking required openings or NAV never produces a performance range", () => {
  const basis = { startPending: [0, 0], markAfter: 2, southern, waits: true };
  assert.equal(settleReviewGap({ ...basis, rows: rows.slice(0, 1) }).status, "awaiting_mark");
  assert.equal(settleReviewGap({ ...basis, rows: rows.slice(0, 1), firstMissing: "2030-08-02" }).status,
    "missing_verified_opening_before_mark");
  const result = settleReviewGap({ ...basis, rows: [rows[0], { ...rows[1], nav: undefined }, rows[2]] });
  assert.deepEqual(result, { status: "awaiting_published_nav", markDate: "2030-08-05", missingNav: ["2030-08-02"] });
});

test("a new month funds ordinary DCA first within the verified local settlement window", () => {
  const crossMonth = [
    { ...rows[0], date: "2030-07-31", limitCents: 4000 },
    { ...rows[1], date: "2030-08-02", limitCents: 17900 },
    { ...rows[2], date: "2030-08-05" }
  ];
  const basis = { rows: crossMonth, startPending: [0, 0], southern, waits: true };
  assert.equal(settleReviewGap({ ...basis, markAfter: 1 }).status, "unmatched_principal_in_possible_state");
  assert.equal(settleReviewGap({ ...basis, markAfter: 2 }).status, "bounded_diagnostic_not_frozen_score");
});
