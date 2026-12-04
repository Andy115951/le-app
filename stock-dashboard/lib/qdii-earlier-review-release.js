const { firstReviewSignals } = require("./top-up-trend-study");
const { scanLocalReviews } = require("./top-up-local-reset-review");
const { prepareSouthernDealing } = require("./qdii-southern-minimum-study");
const { hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { prepareReleaseCloses } = require("./top-up-review-stage-adaptive-release");
const { auditLotOracle } = require("./top-up-review-stage-lot-oracle");

const FROM = "2011-01-01", THROUGH = "2014-12-31";
const RECEIPT_CONTROL = [{ ...MENU[0], id: "fixed:0:0:0:0" }];
const FILL_CONTROL = [{ id: "earliest", percent: 0, keepTrace: true }];
const LOTS = [4000, 80000];

function auditEarlierReviewRelease({ market, nav, protocol }) {
  if (!nav[0]?.date || nav[0].date > FROM || market[0]?.date !== "1986-01-02" ||
      market.at(-1)?.date !== THROUGH || nav.at(-1)?.date !== THROUGH) {
    throw new Error("Use full Nasdaq history and reconciled fund NAV covering the fixed 2011 to 2014 interval");
  }
  const native = prepareSouthernDealing({ market, nav, from: FROM, through: THROUGH, protocol }).rows;
  const global = firstReviewSignals(market, "history").filter(({ date }) => date >= FROM);
  const allLocal = scanLocalReviews(market).filter(({ date }) => date >= FROM);
  const globalDates = new Set(global.map(({ date }) => date));
  const localOnly = allLocal.filter(({ date }) => !globalDates.has(date));
  const closes = prepareReleaseCloses(market);
  const prices = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const plans = Object.fromEntries(Object.entries({
    constant200: hypotheticalHeadroom(native, protocol), uncapped: native.map((row) => ({ ...row, headroom: Infinity }))
  }).flatMap(([cap, rows]) => ["fundNav", "usdNdx"].map((basis) => [`common/${cap}-${basis}`,
    attachShortWaitSignals(rows.map((row) => ({ ...row, minOrderCents: 100, nav: basis === "fundNav" ? row.nav : prices.get(row.date) })), market)])));
  const grid = LOTS.map((lotCents) => {
    const panels = Object.fromEntries(Object.entries(plans).map(([name, rows]) => [name, { rows,
      cases: stageCases(rows, market, protocol, lotCents, FROM, false, RECEIPT_CONTROL, false, FILL_CONTROL, false, allLocal)
        .filter(({ firstTrigger, reviewIdentity }) => localOnly.some((hit) => hit.date === firstTrigger) &&
          !reviewIdentity.split("|").some((id) => globalDates.has(id.split(":")[1])))
    }]));
    const reviewCalendar = ({ cases }) => JSON.stringify(cases.map(({ reviewIdentity, entries, mark, status }) =>
      [reviewIdentity, entries, mark, status]));
    for (const cap of ["constant200", "uncapped"]) {
      if (reviewCalendar(panels[`common/${cap}-fundNav`]) !== reviewCalendar(panels[`common/${cap}-usdNdx`])) {
        throw new Error("Valuation must use the same eligible review dates and fixed settlement");
      }
    }
    const report = auditLotOracle(panels, lotCents, protocol, 10, null, false, true, closes);
    return { lotCents, scenarios: Object.fromEntries(Object.entries(panels).map(([name, { cases }]) => [name.slice(7), {
      reviewed: cases.map(({ episode, entries, stages, mark, status }) => ({ episode, entries, stages, mark: mark ?? null, status })),
      fixed: report.delayHorizon.reports[name], adaptive: report.adaptiveRelease.reports[name], execution: report.executionEvidence.panels[name]
    }])) };
  });
  return { scope: "historical_earlier_fund_local_reset_sensitivity_not_new_global_reviews_or_observed_execution",
    from: FROM, through: THROUGH, modeledDays: native.length, global, localOnly, grid };
}

module.exports = { auditEarlierReviewRelease, THROUGH };
