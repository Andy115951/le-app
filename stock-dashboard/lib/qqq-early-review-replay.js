const { firstReviewSignals } = require("./top-up-trend-study");
const { scanLocalReviews } = require("./top-up-local-reset-review");
const { selectLocalOnlyRounds } = require("./top-up-review-local-transfer");
const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { auditLotOracle } = require("./top-up-review-stage-lot-oracle");
const { prepareReleaseCloses } = require("./top-up-review-stage-adaptive-release");
const { attachShortWaitSignals } = require("./top-up-short-wait");

const FROM = "1999-03-10", THROUGH = "2014-12-31";
const EXTRA_CENTS = 4000;
const MARKED_EARLIEST = [{ ...MENU[0], id: "fixed:0:0:0:0" }];
const FILL_EARLIEST = [{ id: "earliest", percent: 0, keepTrace: true }];

function adjustedQqqChart(input, through = THROUGH) {
  const result = input?.chart?.result;
  const row = result?.[0];
  const stamps = row?.timestamp, adjusted = row?.indicators?.adjclose?.[0]?.adjclose;
  if (input?.chart?.error || result?.length !== 1 || row?.meta?.symbol !== "QQQ" ||
      row.meta?.currency !== "USD" || row.meta?.dataGranularity !== "1d" ||
      !Array.isArray(stamps) || !Array.isArray(adjusted) || !stamps.length || adjusted.length !== stamps.length) {
    throw new Error("Need daily USD QQQ adjusted close data");
  }
  const rows = stamps.map((stamp, i) => {
    if (!Number.isSafeInteger(stamp) || (i && stamp <= stamps[i - 1]) || !(Number.isFinite(adjusted[i]) && adjusted[i] > 0)) {
      throw new Error("Every QQQ session needs an ordered timestamp and positive adjusted close");
    }
    return { date: new Date(1000 * stamp).toISOString().slice(0, 10), nav: adjusted[i] };
  });
  if (rows[0].date !== FROM || rows.at(-1).date !== through || rows.some((row, i) => i && row.date <= rows[i - 1].date)) {
    throw new Error(`Use complete QQQ coverage from inception to the fixed ${through.slice(0, 4)} boundary`);
  }
  return rows;
}

function reconcileEarlyNdx(market, emptyHoliday, missingClose, through = THROUGH) {
  const spot = missingClose?.aaData?.[0];
  if (emptyHoliday?.iTotalRecords !== 0 || emptyHoliday?.iTotalDisplayRecords !== 0 ||
      !Array.isArray(emptyHoliday?.aaData) || emptyHoliday.aaData.length !== 0 ||
      missingClose?.iTotalRecords !== 1 || missingClose?.iTotalDisplayRecords !== 1 || missingClose?.aaData?.length !== 1 ||
      spot?.TradeDate !== "2002-01-29T00:00:00" || spot.TimeStamp !== spot.TradeDate ||
      !["", "USD"].includes(spot.Currency) || spot.Value !== 1519.33) {
    throw new Error("The two fixed early Nasdaq EOD exceptions could not be verified");
  }
  if (market[0]?.date !== "1986-01-02" || market.at(-1)?.date !== through ||
      market.some(({ date, adjustedClose }) => date === "2002-01-29" && adjustedClose !== spot.Value)) {
    throw new Error("Use full Nasdaq coverage with no conflict on the verified missing close");
  }
  const rows = market.filter(({ date }) => date !== "2001-01-01" && date !== "2002-01-29");
  return [...rows, { date: "2002-01-29", adjustedClose: spot.Value }].sort((a, b) => a.date.localeCompare(b.date));
}

function auditEarlyQqqReviews({ market, qqq, totalReturn, protocol }) {
  const closeByDate = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const totalByDate = new Map(totalReturn.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const calendar = market.filter(({ date }) => date >= FROM).map(({ date }) => date);
  if (calendar.length !== qqq.length || calendar.some((date, i) => date !== qqq[i].date || !(totalByDate.get(date) > 0))) {
    throw new Error("QQQ, Nasdaq price and total return must cover the same sessions without interpolation");
  }
  const inFundHistory = ({ date }) => date >= FROM;
  const global = firstReviewSignals(market, "history").filter(inFundHistory);
  const local = scanLocalReviews(market).filter(inFundHistory);
  const plans = Object.fromEntries(Object.entries({
    qqqAdjusted: qqq, ndxPrice: qqq.map(({ date }) => ({ date, nav: closeByDate.get(date) })),
    ndxTotal: qqq.map(({ date }) => ({ date, nav: totalByDate.get(date) }))
  }).map(([id, rows]) => [id, attachShortWaitSignals(rows.map((row) => ({ ...row, headroom: Infinity, minOrderCents: 1 })), market)]));
  const simulate = (rows, signals) => stageCases(rows, market, protocol, EXTRA_CENTS, FROM, false,
    MARKED_EARLIEST, false, FILL_EARLIEST, false, signals);
  const panels = Object.fromEntries(Object.entries(plans).flatMap(([id, rows]) => {
    const record = simulate(rows, global);
    const { matched } = selectLocalOnlyRounds(record, simulate(rows, local), THROUGH);
    return [[`common/global-${id}`, { rows, cases: record }], [`common/localOnly-${id}`, { rows, cases: matched }]];
  }));
  const brief = ({ cases }) => cases.map(({ episode, entries, stages, mark, status }) => ({ episode, entries, stages, mark: mark ?? null, status }));
  for (const scope of ["global", "localOnly"]) {
    const reference = JSON.stringify(brief(panels[`common/${scope}-qqqAdjusted`]));
    if (["ndxPrice", "ndxTotal"].some((basis) => JSON.stringify(brief(panels[`common/${scope}-${basis}`])) !== reference)) {
      throw new Error("Repricing cannot change the receipt or mark dates");
    }
  }
  const releaseCloses = prepareReleaseCloses(market);
  const audit = (input) => auditLotOracle(input, EXTRA_CENTS, protocol, 10, null, false, true, releaseCloses);
  const report = audit(panels);
  const perRound = audit(Object.fromEntries(Object.entries(panels).flatMap(([id, { rows, cases }]) =>
    cases.map((row) => [`${id}/${row.episode}`, { rows, cases: [row] }]))));
  const firstWait = ({ results }) => results[1].releaseRule;
  return { scope: "historical_us_exchange_close_sensitivity_not_rmb_fund_execution_or_new_forward_evidence",
    from: FROM, through: THROUGH, matchedSessions: calendar.length,
    scenarios: Object.fromEntries(Object.entries(panels).map(([id, panel]) => [id.slice(7), {
      reviewed: brief(panel), fixed: report.delayHorizon.reports[id], adaptive: report.adaptiveRelease.reports[id],
      evidence: report.executionEvidence.panels[id],
      oneOpeningByRound: Object.fromEntries(panel.cases.map(({ episode }) => [
        episode, firstWait(perRound.delayHorizon.reports[`${id}/${episode}`])
      ]))
    }])) };
}

module.exports = { adjustedQqqChart, reconcileEarlyNdx, auditEarlyQqqReviews, THROUGH };
