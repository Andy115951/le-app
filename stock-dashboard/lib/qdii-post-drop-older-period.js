const { isDate } = require("./drawdown-vxn-study");
const { prepareQdiiNavBasis } = require("./qdii-nav-basis");
const { reserveModeledDca } = require("./qdii-southern-minimum-study");
const { buildSouthernPostDropHistory } = require("./qdii-southern-post-drop-history");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const model = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const CAPS = [null, 20000, 2000];
const MINIMUM_CENTS = 100;
const EPS = 1e-8;
const monthNumber = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
const sign = (value) => Math.abs(value) <= EPS ? 0 : Math.sign(value);
const mean = (values) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
const validSeries = (series) => Array.isArray(series) && series.length > 1 && series.every(({ date, adjustedClose }, i) =>
  isDate(date) && Number.isFinite(adjustedClose) && adjustedClose > 0 && (i === 0 || date > series[i - 1].date));

function buildQdiiPostDropOlderPeriod({ market, gross, rawNav, from, through, excludedSessionDates = [] }) {
  const { series: nav, audit } = prepareQdiiNavBasis(rawNav);
  if (!isDate(from) || !from.endsWith("-01") || !isDate(through) || from >= through ||
      !validSeries(market) || !validSeries(gross) || nav[0].date > from) {
    throw new Error("Require a full starting month, ascending positive price and total-return closes, and reconciled fund NAV");
  }
  const navByDate = new Map(nav.map(({ date, nav }) => [date, nav]));
  const grossByDate = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const candidates = market.filter(({ date }) => date >= from && date <= through && navByDate.has(date));
  const exclusions = new Set(excludedSessionDates);
  const missing = candidates.filter(({ date }) => !grossByDate.has(date)).map(({ date }) => date);
  if (exclusions.size !== excludedSessionDates.length || exclusions.size !== missing.length ||
      missing.some((date) => !exclusions.has(date))) {
    throw new Error("Explicitly review any missing total-return dates before pairing: " + missing.join(", "));
  }
  const common = candidates.filter(({ date }) => !exclusions.has(date));
  if (common.at(-1)?.date !== through) throw new Error("Require the exact terminal date on all three series");
  const rows = attachShortWaitSignals(common.map(({ date }, i) =>
    ({ date, deposit: i === 0 || common[i - 1].date.slice(0, 7) !== date.slice(0, 7) })),
  market.filter(({ date }) => !exclusions.has(date)));
  const months = rows.filter(({ deposit }) => deposit).map(({ date }) => monthNumber(date));
  if (!months.length || months.some((month, i) => month !== monthNumber(from) + i)) {
    throw new Error("A month of modeled dealing dates is missing");
  }
  return { scope: "older_period_paired_valuation_hypothetical_capacity_not_forward_validation", from, through,
    calendar: "observed_fund_nav_and_ndx_intersection_not_proof_of_dealing",
    pairedDays: rows.length, excludedSessionDates: [...exclusions].sort(), navAudit: audit,
    budgetCents: model.budgetCents, ordinaryCents: model.ordinaryCents,
    minOrderCents: MINIMUM_CENTS, purchaseFeeBps: model.purchaseFeeBps,
    scenarios: CAPS.map((grossLimitCents) => {
      const queue = reserveModeledDca(rows, model.ordinaryCents, grossLimitCents ?? Infinity, MINIMUM_CENTS)
        .map((row) => ({ ...row, headroom: row.netCapacityCents }));
      const evaluate = (prices) => buildSouthernPostDropHistory({ from, model,
        capacity: queue.map((row) => ({ ...row, nav: prices.get(row.date) })) }).horizons;
      const fund = evaluate(navByDate), index = evaluate(grossByDate);
      return { grossLimitCents, horizons: fund.map((report, i) => {
        const other = index[i];
        const paired = report.windows.map((row, j) => {
          const comparison = other.windows[j];
          if (row.from !== comparison?.from || row.markDate !== comparison.markDate || row.status !== comparison.status ||
              Object.keys(row.outcomes).some((key) =>
                row.outcomes[key].investedCents !== comparison.outcomes[key].investedCents)) {
            throw new Error("Valuation must not change the paired funding, invested principal, or marks");
          }
          return { from: row.from, mark: row.markDate,
            fundVsEarliestPercent: row.edgeVsEarliestPercent, indexVsEarliestPercent: comparison.edgeVsEarliestPercent,
            fundVsFixedPercent: row.edgeVsFixedPercent, indexVsFixedPercent: comparison.edgeVsFixedPercent };
        }).filter(({ fundVsEarliestPercent }) => fundVsEarliestPercent !== null);
        const summarize = (sample) => ({
          count: sample.length,
          fundMeanVsEarliestPercent: mean(sample.map((r) => r.fundVsEarliestPercent)),
          indexMeanVsEarliestPercent: mean(sample.map((r) => r.indexVsEarliestPercent)),
          fundMeanVsFixedPercent: mean(sample.map((r) => r.fundVsFixedPercent)),
          indexMeanVsFixedPercent: mean(sample.map((r) => r.indexVsFixedPercent)),
          fundBeatsBoth: sample.filter((r) => sign(r.fundVsEarliestPercent) > 0 && sign(r.fundVsFixedPercent) > 0).length,
          indexBeatsBoth: sample.filter((r) => sign(r.indexVsEarliestPercent) > 0 && sign(r.indexVsFixedPercent) > 0).length,
          differentSignsVsEarliest: sample.filter((r) => sign(r.fundVsEarliestPercent) !== sign(r.indexVsEarliestPercent)).length
        });
        const disjointStarts = new Set(report.disjointStarts);
        return { months: report.months, uniqueFundingTriggerDates: report.uniqueTriggerDates,
          rolling: summarize(paired), disjoint: summarize(paired.filter((row) => disjointStarts.has(row.from))), windows: paired };
      }) };
    }) };
}

module.exports = { buildQdiiPostDropOlderPeriod };
