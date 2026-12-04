const { checkPriorClose } = require("./qdii-prior-close");
const { verifiedDepthPrefix } = require("./qdii-southern-pullback-forward");

const DAY = 86_400_000, EPS = 1e-8;
const shift = (date) => new Date(Date.parse(date) + DAY).toISOString().slice(0, 10);
const spend = (available, limit, minimum) => Math.min(available, limit) >= minimum ? Math.min(available, limit) : 0;

function previewShallowFirstFills({ rule, southern, archive, market, calendar, marketGaps, captures, asOf }) {
  if (rule.start !== southern.start || rule.drawdownPercent !== 1 || rule.lookback !== 252 ||
      rule.paydays?.join() !== "1,14,28" || rule.tailWait !== southern.waitSessions || southern.reservePercent !== 50) {
    throw new Error("Require the frozen first-month schedules, shallow drawdown rule and DCA priority");
  }
  const local = new Date(Date.parse(asOf) + 8 * 3_600_000).toISOString();
  const today = local.slice(0, 10);
  const month = rule.start.slice(0, 7);
  const lanes = rule.paydays.map((day) => ({ nominalDate: `${month}-${String(day).padStart(2, "0")}`, status: "awaiting_funding_date" }));
  const result = (status, firstGap = null, through = null) => ({
    scope: "read_only_first_release_and_fills_no_nav_no_actual_orders_or_performance", asOf, status, through, firstGap, lanes,
    distinctModeledFundingDates: new Set(lanes.flatMap(({ modeledFundingDate }) => modeledFundingDate ? [modeledFundingDate] : [])).size,
    authorizesChange: false
  });
  if (today < rule.start) return result("awaiting_start");
  if (archive.firstUnarchived) return result("fund_source_prefix_unverified", archive.firstUnarchived);
  const availability = new Map(archive.receipts.filter(({ entry }) => entry.kind !== "nav").map((r) => [r.entry.date, r]));
  let preceding = -1, through = null, currentMonth = "", pendingDca = 0;
  for (let date = rule.start; date <= today; date = shift(date)) {
    if ([0, 6].includes(new Date(date).getUTCDay())) continue;
    const receipt = availability.get(date);
    if (date > calendar.calendarVerifiedThrough) return result("incomplete_opening_prefix", { date, reason: "calendar_unverified" }, through);
    if (!receipt || receipt.recordedAt > asOf) {
      const pending = date === today && local.slice(11, 16) < "15:00";
      return result(pending ? "awaiting_verified_fund_receipt" : "incomplete_opening_prefix",
        { date, reason: pending ? "awaiting_receipt_not_assumed_open" : "missing_pre_cutoff_fund_receipt" }, through);
    }
    if (receipt.entry.kind === "closed") { through = date; continue; }
    while (market[preceding + 1]?.date < date) preceding++;
    const marketClose = market[preceding];
    const { priorCloseDate, priorClose, limitCents, minOrderCents } = receipt.entry;
    if (checkPriorClose({ date, asOf: receipt.recordedAt, calendar, actualDate: marketClose?.date }).status !== "available" ||
        marketGaps.some((gap) => gap < date) || marketClose?.date !== priorCloseDate || marketClose.adjustedClose !== priorClose) {
      return result("incomplete_opening_prefix", { date, reason: "prior_official_close_unverified" }, through);
    }
    const { days, firstMissing } = verifiedDepthPrefix({ entries: [{ date, recordedAt: receipt.recordedAt, priorCloseDate }],
      market, captures });
    if (firstMissing) return result("incomplete_opening_prefix", firstMissing, through);
    if (date.slice(0, 7) !== currentMonth) pendingDca += southern.ordinaryCents;
    currentMonth = date.slice(0, 7);
    const spentDca = spend(pendingDca, limitCents, minOrderCents);
    pendingDca -= spentDca;
    const netHeadroomCents = limitCents - spentDca;
    const initialWait = days[0].depth + EPS < rule.drawdownPercent;
    const budget = southern.budgetCents;
    const earliest = spend(budget, netHeadroomCents, minOrderCents);
    const shallowOne = spend(budget - (initialWait ? Math.floor(budget / 2) : 0), netHeadroomCents, minOrderCents);
    for (const lane of lanes) if (!lane.modeledFundingDate && lane.nominalDate <= date) Object.assign(lane, {
      status: initialWait ? (earliest === shallowOne ? "wait_does_not_change_first_fill" : "wait_changes_first_fill") : "same_release_no_timing_difference",
      modeledFundingDate: date, priorCloseDate, depthPercent: days[0].depth, initialWait, netHeadroomCents,
      firstFillsCents: { earliest, shallowOne }, changedFirstFill: earliest !== shallowOne,
      sameReleaseForLot: !initialWait
    });
    through = date;
    if (lanes.every(({ modeledFundingDate }) => modeledFundingDate)) return result("all_first_funding_dates_checked", null, through);
  }
  return result("awaiting_next_scheduled_or_verified_open", null, through);
}

module.exports = { previewShallowFirstFills };
