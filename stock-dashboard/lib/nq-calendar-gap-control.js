const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { priorCloseFeatures, fitPayoffs, chooseWait } = require("./top-up-entry-payoff");
const { LAGS, WINDOWS, settledReleaseSamples, scoreActionControl } = require("./nq-price-only-action-control");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const FAMILIES = ["basePrice", "withLastSession", "withCalendarGap"];
const lengthByFamily = { basePrice: 4, withLastSession: 5, withCalendarGap: 7 };

function calendarGapFeatures(rows, market) {
  if (rows.some(({ date }, i) => i && date <= rows[i - 1].date) ||
      market.some(({ date }, i) => i && date <= market[i - 1].date)) {
    throw new Error("Use ordered dealing days and completed Nasdaq closes");
  }
  const priorPrice = priorCloseFeatures(market);
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  return rows.map((row, i) => {
    const at = indices.get(row.priorCloseDate), previous = indices.get(rows[i - 1]?.priorCloseDate);
    if (!i) return { ...row, gapFeature: null };
    if (!Number.isInteger(at) || !Number.isInteger(previous) || previous >= at || market[at].date >= row.date ||
        market[at + 1]?.date < row.date) throw new Error("Calendar gap requires the last known close at consecutive dealing dates");
    const last = 100 * Math.log(market[at].adjustedClose / market[at - 1].adjustedClose);
    const extra = at - previous - 1;
    const beforeLast = 100 * Math.log(market[at - 1].adjustedClose / market[previous].adjustedClose);
    return { ...row, gapFeature: [...priorPrice(row), last, extra, beforeLast], skippedExtraUsCloses: extra };
  });
}

function fitCalendarGapControls({ market, nav, protocol }) {
  const closes = market.filter(({ date }) => date !== "2019-04-19");
  return { closes, vintages: WINDOWS.map(([from, through]) => {
    const { rows } = prepareSouthernDealing({ market: closes, nav, from, through, protocol });
    const training = reserveModeledDca(calendarGapFeatures(attachShortWaitSignals(rows, closes), closes),
      protocol.ordinaryCents, 20000, 100);
    const samples = settledReleaseSamples(training, ({ gapFeature }) => gapFeature, protocol);
    return { from, through, lots: samples.length,
      gapLots: samples.filter(({ x }) => x[5] > 0).length,
      models: Object.fromEntries(FAMILIES.map((key) => [key, fitPayoffs(samples.map((row) =>
        ({ ...row, x: row.x.slice(0, lengthByFamily[key]) })), LAGS)])) };
  }) };
}

function replayCalendarGapControls(plan, protocol, study) {
  const deposits = plan.filter(({ deposit }) => deposit);
  if (!deposits.length || deposits.some(({ gapFeature }) => !gapFeature)) throw new Error("Gap controls need a preceding dealing day for each deposit");
  const matrix = releaseMatrix(plan, deposits.map(() => false), protocol, LAGS.at(-1));
  if (matrix.failure) return matrix.failure;
  return { status: "priced", lots: deposits.length, principalCents: matrix.principalCents, mark: matrix.mark,
    gapLots: deposits.filter(({ skippedExtraUsCloses }) => skippedExtraUsCloses > 0).length,
    vintages: Object.fromEntries(study.vintages.map(({ from, through, lots, gapLots, models }) => {
      if (through >= deposits[0].date) throw new Error("Calendar control training must finish before the first tested deposit");
      const assess = (margin) => {
        const actions = Object.fromEntries(FAMILIES.map((key) => [key, deposits.map(({ gapFeature }) =>
          chooseWait(models[key], gapFeature.slice(0, lengthByFamily[key]), margin, false, LAGS))]));
        actions.gapOnly = deposits.map(({ skippedExtraUsCloses }, i) =>
          skippedExtraUsCloses > 0 ? actions.withCalendarGap[i] : actions.withLastSession[i]);
        const results = Object.fromEntries(Object.entries(actions).map(([key, lags]) => [key, scoreActionControl(matrix, lags)]));
        return { results, calendarVsLastSessionPoints: results.withCalendarGap.edgeVsEarliestPercent - results.withLastSession.edgeVsEarliestPercent,
          calendarChangedDecisions: actions.withCalendarGap.filter((lag, i) => lag !== actions.withLastSession[i]).length,
          calendarChangedDecisionsOnGap: actions.gapOnly.filter((lag, i) => lag !== actions.withLastSession[i]).length };
      };
      return [from + "/" + through, { trainingLots: lots, trainingGapLots: gapLots, zeroMargin: assess(0), tenBps: assess(0.1) }];
    })) };
}

module.exports = { calendarGapFeatures, fitCalendarGapControls, replayCalendarGapControls };
