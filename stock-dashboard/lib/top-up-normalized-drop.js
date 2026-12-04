const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { fundingDates } = require("./top-up-short-wait");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { fillTrace } = require("./top-up-burst-study");
const { quarterControls } = require("./top-up-normalized-drop-placebo");
const { attachNormalizedDrop, LOOKBACK, MULTIPLE } = require("./top-up-normalized-signal");
const { buildNormalizedWholePortfolio } = require("./top-up-normalized-drop-portfolio");
const { oneDayCeiling, shortSpanCeiling } = require("./top-up-normalized-one-day-ceiling");
const { evaluateFiveDayRegime, trailingDirection } = require("./top-up-five-day-regime");
const { auditVxnShortSpan, vxnRankMap } = require("./top-up-vxn-five-day");

const CAP = 20000, MIN_ORDER = 100;
const CALIBRATION_FROM = "1990-01-01", CALIBRATION_UNTIL = "2015-01-01";
const PAYDAYS = [1, 7, 14, 21, 28];
const BLOCKS = [["2015-01-01", "2020-01-01"], ["2020-01-01", "2025-01-01"]];
const POLICIES = ["fixedOne", "absolute2", "frequencyMatched", "normalizedDrop"];
const mean = (values) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
const relative = (numerator, denominator) => (numerator / denominator - 1) * 100;
const valuePairs = (fn) => Object.fromEntries(POLICIES.map((key) => [key, fn(key)]));

function freezeFrequencyThreshold(lots) {
  const target = lots.filter(({ normalizedDrop }) => normalizedDrop).length;
  const negative = lots.map(({ previousReturnPercent }) => previousReturnPercent).filter((r) => r < 0).sort((a, b) => a - b);
  if (!lots.length || negative.length < target) throw new Error("Need a valid earlier calibration sample");
  const cutoff = target > 0 ? negative[target - 1] : null;
  return { cutoff, observations: lots.length, target, actual: cutoff === null ? 0 : negative.filter((r) => r <= cutoff).length };
}

const shouldWait = (policy, row, cutoff) => policy === "fixedOne" ||
  (policy === "absolute2" && row.bucket === "drop") ||
  (policy === "normalizedDrop" && row.normalizedDrop) ||
  (policy === "frequencyMatched" && cutoff !== null && row.previousReturnPercent <= cutoff);

function fundedPlan(rows, lots) {
  if (!lots.length) return [];
  const funded = new Set(lots.map(({ index }) => index));
  return rows.slice(lots[0].index, lots.at(-1).end + 1).map((row, i) =>
    ({ ...row, i, deposit: funded.has(row.index), headroom: row.netCapacityCents }));
}

