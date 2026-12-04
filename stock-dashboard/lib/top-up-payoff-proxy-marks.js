const { isDate } = require("./drawdown-vxn-study");

const DAY = 86_400_000;
const MARK_BUFFER_DAYS = 14, MAX_FX_AGE_DAYS = 4;
const BASES = ["ndx", "xndx", "ndxCny", "xndxCny"];

function buildPayoffProxyMarks({ indexRows, gross, rates }) {
  for (const [series, field] of [[indexRows, "nav"], [gross, "adjustedClose"], [rates, "cnyPerUsd"]]) {
    if (!Array.isArray(series) || !series.length || series.some((row, i) => !isDate(row?.date) ||
      !Number.isFinite(row[field]) || row[field] <= 0 || (i && row.date <= series[i - 1].date))) {
      throw new Error("Payoff proxy needs positive, dated and ascending price, total-return and FX series");
    }
  }
  const byDate = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  let ix = -1;
  return { firstPossibleDate: [indexRows[0].date, gross[0].date, rates[0].date].sort().at(-1),
    rows: indexRows.map((row) => {
      const { date, nav: ndx } = row;
      while (rates[ix + 1]?.date <= date) ix++;
      const rate = rates[ix], xndx = byDate.get(date);
      const fxAgeDays = rate ? (Date.parse(date) - Date.parse(rate.date)) / DAY : Infinity;
      const prices = xndx && fxAgeDays <= MAX_FX_AGE_DAYS
        ? { ndx, xndx, ndxCny: ndx * rate.cnyPerUsd, xndxCny: xndx * rate.cnyPerUsd } : null;
      return { ...row, prices, fxAgeDays: prices ? fxAgeDays : null };
    }) };
}

function bufferedMarkCutoff(trainingThrough, firstTestDate) {
  if (!isDate(trainingThrough) || !isDate(firstTestDate) || trainingThrough >= firstTestDate) {
    throw new Error("Proxy training must precede the first test date");
  }
  const embargo = new Date(Date.parse(firstTestDate) - MARK_BUFFER_DAYS * DAY).toISOString().slice(0, 10);
  return trainingThrough < embargo ? trainingThrough : embargo;
}

module.exports = { buildPayoffProxyMarks, bufferedMarkCutoff, BASES, MARK_BUFFER_DAYS, MAX_FX_AGE_DAYS };
