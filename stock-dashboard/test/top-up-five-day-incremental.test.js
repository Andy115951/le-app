const assert = require("node:assert/strict");
const test = require("node:test");
const { buildFiveDayIncremental } = require("../lib/top-up-five-day-incremental");

const protocol = { start: "2026-12-01", fundingYear: 2026, budgetCents: [1000] };
const observe = (rows, extra) => buildFiveDayIncremental({
  scope: "read_only_2026_funding_observation_no_orders_or_strategy_promotion", start: protocol.start, fundingYear: 2026,
  scoringRegistration: { status: "verified_pre_start_scoring", files: 10 }, outcomes: rows,
  modeledFundedSchedules: rows.filter(({ fundingDate }) => fundingDate).length,
  scoredSchedules: rows.filter(({ status }) => status === "matched_observation").length, ...extra
}, protocol);
const lot = (payday, fundingDate, priceDate, price, withRelative) => ({ payday, fundingDate, status: "matched_observation",
  budgetCents: 1000, mark: "2027-02-01", edges: { earliest: 0, price, withRelative },
  decisions: { price: { status: "released", lag: priceDate === fundingDate ? 0 : 2, date: priceDate },
    withRelative: { status: "released", lag: priceDate === fundingDate ? 0 : 1,
      date: priceDate === fundingDate ? fundingDate : new Date(Date.parse(fundingDate) + 86400000).toISOString().slice(0, 10) } } });
const winner = (payday) => lot(payday, "2026-12-14", "2026-12-16", 2, 5);
const tie = () => lot(28, "2026-12-28", "2026-12-28", 0, 0);

test("the incremental comparison uses price as denominator and drops an entire funding-date alias", () => {
  const report = observe([winner(1), winner(14), tie()]);
  const [amount] = report.amounts;
  assert.equal(report.scoredSchedules, 3);
  assert.equal(amount.distinctMatchedFundingDates, 2);
  assert.equal(amount.distinctDatesWithDifferentRelease, 1);
  assert.equal(amount.distinctDatesBeatingPriceAndEarliest, 1);
  assert.ok(Math.abs(amount.rows[0].volatilityVsPricePercent - 300 / 102) < 1e-12);
  assert.ok(Math.abs(amount.equalDateMeanVsPricePercent - 150 / 102) < 1e-12);
  assert.equal(amount.worstLeaveOneFundingDateOutVsPricePercent, 0);
  assert.equal(amount.equalDateMeanVsEarliestPercent, 2.5);
  assert.equal(amount.worstLeaveOneFundingDateOutVsEarliestPercent, 0);
});

test("a common release can only tie, and a different instruction does not itself establish a win", () => {
  const first = lot(1, "2026-12-01", "2026-12-03", -2, -1);
  const second = lot(14, "2026-12-14", "2026-12-16", 0, 0);
  const [amount] = observe([first, second, tie()]).amounts;
  assert.equal(amount.distinctDatesWithDifferentRelease, 2);
  assert.equal(amount.distinctDatesBeatingPriceAndEarliest, 0);
  assert.throws(() => observe([first, second, { ...tie(), edges: { earliest: 0, price: 0, withRelative: 1 } }]), /same result/);
});

test("missing pre-cutoff evidence is not a tie and cannot contribute a summary", () => {
  const gap = { status: "missing_conservative_cutoff_pair", date: "2026-12-14", checkpoint: 0 };
  const missing = { ...winner(14), status: gap.status, decisions: { price: gap, withRelative: gap } };
  const result = observe([winner(1), missing, tie()]);
  const [amount] = result.amounts;
  assert.equal(amount.rows[1].status, "missing_conservative_cutoff_pair");
  assert.deepEqual(result.coverage.entryPairGapDates, ["2026-12-14"]);
  assert.deepEqual(result.coverage.recheckPairGapDates, []);
  assert.equal(amount.rows[1].volatilityVsPricePercent, undefined);
  assert.equal(amount.equalDateMeanVsPricePercent, null);
  assert.equal(amount.worstLeaveOneFundingDateOutVsPricePercent, null);
  assert.equal(observe([]).scoredSchedules, 0);
});

test("incremental attribution rejects an impossible disagreement at the shared funding decision", () => {
  const row = winner(1);
  row.decisions.withRelative = { status: "released", lag: 0, date: row.fundingDate };
  assert.throws(() => observe([row, winner(14), tie()]), /entry decisions cannot diverge/);
});

test("the summary requires registered output, a common valuation and consistent schedule identities", () => {
  assert.throws(() => observe([], { scoringRegistration: null }), /verified replay/);
  assert.throws(() => observe([winner(1), winner(1), tie()]), /duplicate/);
  assert.throws(() => observe([winner(1), winner(14), { ...tie(), mark: "2027-02-02" }]), /common valuation/);
  assert.throws(() => observe([winner(1), { ...winner(14), edges: { earliest: 0, price: 2, withRelative: 6 } }, tie()]), /conflicting results/);
});
