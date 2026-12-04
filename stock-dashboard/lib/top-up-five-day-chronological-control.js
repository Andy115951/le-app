const { fillTrace } = require("./top-up-burst-study");

const LAGS = [1, 2, 3, 4, 5];
const calYear = (row) => Number(row.date.slice(0, 4));

function settledTraining(months, rows, year) {
  const cutoff = `${year}-01-01`;
  return months.filter(({ start, markIndex }) =>
    start >= `${year - 5}-01-01` && start < cutoff && rows[markIndex + 2]?.date < cutoff);
}

function replay({ rows, deposits, endIndex, budgetCents, protocol, lags }) {
  const first = deposits[0].index, depositIndices = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(first, endIndex + 1).map((row, i) => ({ ...row, i, deposit: depositIndices.has(row.index) }));
  const trace = fillTrace(plan, budgetCents, protocol, lags);
  return { value: trace.markedFundCents, centDays: trace.amounts.reduce((sum, n, i) => sum + n * i, 0),
    matched: trace.invested === deposits.length * budgetCents };
}

function fitFixedDuration(input) {
  const { signalLags, deposits, budgetCents } = input;
  const activeMonths = signalLags.filter(Boolean).length;
  if (activeMonths < 12) return { status: "too_few_training_waits", activeMonths };
  const signal = replay({ ...input, lags: signalLags });
  if (!signal.matched) return { status: "unmatched_training_principal", activeMonths };
  let best = null;
  for (const lag of LAGS) {
    const outcome = replay({ ...input, lags: signalLags.map((n) => n ? lag : 0) });
    if (!outcome.matched) continue;
    const diff = Math.abs(outcome.centDays - signal.centDays);
    if (!best || diff < best.diff) best = { lag, diff };
  }
  return best ? { status: "calibrated_before_year", lag: best.lag, activeMonths,
    trainingFillDistanceDays: best.diff / (deposits.length * budgetCents) } : { status: "unmatched_training_principal", activeMonths };
}

function scoreChronologicalDuration(input, fixedByYear) {
  const { deposits, budgetCents, signalLags } = input;
  const fixedLags = deposits.map((row, i) => signalLags[i] ? fixedByYear.get(calYear(row))?.lag : 0);
  if (fixedLags.some((lag) => lag === undefined)) return { status: "not_calibrated_for_all_active_months" };
  const [base, candidate, fixed] = [deposits.map(() => 0), signalLags, fixedLags].map((lags) => replay({ ...input, lags }));
  if (![base, candidate, fixed].every(({ matched }) => matched)) return { status: "unmatched_principal" };
  const pct = ({ value }) => 100 * (value / base.value - 1);
  const delay = ({ centDays }) => (centDays - base.centDays) / (deposits.length * budgetCents);
  return { status: "priced",
    modelVsEarliestPercent: pct(candidate), fixedVsEarliestPercent: pct(fixed),
    modelVsFixedPoints: pct(candidate) - pct(fixed), modelExtraCashDelayDays: delay(candidate), fixedExtraCashDelayDays: delay(fixed) };
}

module.exports = { settledTraining, fitFixedDuration, scoreChronologicalDuration };
