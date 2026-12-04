const { firstReviewSignals } = require("./top-up-trend-study");
const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { auditLotOracle, traceTimelySplit } = require("./top-up-review-stage-lot-oracle");
const { stageFillWindows } = require("./top-up-review-stage-fill-signal");
const { costExposure } = require("./top-up-joint-friction");
const { prepareReleaseCloses } = require("./top-up-review-stage-adaptive-release");
const { LOT_GRID } = require("./top-up-review-stage-lot-grid");
const { delayProfileInput } = require("./top-up-release-delay-profile");

const modes = ["announced", "constant200"];
const EARLIEST = [{ id: "earliest", percent: 0, keepTrace: true }];
const MARKED_EARLIEST = [{ ...MENU[0], id: "fixed:0:0:0:0" }];
const PREMIUM_BPS = 10;

function executionAttribution(plans, reviewed, lot, protocol) {
  const indices = new Map(plans.announced.map(({ date }, i) => [date, i]));
  return reviewed.map(({ episode, entries, stages }) => {
    const reviews = entries.map((date, i) => ({ level: stages[i], index: indices.get(date) }));
    const mark = reviews.at(-1).index + protocol.waitSessions;
    if (!plans.announced[mark]) return { episode, status: "missing_settlement_window" };
    const principal = lot * reviews.length;
    const receiptMean = reviews.reduce((sum, { index }) => sum + index, 0) / reviews.length;
    const lanes = Object.fromEntries(Object.entries(plans).map(([mode, rows]) => [
      mode, stageFillWindows(rows, reviews, mark, lot, protocol).map((window) => {
        if (!window) return null;
        const split = traceTimelySplit(window, entries, lot, protocol);
        const { span, baseline } = window;
        const { earliestUnits, candidateUnits, movedUnits } = costExposure(span.map(({ date, nav }, i) =>
          ({ date, nav, earliestCents: baseline[i], candidateCents: split.amounts[i] })));
        const meanFillDelay = (amounts) => amounts.reduce((sum, cents, i) =>
          sum + cents * (indices.get(span[i].date) - receiptMean), 0) / principal;
        return { missedDates: window.receiptIndices.map((j) => span[j].date)
          .flatMap((date, j) => date === entries[j] ? [] : [entries[j]]),
        earliestUnits, earliestDelay: meanFillDelay(baseline),
        split: split.invested === principal ? {
          units: candidateUnits - movedUnits * PREMIUM_BPS / (10000 + PREMIUM_BPS),
          movedCents: split.amounts.reduce((sum, cents, i) => sum + Math.max(0, cents - baseline[i]), 0),
          delay: meanFillDelay(split.amounts)
        } : null };
      })
    ]));
    const timely = lanes.uncapped[0];
    if (!timely) return { episode, status: "unmatched_reference_principal" };
    const relative = (units) => 100 * units / timely.earliestUnits;
    return { episode, mark: plans.announced[mark].date, status: "priced", principalCents: principal,
      paths: lanes.uncapped.map((uncapped, i) => {
        if (!uncapped) return { status: "unmatched_reference_principal" };
        return { missedDates: uncapped.missedDates,
          accessPp: relative(uncapped.earliestUnits - timely.earliestUnits),
          scenarios: Object.fromEntries(Object.entries(lanes).map(([mode, options]) => {
            const lane = options[i];
            if (!lane || !lane.split) return [mode, { status: "unmatched_principal" }];
            if (lane.missedDates.join() !== uncapped.missedDates.join()) throw new Error("Cutoff paths must match across quotas");
            const queuePp = relative(lane.earliestUnits - uncapped.earliestUnits);
            const waitPp = relative(lane.split.units - lane.earliestUnits);
            return [mode, { status: "matched", queuePp, waitPp,
              edgeVsUncappedTimelyPercent: relative(lane.split.units - timely.earliestUnits),
              waitVsSameAccessEarliestPercent: 100 * (lane.split.units / lane.earliestUnits - 1),
              earliestMeanDelay: lane.earliestDelay, waitMeanDelay: lane.split.delay,
              waitMovedPrincipalPercent: 100 * lane.split.movedCents / principal }];
          })) };
      }) };
  });
}

function auditSouthernReviewRelease({ market, nav, terms, protocol, includeMixtureInput = false, includeDelayProfileInput = false }) {
  if (terms?.length !== 3 || terms.some(({ shareCode }) => shareCode !== "021000") ||
      protocol?.shareCode !== "021000" || protocol.waitSessions !== 22 || protocol.reservePercent !== 50 ||
      market.at(-1)?.date !== terms.at(-1).through || nav.at(-1)?.date !== terms.at(-1).through) {
    throw new Error("Need the reviewed Southern I terms and matched Nasdaq/NAV endpoint");
  }
  const base = continuousReplayRows(terms, protocol, market, nav);
  const releaseCloses = prepareReleaseCloses(market);
  const signals = firstReviewSignals(market, "history").filter(({ date }) => date >= terms[0].from);
  const plans = Object.fromEntries(modes.map((mode) => [mode, configureCapacity(base.rows, protocol, mode)]));
  const uncapped = configureCapacity(base.rows, protocol, "uncapped");
  const lots = [...new Set(LOT_GRID.map(({ lot }) => lot))];
  return { scope: "historical_published_nav_and_announced_terms_not_actual_orders",
    from: terms[0].from, through: terms.at(-1).through, dealingDays: base.rows.length, modeledOrdinaryCents: protocol.ordinaryCents,
    lots: Object.fromEntries(lots.map((lot) => {
      const inputs = Object.fromEntries(Object.entries(plans).map(([mode, rows]) => [`common/${mode}`, { rows,
        cases: stageCases(rows, market, protocol, lot, terms[0].from, false, MARKED_EARLIEST, false, EARLIEST, false, signals) }]));
      const coverage = ({ cases }) => cases.map(({ episode, firstTrigger, entries, stages, mark, status }) =>
        ({ episode, firstTrigger, entries, stages, mark: mark ?? null, status }));
      const reviewed = coverage(inputs["common/announced"]);
      const matchedWindow = (item) => JSON.stringify([item.episode, item.firstTrigger, item.entries, item.stages]);
      if (reviewed.map(matchedWindow).join() !== coverage(inputs["common/constant200"]).map(matchedWindow).join()) {
        throw new Error("Changing capacity cannot change which reviews fund the comparison");
      }
      const report = auditLotOracle(inputs, lot, protocol, PREMIUM_BPS, null, false, true, releaseCloses, null, { includeMixtureInput });
      return [lot, { reviewed, executionAttribution: executionAttribution({ ...plans, uncapped }, reviewed, lot, protocol),
        executionEvidence: report.executionEvidence,
        ...(includeMixtureInput ? { mixtureInput: report.mixtureInput } : {}),
        ...(includeDelayProfileInput && lot === 4000 ? { delayProfileInput: delayProfileInput(inputs, lot, protocol) } : {}),
        scenarios: Object.fromEntries(modes.map((mode) => {
        const key = `common/${mode}`;
        return [mode, { matchedEpisodes: report[key].matchedEpisodes, excluded: report[key].excluded,
          fixed: report.delayHorizon.reports[key], adaptive: report.adaptiveRelease.reports[key], costs: Object.fromEntries(
            Object.entries(report.releaseCosts.byPremium).map(([bps, valuation]) => [bps, valuation.reports[key]]))
        }];
      })) }];
    })) };
}

module.exports = { auditSouthernReviewRelease };
