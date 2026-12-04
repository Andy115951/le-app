const { isDate } = require("./drawdown-vxn-study");
const { compareExecutionShortlist, KNOWN } = require("./top-up-shortlist-comparison");
const { pairedBlockBands } = require("./top-up-paired-block-bands");

const EPS = 1e-8;

function pairedFundCalendars({ reference, other, from, through }) {
  if (!isDate(from) || !isDate(through) || from >= through) throw new Error("Supply exact dated NAV comparison boundaries");
  const within = (rows) => {
    if (!Array.isArray(rows) || rows.some(({ date, nav }, i) =>
      !isDate(date) || !Number.isFinite(nav) || nav <= 0 || (i > 0 && date <= rows[i - 1].date))) {
      throw new Error("Both fund valuations must be positive, unique and sorted");
    }
    return rows.filter(({ date }) => date >= from && date <= through);
  };
  const before = [within(reference), within(other)];
  const calendars = before.map((series) => new Map(series.map(({ date, nav }) => [date, nav])));
  const calendar = [...calendars[0].keys()].filter((date) => calendars[1].has(date));
  if (!calendar.length) throw new Error("No common dated fund valuations");
  return { calendar, unmatchedDates: before.map((series) => series.length - calendar.length),
    rows: calendars.map((one) => calendar.map((date) => ({ date, nav: one.get(date), headroom: Infinity, minOrderCents: 100 }))) };
}

function auditFundNavTransfer({ market, reference, other, from, through }) {
  const { calendar, unmatchedDates, rows } = pairedFundCalendars({ reference, other, from, through });
  const [a, b] = rows.map((series) => compareExecutionShortlist({ market, rows: series, from }));
  const identity = (report) => JSON.stringify(report.complete.map(({ year, mark, months }) => [year, mark, months]));
  if (identity(a) !== identity(b) || a.recent?.mark !== b.recent?.mark || a.recent?.months !== b.recent?.months) {
    throw new Error("Changing NAV must not change which funding months or settlement dates may be scored");
  }
  const relativeSign = (x) => Math.abs(x) > EPS ? Math.sign(x) : 0;
  const byYear = a.complete.map(({ policies }, i) => Object.fromEntries(KNOWN.slice(1).flatMap((key) => [
    ["reference:" + key, policies[key].meanEdgePercent], ["other:" + key, b.complete[i].policies[key].meanEdgePercent]
  ])));
  const contiguous = a.complete.every(({ year }, i) => !i || year === a.complete[i - 1].year + 1);
  const bands = contiguous && byYear.length >= 12 ? [1, 3].map((blockYears) =>
    ({ blockYears, ...pairedBlockBands(byYear, blockYears, Object.keys(byYear[0])) })) : [];
  const reprice = (key) => {
    const first = a.complete.map(({ policies }) => policies[key].meanEdgePercent);
    const second = b.complete.map(({ policies }) => policies[key].meanEdgePercent);
    return { reference: a.summary[key], other: b.summary[key],
      yearsEitherSignChanged: first.filter((value, i) => relativeSign(value) !== relativeSign(second[i])).length,
      recent: a.recent?.policies && b.recent?.policies ?
        { reference: a.recent.policies[key]?.meanEdgePercent ?? null, other: b.recent.policies[key]?.meanEdgePercent ?? null } : null };
  };
  return { scope: "same_ndx_signal_and_joint_nav_proxy_not_verified_fund_availability",
    from: calendar[0], through: calendar.at(-1), requestedThrough: through, modeledCommonDays: calendar.length,
    navDatesExcludedByFund: { reference: unmatchedDates[0], other: unmatchedDates[1] },
    completeFundingYears: a.complete.map(({ year }) => year),
    recent: a.recent ? { months: a.recent.months, mark: a.recent.mark } : null,
    strategies: Object.fromEntries(KNOWN.map((key) => [key, reprice(key)])), bands };
}

module.exports = { auditFundNavTransfer, pairedFundCalendars };
