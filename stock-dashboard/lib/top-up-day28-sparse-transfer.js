const { fundingSchedule } = require("./top-up-local-reset-review");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");

const PAYDAYS = Array.from({ length: 28 }, (_, i) => i + 1), OFFSETS = [0, 1], LOTS = [4000, 80000];
const EPS = 1e-8;

function matchedReceipts(rows, fundingFrom, fundingThrough) {
  const first = rows[0].date, last = rows.at(-1).date;
  const plans = PAYDAYS.map((day) => fundingSchedule(rows, first, last, String(day).padStart(2, "0"))
    .filter(({ index, nominal }) => nominal >= fundingFrom && nominal <= fundingThrough && rows[index + WAIT + SETTLEMENT + OFFSETS.at(-1)])
    .map((row) => ({ ...row, month: row.nominal.slice(0, 7) })));
  const others = plans.slice(1).map((rows) => new Set(rows.map(({ month }) => month)));
  const common = new Set(plans[0].map(({ month }) => month).filter((month) => others.every((set) => set.has(month))));
  if (!common.size) throw new Error("Require fully settled months across all paydays and access offsets");
  return { months: [...common], receipts: plans.map((plan) => plan.filter(({ month }) => common.has(month))),
    nativeDay28: plans.at(-1) };
}

function summarizeLanes(lanes) {
  const matched = lanes.filter(({ lots }) => Object.values(lots).every(Boolean));
  const both = (fn) => matched.filter(({ lots }) => Object.values(lots).every(fn)).map(({ day }) => day);
  return { matchedPaydays: matched.length,
    positiveAfterCost: both(({ netAt10BpsPercent }) => netAt10BpsPercent > EPS),
    positiveAfterCostAndCancelOne: both(({ netAt10BpsWithoutBestWaitPercent }) => netAt10BpsWithoutBestWaitPercent > EPS),
    zeroWaitPaydays: matched.filter(({ waits }) => !waits.length).map(({ day }) => day),
    distinctWaitDates: new Set(matched.flatMap(({ waits }) => waits.map(({ date }) => date))).size,
    lanes };
}

function auditSparseTransfer({ rows, protocol, choose, capacityMode = "announced",
  fundingFrom = rows[0]?.date, fundingThrough = rows.at(-1)?.date }) {
  if (!rows.length || rows.some(({ index, date }, i) => index !== i || (i && date <= rows[i - 1].date))) {
    throw new Error("Sparse transfer needs ordered consecutive modeled dealing-day indices");
  }
  if (!["announced", "uncapped"].includes(capacityMode)) throw new Error("Use the same dated quota or a clearly uncapped control");
  const { months, receipts, nativeDay28 } = matchedReceipts(rows, fundingFrom, fundingThrough);
  const markIndex = Math.max(...receipts.map((plan) => plan.at(-1).index)) + WAIT + SETTLEMENT + OFFSETS.at(-1);
  const nativeMark = nativeDay28.at(-1).index + WAIT + SETTLEMENT + OFFSETS.at(-1);
  const capacity = configureCapacity(rows.slice(0, Math.max(markIndex, nativeMark) + 1), protocol, capacityMode);
  const price = (lane, day, offset, mark) => {
    const actual = lane.map(({ index }) => rows[index + offset]);
    const starts = new Set(actual.map(({ index }) => index));
    if (starts.size !== lane.length) throw new Error("No consecutive funding months may share a receipt");
    const lags = actual.map((row, i) => choose(row, { nominal: lane[i].nominal, offset }));
    if (lags.some((lag) => !Number.isInteger(lag) || lag < 0 || lag > WAIT)) throw new Error("Need an eligible causal wait");
    const plan = capacity.slice(0, mark + 1).map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
    return { day, waits: actual.flatMap(({ date }, j) => lags[j] ? [{ date, lag: lags[j] }] : []),
      lots: Object.fromEntries(LOTS.map((lot) => [lot, priceSparseFriction(plan, lot, protocol, lags)])) };
  };
  const cases = OFFSETS.map((offset) => receipts.map((lane, i) => price(lane, PAYDAYS[i], offset, markIndex)));
  const native = price(nativeDay28, 28, 0, nativeMark);
  const retainedDates = new Set(cases[0].at(-1).waits.map(({ date }) => date));
  return { scope: "frozen_monthly_forecast_across_same_historical_market_not_new_samples",
    months, mark: rows[markIndex].date,
    byAccessOffset: Object.fromEntries(cases.map((lanes, i) => [OFFSETS[i], summarizeLanes(lanes)])),
    nativeDay28: { ...native, mark: rows[nativeMark].date, months: nativeDay28.map(({ month }) => month),
      waitsOutsideCommonMonths: native.waits.filter(({ date }) => !retainedDates.has(date)) } };
}

module.exports = { auditSparseTransfer };
