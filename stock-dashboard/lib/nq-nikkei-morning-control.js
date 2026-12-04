const { isDate } = require("./drawdown-vxn-study");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { scoreActionControl } = require("./nq-price-only-action-control");

const DAY = 86_400_000, DROP = -1;
const FIT_FROM = "2023-01-01", FIT_THROUGH = "2023-12-31";
const pct = (next, prior) => 100 * Math.log(next / prior);

function readNikkeiDailyCsv(csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "Date of Data,Close,Open,High,Low") throw new Error("Expected Nikkei's daily OHLC header");
  if (lines.at(-1)?.startsWith('"This material is a copyrightable work of Nikkei.')) lines.pop();
  const bars = lines.map((line, i) => {
    const match = /^"(\d{4}\/\d{2}\/\d{2})","(\d+\.\d+)","(\d+\.\d+)","(\d+\.\d+)","(\d+\.\d+)"$/.exec(line);
    if (!match) throw new Error("Invalid Nikkei daily row");
    const date = match[1].replaceAll("/", "-");
    const [close, open, high, low] = match.slice(2).map(Number);
    if (!isDate(date) || (i && lines[i - 1].slice(1, 11) >= match[1]) || ![close, open, high, low].every((x) => x > 0 && Number.isFinite(x)) ||
        low > Math.min(close, open) || high < Math.max(close, open)) throw new Error("Invalid or out-of-order Nikkei daily OHLC");
    return { date, close, open };
  });
  if (bars.length < 2) throw new Error("Need consecutive Nikkei sessions");
  return bars;
}

function nikkeiMorningFeatures(bars, market, through) {
  let last = -1, previousCash, previousBar;
  const rows = [];
  for (const bar of bars) {
    if (bar.date > through) break;
    while (market[last + 1]?.date < bar.date) last++;
    const cash = market[last];
    if (previousCash && cash && (Date.parse(bar.date) - Date.parse(previousBar.date)) <= 7 * DAY) {
      rows.push({ date: bar.date, closeDate: cash.date, asiaGap: pct(bar.open, previousBar.close),
        ndxMove: pct(cash.adjustedClose, previousCash.adjustedClose) });
    }
    previousBar = bar;
    previousCash = cash;
  }
  return rows;
}

function fitNikkeiMorningControl(bars, market, through) {
  const rows = nikkeiMorningFeatures(bars, market, through);
  const training = rows.filter(({ date }) => date >= FIT_FROM && date <= FIT_THROUGH);
  if (training.length < 200) throw new Error("Nikkei control needs at least 200 paired opening observations during 2023");
  const mean = (key) => training.reduce((sum, row) => sum + row[key], 0) / training.length;
  const xCenter = mean("ndxMove"), yCenter = mean("asiaGap");
  const variance = training.reduce((sum, { ndxMove }) => sum + (ndxMove - xCenter) ** 2, 0);
  if (variance < 1e-8) throw new Error("The archived Nasdaq moves cannot identify a Nikkei coefficient");
  const slope = training.reduce((sum, { ndxMove, asiaGap }) => sum + (ndxMove - xCenter) * (asiaGap - yCenter), 0) / variance;
  const intercept = yCenter - slope * xCenter;
  const byDate = new Map(rows.filter(({ date }) => date > FIT_THROUGH).map((row) =>
    [row.date, { ...row, residual: row.asiaGap - intercept - slope * row.ndxMove }]));
  return { byDate, calibration: { from: FIT_FROM, through: FIT_THROUGH, days: training.length, slope, intercept, usesFundNav: false } };
}

function replayNikkeiMorningControl(plan, protocol, study) {
  const funded = plan.filter(({ deposit }) => deposit);
  const matrix = releaseMatrix(plan, funded.map(() => false), protocol, 1);
  if (matrix.failure) return matrix.failure;
  const quotes = funded.map(({ date, priorCloseDate }) => {
    const row = study.byDate.get(date);
    if (row && row.closeDate !== priorCloseDate) throw new Error("Nikkei and fund replay must share the same latest known Nasdaq close");
    return row;
  });
  const covered = quotes.filter(Boolean).length;
  const score = (act) => scoreActionControl(matrix, quotes.map((quote, i) => Number(Boolean(quote && act(quote, funded[i])))));
  const controls = covered ? { fixedOneOnCovered: score(() => true), knownNasdaqDropOnCovered: score((_, { bucket }) => bucket === "drop"),
    nikkeiOpenDrop: score(({ asiaGap }) => asiaGap <= DROP), nikkeiResidualDrop: score(({ residual }) => residual <= DROP) } : null;
  const diagnostics = covered ? Object.fromEntries(["nikkeiOpenDrop", "nikkeiResidualDrop"].map((key) => {
    const { waits, edgeVsEarliestPercent, worstCancelOneWaitPercent } = controls[key];
    // Settled, non-competing lots make uniform assignment at a fixed wait count linear.
    const equalFrequencyExpectedEdgePercent = controls.fixedOneOnCovered.edgeVsEarliestPercent * waits / covered;
    const priceOnly = controls.knownNasdaqDropOnCovered.edgeVsEarliestPercent;
    return [key, { equalFrequencyExpectedEdgePercent, versusEqualFrequencyPoints: edgeVsEarliestPercent - equalFrequencyExpectedEdgePercent,
      versusKnownNasdaqPoints: edgeVsEarliestPercent - priceOnly, worstCancelOneVsKnownNasdaqPoints: worstCancelOneWaitPercent - priceOnly }];
  })) : null;
  return { status: covered ? "historical_open_with_published_schedule_not_local_receipts" : "no_nikkei_coverage",
    lots: funded.length, covered, mark: matrix.mark, principalCents: matrix.principalCents, dropLogPercent: DROP,
    controls, diagnostics };
}

module.exports = { readNikkeiDailyCsv, nikkeiMorningFeatures, fitNikkeiMorningControl, replayNikkeiMorningControl };