function sharedOutcome(rows, lots, protocol, cutoff, auditTriggers, auditQuarterControls = false, portfolioFrom = null,
  { auditOneDayCeiling = false, auditShortSpanCeiling = false } = {}) {
  if (!lots.length) return null;
  const plan = fundedPlan(rows, lots);
  const simulate = (policy, omit = -1) => fillTrace(plan, protocol.budgetCents, protocol,
    lots.map((row, i) => Number(i !== omit && shouldWait(policy, row, cutoff))));
  const earliest = simulate("earliest");
  const arms = valuePairs(simulate);
  const full = lots.length * protocol.budgetCents;
  const matched = [earliest, ...Object.values(arms)].every(({ invested }) => invested === full);
  const triggerOmissions = auditTriggers ? lots.flatMap((row, i) => {
    if (!shouldWait("normalizedDrop", row, cutoff)) return [];
    const trial = simulate("normalizedDrop", i);
    const comparable = matched && trial.invested === full;
    return [{ date: row.date, edgeVsEarliestPercent: comparable ? relative(trial.markedFundCents, earliest.markedFundCents) : null,
      edgeVsFrequencyMatchedPercent: comparable ? relative(trial.markedFundCents, arms.frequencyMatched.markedFundCents) : null }];
  }) : null;
  const placebo = auditQuarterControls ? quarterControls({ lots,
    active: lots.map((row) => shouldWait("normalizedDrop", row, cutoff)), score: (lags) => {
      const trace = fillTrace(plan, protocol.budgetCents, protocol, lags.map(Number));
      if (!matched || trace.invested !== full) return null;
      let pending = 0;
      const cashDays = plan.reduce((sum, day, i) => {
        if (day.deposit) pending += protocol.budgetCents;
        pending -= trace.amounts[i];
        return sum + pending;
      }, 0);
      return { edgeVsEarliestPercent: relative(trace.markedFundCents, earliest.markedFundCents), cashWeightedDays: cashDays / full };
    } }) : null;
  const portfolio = portfolioFrom && matched ? buildNormalizedWholePortfolio({
    days: rows.slice(0, lots.at(-1).end + 1).filter(({ date }) => date >= portfolioFrom),
    plan, earliest, protocol, grossCap: CAP, candidates: arms
  }) : null;
  const active = () => lots.map((row) => shouldWait("normalizedDrop", row, cutoff));
  return { lots: lots.length, principalCents: full, mark: plan.at(-1).date, matched,
    ...(auditTriggers ? { normalizedTriggerOmissions: triggerOmissions } : {}),
    ...(auditQuarterControls ? { quarterControls: placebo } : {}),
    ...(portfolioFrom ? { wholePortfolio: portfolio } : {}),
    ...(auditOneDayCeiling ? { oneDayCeiling: oneDayCeiling(plan, active(), protocol) } : {}),
    ...(auditShortSpanCeiling ? { shortSpanCeiling: shortSpanCeiling(plan, active(), protocol) } : {}),
    policies: valuePairs((policy) => ({
      edgeVsEarliestPercent: matched ? relative(arms[policy].markedFundCents, earliest.markedFundCents) : null,
      edgeVsFrequencyMatchedPercent: matched ? relative(arms[policy].markedFundCents, arms.frequencyMatched.markedFundCents) : null
    })) };
}

function auditArrivalOffsets(rows, lots, protocol, cutoff, markIndex) {
  const offsets = [0, 1, 2];
  const mature = lots.filter(({ index }) => index + offsets.at(-1) + protocol.waitSessions <= markIndex);
  if (!mature.length) return null;
  const scenarios = offsets.map((offset) => {
    const shifted = mature.map(({ index, scheduledDate }, i) => ({
      ...rows[index + offset], scheduledDate,
      end: i === mature.length - 1 ? markIndex : index + offset + protocol.waitSessions
    }));
    const result = sharedOutcome(rows, shifted, protocol, cutoff, false);
    const triggers = shifted.filter(({ normalizedDrop }) => normalizedDrop).map(({ date, scheduledDate, priorCloseDate }) =>
      ({ date, scheduledDate, priorCloseDate }));
    const normalized = result.policies.normalizedDrop;
    return { offset, matched: result.matched, triggers, ...normalized,
      edgeVsFixedPoints: result.matched ? normalized.edgeVsEarliestPercent - result.policies.fixedOne.edgeVsEarliestPercent : null };
  });
  const matched = scenarios.every((row) => row.matched);
  if (!matched) for (const row of scenarios) {
    row.edgeVsEarliestPercent = row.edgeVsFrequencyMatchedPercent = row.edgeVsFixedPoints = null;
  }
  return { mark: rows[markIndex].date, lots: mature.length, principalCents: mature.length * protocol.budgetCents,
    excludedForCommonMaturity: lots.length - mature.length, matched, scenarios };
}

