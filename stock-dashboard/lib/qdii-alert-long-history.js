const { isDate } = require("./drawdown-vxn-study");
const { prepareQdiiNavBasis } = require("./qdii-nav-basis");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { studyQdiiAlertSplit, summarizeAlertSplit } = require("./qdii-alert-split");

const SOUTHERN_FROM = "2024-04-02";
const PRE_COVERAGE_CUT = "2015-01-01";
const EXCLUDED_US_CLOSES = new Set(["2019-04-19"]);
const CAPS = [20000, 2000];
const MODEL = { waitSessions: 22, reservePercent: 50, ordinaryCents: 16000, purchaseFeeBps: 0 };
const monthNumber = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

function prepareAlertProxy({ history, market, from, through }) {
  const { series, audit } = prepareQdiiNavBasis(history);
  if (!isDate(from) || !isDate(through) || !from.endsWith("-01") || from >= through ||
      series[0].date >= from || series.at(-1).date < through || market[0]?.date >= from || !market.length) {
    throw new Error("Require fund inception history, earlier market closes and complete boundary months");
  }
  const closes = market.filter(({ date }) => date <= through && !EXCLUDED_US_CLOSES.has(date));
  const nav = series.filter(({ date }) => date <= through);
  const openDates = new Set(closes.map(({ date }) => date));
  const joint = nav.filter(({ date }) => date >= from && openDates.has(date));
  const rows = attachShortWaitSignals(joint.map((row, i) => ({
    ...row, minOrderCents: 100, deposit: i === 0 || row.date.slice(0, 7) !== joint[i - 1].date.slice(0, 7)
  })), closes);
  const months = rows.filter(({ deposit }) => deposit).map(({ date }) => monthNumber(date));
  if (rows.at(-1)?.date !== through || months.length !== monthNumber(through) - monthNumber(from) + 1 ||
      months.some((month, i) => month !== monthNumber(from) + i)) {
    throw new Error("Require a contiguous set of modeled dealing months and a common closing endpoint");
  }
  return { audit, market: closes, nav, rows };
}

function compareHistory(events) {
  const mode = "hypothetical";
  const paired = events.filter(({ outcomes }) => outcomes[mode].matched && outcomes.uncapped.matched);
  const oracle = (key) => {
    const advantages = paired.map(({ outcomes }) =>
      Math.max(...Object.values(outcomes[key].policies).map(({ relativeEndValuePercent }) => relativeEndValuePercent)));
    const sorted = advantages.toSorted((a, b) => a - b), middle = (sorted.length - 1) / 2;
    return {
      meanBestAvailableEdgePercent: sorted.length ? sorted.reduce((sum, n) => sum + n, 0) / sorted.length : null,
      medianBestAvailableEdgePercent: sorted.length ? (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2 : null,
      roundsWithAnyPositiveEdge: sorted.filter((n) => n > 1e-8).length,
      roundsWithDifferentDepthRelease: paired.filter(({ outcomes }) => {
        const { wait15, wait20 } = outcomes[key].policies;
        return wait15.releaseDate !== wait20.releaseDate;
      }).length
    };
  };
  return { ...summarizeAlertSplit(events, mode), hindsightOnly: { hypothetical: oracle(mode), uncapped: oracle("uncapped") } };
}

function longAlertHistory({ history, market, from = "2011-01-01", through = "2026-11-25" }) {
  const prepared = prepareAlertProxy({ history, market, from, through });
  const periods = {
    priorToSouthern: ({ mark }) => mark < SOUTHERN_FROM,
    prior2015: ({ mark }) => mark < PRE_COVERAGE_CUT,
    from2015UntilSouthern: ({ alert, mark }) => alert >= PRE_COVERAGE_CUT && mark < SOUTHERN_FROM,
    overlappingSouthernEra: ({ alert }) => alert >= SOUTHERN_FROM
  };
  return { scope: "historical_reinvested_rmb_fund_proxy_dealing_dates_and_hypothetical_not_actual_limits",
    fund: "160213", from, through, navAudit: prepared.audit, modeledDealingDays: prepared.rows.length,
    excludedUsCloseDates: [...EXCLUDED_US_CLOSES].filter((date) => date <= through),
    calendar: "price_index_sessions_intersected_with_published_fund_nav",
    periods: { since2015: PRE_COVERAGE_CUT, southernFrom: SOUTHERN_FROM },
    scenarios: CAPS.map((grossCents) => {
      const rows = prepared.rows.map((row) => ({ ...row, grossCents }));
      const { pending, lots } = studyQdiiAlertSplit({ rows, market: prepared.market, nav: prepared.nav, from,
        protocol: MODEL, capacityBasis: "hypothetical" });
      return { grossCents, pending, lots: Object.fromEntries(Object.entries(lots).map(([size, lot]) => [
        size, { ...compareHistory(lot.events), events: lot.events, periods: Object.fromEntries(Object.entries(periods)
          .map(([key, inPeriod]) => [key, compareHistory(lot.events.filter(inPeriod))])) }
      ])) };
    }) };
}

module.exports = { longAlertHistory, prepareAlertProxy };
