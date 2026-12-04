const { isDate } = require("./drawdown-vxn-study");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { scoreActionControl } = require("./nq-price-only-action-control");

const SYMBOL = "159941", DROP = -1;
const DAY = 86_400_000;
const positive = (value) => Number.isFinite(value) && value > 0;
const logChange = (current, previous) => 100 * Math.log(current / previous);

function readSzseOpeningBars(document) {
  const values = document?.data?.picupdata;
  if (document?.data?.code !== SYMBOL || !Array.isArray(values) || values.length < 2) {
    throw new Error("Provide the SZSE daily chart response for 159941");
  }
  return values.map((valuesAtDate, i) => {
    if (!Array.isArray(valuesAtDate)) throw new Error("Invalid SZSE daily OHLC");
    const [date, rawOpen, rawClose, rawLow, rawHigh] = valuesAtDate;
    const decimal = (value) => typeof value === "number" || (typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value));
    const [open, close, low, high] = [rawOpen, rawClose, rawLow, rawHigh].map((value) => decimal(value) ? Number(value) : NaN);
    if (!isDate(date) || i && date <= values[i - 1][0] || ![open, close, low, high].every(positive) ||
        low > Math.min(open, close) || high < Math.max(open, close)) {
      throw new Error("Invalid or unordered SZSE daily OHLC");
    }
    return { date, open, close };
  });
}

function buildOpeningSignalMap({ bars, market, through }) {
  if (!isDate(through) || market.some(({ date }, i) => i && date <= market[i - 1].date)) {
    throw new Error("Use a fixed endpoint and chronological US closing history");
  }
  let index = -1, previous = null;
  const signals = new Map();
  for (const row of bars) {
    if (row.date > through) break;
    while (market[index + 1]?.date < row.date) index++;
    const cash = market[index];
    if (cash && previous?.cash && Date.parse(row.date) - Date.parse(previous.row.date) <= 7 * DAY) {
      const gapPercent = logChange(row.open, previous.row.close);
      const ndxBetweenCutoffsPercent = logChange(cash.adjustedClose, previous.cash.adjustedClose);
      signals.set(row.date, { priorUsCloseDate: cash.date, gapPercent, ndxBetweenCutoffsPercent,
        residualPercent: gapPercent - ndxBetweenCutoffsPercent });
    }
    previous = { row, cash };
  }
  return signals;
}

function replayOnshoreOpeningControl(plan, protocol, signals) {
  const funded = plan.filter(({ deposit }) => deposit);
  const matrix = releaseMatrix(plan, funded.map(() => false), protocol, 1);
  if (matrix.failure) return matrix.failure;
  const available = funded.map(({ date, priorCloseDate }) => {
    const row = signals.get(date);
    if (row && row.priorUsCloseDate !== priorCloseDate) throw new Error("ETF and fund control must use the same known US close");
    return row;
  });
  const covered = available.filter(Boolean).length;
  const score = (fn) => scoreActionControl(matrix, funded.map((row, i) => Number(Boolean(available[i] && fn(row, available[i])))));
  return { status: covered ? "historical_daily_open_diagnostic_only" : "no_daily_open_inputs_for_this_schedule",
    lots: funded.length, mark: matrix.mark, principalCents: matrix.principalCents,
    covered, verifiedPreCutoffQuotes: 0, dropLogPercent: DROP,
    comparisons: covered ? {
      fixedOneOnCoveredDates: score(() => true),
      priorCloseDropOnCoveredDates: score(({ bucket }) => bucket === "drop"),
      localOpenDrop: score((_, { gapPercent }) => gapPercent <= DROP),
      localResidualDrop: score((_, { residualPercent }) => residualPercent <= DROP)
    } : null };
}

module.exports = { readSzseOpeningBars, buildOpeningSignalMap, replayOnshoreOpeningControl };
