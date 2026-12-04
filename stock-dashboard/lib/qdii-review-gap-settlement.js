const { fillTrace } = require("./top-up-burst-study");

const MAX_START_STATES = 250_000;
const EPS = 1e-8;

function conclude(low, high) {
  return low > EPS ? "ahead_in_all_model_states" : high < -EPS ? "behind_in_all_model_states" :
    Math.max(Math.abs(low), Math.abs(high)) <= EPS ? "tied_in_all_model_states" : "direction_not_identified";
}

function settleReviewGap({ rows, markAfter, firstMissing, startPending, southern, waits }) {
  if (rows.length <= markAfter) return { status: firstMissing ? "missing_verified_opening_before_mark" : "awaiting_mark",
    verifiedFutureOpenings: Math.max(0, rows.length - 1), ...(firstMissing ? { firstMissing } : {}) };
  const span = rows.slice(0, markAfter + 1);
  const markDate = span.at(-1).date;
  const missingNav = span.filter(({ nav }) => !Number.isFinite(nav) || nav <= 0).map(({ date }) => date);
  if (missingNav.length) return { status: "awaiting_published_nav", markDate, missingNav };
  const [low, high] = startPending, modelStartStates = high - low + 1;
  if (modelStartStates > MAX_START_STATES) return { status: "pending_interval_exceeds_enumeration_limit", markDate, modelStartStates };
  const earliestRange = [Infinity, -Infinity], fixedRange = [Infinity, -Infinity];
  let pairedStates = 0;
  for (let openingBacklog = low; openingBacklog <= high; openingBacklog++) {
    let pending = openingBacklog;
    const plan = span.map(({ date, nav, limitCents, minOrderCents }, i) => {
      if (i && date.slice(0, 7) !== span[i - 1].date.slice(0, 7)) pending += southern.ordinaryCents;
      const requested = Math.min(pending, limitCents);
      const ordinary = requested >= minOrderCents ? requested : 0;
      pending -= ordinary;
      return { i, nav, minOrderCents, headroom: limitCents - ordinary, deposit: i === 0 };
    });
    const earliest = fillTrace(plan, southern.budgetCents, southern, [0]);
    const fixed = fillTrace(plan, southern.budgetCents, southern, [1]);
    if (earliest.invested !== southern.budgetCents || fixed.invested !== southern.budgetCents) continue;
    const result = waits ? fixed.markedFundCents : earliest.markedFundCents;
    const fromEarliest = 100 * (result - earliest.markedFundCents) / earliest.markedFundCents;
    const fromFixed = 100 * (result - fixed.markedFundCents) / earliest.markedFundCents;
    for (const [range, edge] of [[earliestRange, fromEarliest], [fixedRange, fromFixed]]) {
      range[0] = Math.min(range[0], edge);
      range[1] = Math.max(range[1], edge);
    }
    pairedStates++;
  }
  const coverage = { markDate, modelStartStates, pairedStates };
  if (pairedStates !== modelStartStates) return { ...coverage, status: "unmatched_principal_in_possible_state" };
  return { ...coverage, status: "bounded_diagnostic_not_frozen_score",
    edgeVsEarliestPercent: { low: earliestRange[0], high: earliestRange[1], direction: conclude(...earliestRange) },
    edgeVsFixedOnePoints: { low: fixedRange[0], high: fixedRange[1], direction: conclude(...fixedRange) } };
}

module.exports = { settleReviewGap };