function buildNormalizedDropStudy({ market, nav, protocol, from, through, auditBlockTriggers = false,
  auditQuarterControls = false, auditWholePortfolio = false, auditFundingOffsets = false,
  auditOneDayCeiling = false, auditShortSpanCeiling = false, auditFiveDayRegime = false, vxn = null }) {
  if (from < CALIBRATION_UNTIL || protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) {
    throw new Error("Start evaluation no earlier than 2015 and keep the half-lot and day-22 mark");
  }
  const options = { market, protocol };
  const calibration = prepareSouthernDealing({ ...options, from: CALIBRATION_FROM, through: "2014-12-31",
    nav: market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const training = attachNormalizedDrop(calibration.rows, market);
  const { rows } = prepareSouthernDealing({ ...options, from, through,
    nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const daily = reserveModeledDca(attachNormalizedDrop(rows, market), protocol.ordinaryCents, CAP, MIN_ORDER);
  const direction = auditFiveDayRegime ? trailingDirection(market) : null;
  const vxnRanks = vxn ? vxnRankMap(daily, market, vxn, from, through) : null;
  const paydays = Object.fromEntries(PAYDAYS.map((day) => {
    const fit = freezeFrequencyThreshold(fundingDates(training, day).filter(({ date }) => date < CALIBRATION_UNTIL));
    const lots = fundingDates(daily, day).flatMap((d) => {
      const end = d.index + protocol.waitSessions;
      if (!daily[end]) return [];
      const plan = daily.slice(d.index, end + 1);
      const first = replaySingleRelease(plan, 0, protocol), later = replaySingleRelease(plan, 1, protocol);
      return [{ ...d, end, mark: daily[end].date,
        fixedEdge: [first, later].every(({ investedCents }) => investedCents === protocol.budgetCents) ?
          relative(later.valueCents, first.valueCents) : null }];
    });
    const describe = (sample) => {
      const matched = sample.filter(({ fixedEdge }) => fixedEdge !== null);
      const value = (d, p) => shouldWait(p, d, fit.cutoff) ? d.fixedEdge : 0;
      return { pairedLots: matched.length, excludedUnmatched: sample.length - matched.length, policies: valuePairs((p) => {
        const activated = matched.filter((d) => shouldWait(p, d, fit.cutoff));
        const sum = activated.reduce((total, d) => total + d.fixedEdge, 0);
        const omitted = activated.map((d) => (sum - d.fixedEdge) / matched.length);
        return { triggers: activated.length, triggerDates: activated.map(({ date }) => date),
          edgeVsEarliestPercent: mean(matched.map((d) => value(d, p))),
          edgeVsFixedPoints: mean(matched.map((d) => value(d, p) - d.fixedEdge)),
          edgeVsFrequencyMatchedPoints: mean(matched.map((d) => value(d, p) - value(d, "frequencyMatched"))),
          omitOneTriggerRangePercent: omitted.length ? [Math.min(...omitted), Math.max(...omitted)] : null };
      }) };
    };
    const blockSamples = BLOCKS.map(([a, b]) => from <= a && through >= b ? lots.filter(({ date, mark }) => date >= a && mark < b) : []);
    const pieces = blockSamples.map((sample, i) => {
      const [a, b] = BLOCKS[i];
      const outcome = sharedOutcome(daily, sample, protocol, fit.cutoff,
        auditBlockTriggers, auditQuarterControls, auditWholePortfolio ? a : null, { auditOneDayCeiling, auditShortSpanCeiling });
      if (outcome && auditFundingOffsets) outcome.fundingOffsets = auditArrivalOffsets(daily, sample, protocol, fit.cutoff,
        daily.findLastIndex(({ date }) => date < b));
      if (outcome && vxnRanks) outcome.vxnShortSpan = auditVxnShortSpan(fundedPlan(daily, sample), vxnRanks, protocol);
      return outcome;
    });
    let fiveDayRegime;
    if (direction) {
      const [training, evaluation] = blockSamples.map((sample) => fundedPlan(daily, sample));
      fiveDayRegime = evaluateFiveDayRegime(training, evaluation, direction, protocol);
    }
    return [day, { calibration: fit, all: describe(lots), before2021: describe(lots.filter(({ mark }) => mark < "2021-01-01")),
      since2021: describe(lots.filter(({ date }) => date >= "2021-01-01")),
      pieces, ...(fiveDayRegime ? { fiveDayRegime } : {}) }];
  }));
  return { scope: "retrospective_preperiod_frequency_fit_no_prospective_promotion", from, through,
    basis: nav ? "southern_i_rmb_nav" : "ndx_close_proxy", volatilitySessions: LOOKBACK, standardDeviationMultiple: MULTIPLE,
    calibrationStart: CALIBRATION_FROM, calibrationEndExclusive: CALIBRATION_UNTIL, paydays };
}

module.exports = { attachNormalizedDrop, freezeFrequencyThreshold, buildNormalizedDropStudy, fundedPlan, sharedOutcome, auditArrivalOffsets };
