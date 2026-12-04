const { adjustedQqqChart } = require("./qqq-early-review-replay");
const { firstReviewSignals } = require("./top-up-trend-study");
const { scanLocalReviews } = require("./top-up-local-reset-review");
const { selectLocalOnlyRounds } = require("./top-up-review-local-transfer");
const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { auditLotOracle } = require("./top-up-review-stage-lot-oracle");
const { prepareReleaseCloses, ADAPTIVE_RELEASES } = require("./top-up-review-stage-adaptive-release");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { DELAY_HORIZONS } = require("./top-up-review-stage-delay-horizon");
const { delayProfileInput } = require("./top-up-release-delay-profile");
const { qqqCnyDelayProfile } = require("./qqq-review-fx");

const THROUGH = "2026-11-25", CUT = "2015-01-01", EPS = 1e-8;
const EARLIEST = [{ id: "earliest", percent: 0, keepTrace: true }];
const MARKED_EARLIEST = [{ ...MENU[0], id: "fixed:0:0:0:0" }];
const LOT = 4000;

function qqqOpenClose(input, through = THROUGH) {
  const adjusted = adjustedQqqChart(input, through);
  const { open, close } = input.chart.result[0].indicators?.quote?.[0] ?? {};
  if (!Array.isArray(open) || !Array.isArray(close) || open.length !== adjusted.length || close.length !== adjusted.length) {
    throw new Error("Need daily open and close on the same QQQ chart as adjusted close");
  }
  return adjusted.map(({ date, nav }, i) => {
    if (![open[i], close[i]].every((v) => Number.isFinite(v) && v > 0)) throw new Error("Missing QQQ opening or closing quote");
    return { date, open: nav * (open[i] / close[i]), close: nav };
  });
}

function auditQqqReviewFillTransfer({ market, qqq, protocol, includeMixtureInput = false, includeDelayProfileInput = false, fxRates }) {
  const from = qqq[0]?.date;
  const dates = market.filter(({ date }) => date >= from);
  if (dates.length !== qqq.length || dates.some(({ date }, i) => date !== qqq[i].date)) {
    throw new Error("Daily QQQ execution and index signals must use the same verified session dates");
  }
  const earlyMarket = market.filter(({ date }) => date < CUT);
  const { date: earlyEnd } = earlyMarket.at(-1);
  const earlierGlobal = firstReviewSignals(earlyMarket, "history").filter(({ date }) => date >= from);
  const earlierLocal = scanLocalReviews(earlyMarket).filter(({ date }) => date >= from);
  const earlyEpisodes = new Set(earlierGlobal.map(({ episode }) => episode));
  const afterBoundary = firstReviewSignals(market, "history").filter(({ date }) => date >= CUT);
  const later = afterBoundary.filter(({ episode }) => !earlyEpisodes.has(episode));
  const panels = {};
  for (const basis of ["open", "close"]) {
    const priced = qqq.map((row) => ({ date: row.date, nav: row[basis], minOrderCents: 1, headroom: Infinity }));
    const earlyRows = attachShortWaitSignals(priced.filter(({ date }) => date < CUT), earlyMarket);
    const lateRows = attachShortWaitSignals(priced.filter(({ date }) => date >= CUT), market);
    const cases = (rows, known, signals, start) => stageCases(rows, known, protocol, LOT, start, false,
      MARKED_EARLIEST, false, EARLIEST, false, signals);
    const record = cases(earlyRows, earlyMarket, earlierGlobal, from);
    const { matched } = selectLocalOnlyRounds(record, cases(earlyRows, earlyMarket, earlierLocal, from), earlyEnd);
    panels[`common/training-${basis}`] = { rows: earlyRows, cases: [...record, ...matched] };
    panels[`common/holdout-${basis}`] = { rows: lateRows, cases: cases(lateRows, market, later, CUT) };
  }
  const datesFor = ({ cases }) => cases.map(({ episode, entries, mark, status }) => ({ episode, entries, mark: mark ?? null, status }));
  for (const side of ["training", "holdout"]) {
    if (JSON.stringify(datesFor(panels[`common/${side}-open`])) !== JSON.stringify(datesFor(panels[`common/${side}-close`]))) {
      throw new Error("Changing execution price cannot change the episodes, cash dates or marks");
    }
  }
  const report = auditLotOracle(panels, LOT, protocol, 10, null, false, true, prepareReleaseCloses(market), null, { includeMixtureInput });
  const comparisons = (side, basis) => {
    const key = `common/${side}-${basis}`;
    return { reviewed: datesFor(panels[key]), matchedEpisodes: report[key].matchedEpisodes,
      rules: Object.fromEntries([
        ...DELAY_HORIZONS.map((d) => [`wait:${d}`, report.delayHorizon.reports[key].results[d].releaseRule]),
        ...ADAPTIVE_RELEASES.map((id) => [id, report.adaptiveRelease.reports[key][id].outcomes])
      ]) };
  };
  const training = Object.fromEntries(["open", "close"].map((basis) => [basis, comparisons("training", basis)]));
  const holdout = Object.fromEntries(["open", "close"].map((basis) => [basis, comparisons("holdout", basis)]));
  const select = (guarded) => Object.keys(training.close.rules).reduce((best, rule) => {
    const candidates = (guarded ? [training.open, training.close] : [training.close]).map((p) => p.rules[rule][guarded ? 1 : 0]);
    if (candidates.some((row) => row?.status !== "matched")) return best;
    const percent = Math.min(...candidates.map((row) => guarded ? row.oneRoundRestoredPercent : row.percent));
    return percent > best.percent + EPS ? { rule, percent } : best;
  }, { rule: "earliest", percent: 0 });
  return { scope: "historical_disjoint_qqq_execution_price_transfer_not_fund_execution_or_prospective_evidence",
    through: qqq.at(-1).date, matchedSessions: qqq.length, split: CUT, training, holdout,
    laterTriggersExcludedForSharedEpisode: afterBoundary.length - later.length,
    ...(includeMixtureInput ? { mixtureInput: report.mixtureInput } : {}),
    ...(includeDelayProfileInput ? { delayProfileInput: delayProfileInput(panels, LOT, protocol) } : {}),
    ...(fxRates ? { cnyValuation: qqqCnyDelayProfile(panels, LOT, protocol, fxRates) } : {}),
    selectedOnlyOnEarlierData: { closeOnly: select(false), openAndCloseGuarded: select(true) } };
}

module.exports = { qqqOpenClose, auditQqqReviewFillTransfer, THROUGH };
