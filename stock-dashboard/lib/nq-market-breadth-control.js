const { isDate } = require("./drawdown-vxn-study");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { scoreActionControl } = require("./nq-price-only-action-control");

const DROP_LEVELS = [2, 1], LAGS = [0, 1];
const EPS = 1e-8;
const mean = (rows) => rows.length ? rows.reduce((sum, row) => sum + row, 0) / rows.length : null;

function readNasdaqMarketBreadth(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/);
  const fields = header.split(",").map((value) => value.replace(/^"|"$/g, ""));
  const keys = ["Date", "N100", "Advances", "Declines", "Unchanged"];
  const indices = keys.map((key) => fields.indexOf(key));
  if (indices.some((i) => i < 0) || new Set(fields).size !== fields.length || !lines.length) throw new Error("Invalid Nasdaq Trader statistics header");
  let previous = "";
  return lines.map((line) => {
    const values = line.split(","), [rawDate, rawIndex, ...counts] = indices.map((i) => values[i]);
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) 0:00:00$/.exec(rawDate);
    const date = match && `${match[3]}-${match[1].padStart(2, "0")}-${match[2].padStart(2, "0")}`;
    const [advances, declines, unchanged] = counts.map(Number), adjustedClose = Number(rawIndex);
    const issues = advances + declines + unchanged;
    const absent = values.length === fields.length && counts.every((item) => item.trim() === "");
    if (values.length !== fields.length || !isDate(date) || date <= previous || !/^\d+\.\d+$/.test(rawIndex) ||
        !(adjustedClose > 0 && Number.isFinite(adjustedClose)) || (!absent && (counts.some((item) => !/^\d+(?:\.0+)?$/.test(item)) ||
        !Number.isSafeInteger(issues) || !issues))) throw new Error("Invalid or out-of-order Nasdaq Trader market statistic");
    previous = date;
    return { date, adjustedClose, counts: absent ? null : { advances, declines, unchanged } };
  });
}

function attachNasdaqMarketBreadth(rows, market, statistics) {
  const byDate = new Map(statistics.map(({ date, counts }) => [date, counts]));
  const index = new Map(market.map(({ date }, i) => [date, i]));
  for (const stat of statistics) {
    const official = market[index.get(stat.date)];
    if (!official || Math.abs(official.adjustedClose - stat.adjustedClose) > 0.005) throw new Error("N100 closes must reconcile before adding breadth");
  }
  return rows.map((row) => {
    const i = index.get(row.priorCloseDate);
    if (!(i >= 1) || market[i].date >= row.date || market[i + 1]?.date < row.date) throw new Error("Use strictly prior Nasdaq sessions");
    const stats = LAGS.map((lag) => byDate.get(market[i - lag].date));
    return { ...row, broadDown: stats.every(Boolean) ? stats.map(({ advances, declines, unchanged }) =>
      declines * 3 >= (advances + declines + unchanged) * 2) : null };
  });
}

function groupByBreadth(windows, lag, level, ceiling = Infinity) {
  const drops = windows.filter(({ prior, complete }) => complete && prior.broadDown &&
    prior.previousReturnPercent <= -level + EPS && prior.previousReturnPercent > -ceiling + EPS);
  const weekOf = ({ prior }) => {
    const date = new Date(prior.date);
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return date.toISOString().slice(0, 10);
  };
  const summary = (rows) => {
    const weeks = [...new Set(rows.map(weekOf))];
    return { alternatives: rows.length, weeks: weeks.length, depthPercent: mean(rows.map(({ prior }) => prior.previousReturnPercent)),
      waitWins: rows.filter(({ edge }) => edge > EPS).length, waitLosses: rows.filter(({ edge }) => edge < -EPS).length,
      waitEdgePercent: mean(rows.map(({ edge }) => edge)), worstOmitOneWeekPercent: weeks.length > 1 ?
        Math.min(...weeks.map((week) => mean(rows.filter((row) => weekOf(row) !== week).map(({ edge }) => edge)))) : null };
  };
  return { allDrops: summary(drops), broad: summary(drops.filter(({ prior }) => prior.broadDown[lag])),
    other: summary(drops.filter(({ prior }) => !prior.broadDown[lag])) };
}

function auditNasdaqBreadthAlternatives(days, protocol, from, through) {
  const windows = days.flatMap((prior, i) => {
    if (prior.date < from || prior.date > through || !days[i + protocol.waitSessions]) return [];
    const block = days.slice(i, i + protocol.waitSessions + 1).map((day) => ({ ...day, netCapacityCents: day.headroom }));
    const early = replaySingleRelease(block, 0, protocol), wait = replaySingleRelease(block, 1, protocol);
    const complete = [early, wait].every(({ investedCents }) => investedCents === protocol.budgetCents);
    return [{ prior, complete, edge: complete ? 100 * (wait.valueCents / early.valueCents - 1) : null }];
  });
  return { alternatives: windows.length, pairedCovered: windows.filter(({ prior, complete }) => complete && prior.broadDown).length,
    byIndexDropPercent: Object.fromEntries(DROP_LEVELS.map((level) => [level, Object.fromEntries(LAGS.map((lag) =>
      [lag, groupByBreadth(windows, lag, level)]))])), oneToUnderTwoPercent: Object.fromEntries(LAGS.map((lag) =>
      [lag, groupByBreadth(windows, lag, 1, 2)])) };
}

function replayNasdaqBreadthControl(plan, protocol) {
  const funded = plan.filter(({ deposit }) => deposit);
  const matrix = releaseMatrix(plan, funded.map(() => false), protocol, 1);
  if (matrix.failure) return matrix.failure;
  const covered = funded.filter(({ broadDown }) => broadDown).length;
  const split = (level) => {
    const eligible = (row) => row.broadDown && row.previousReturnPercent <= -level + EPS;
    const assess = (act) => scoreActionControl(matrix, funded.map((row) => Number(Boolean(eligible(row) && act(row)))));
    const priceOnly = assess(() => true);
    const compare = (predicate) => {
      const result = assess(predicate);
      return { ...result, incrementalVsPriceOnlyPoints: result.edgeVsEarliestPercent - priceOnly.edgeVsEarliestPercent };
    };
    return { priceOnly, lags: Object.fromEntries(LAGS.map((lag) => [lag, {
      broadOnly: compare(({ broadDown }) => broadDown[lag]), otherOnly: compare(({ broadDown }) => !broadDown[lag])
    }])) };
  };
  return { status: covered ? "archive_date_diagnostic_only" : "no_paired_market_breadth", lots: funded.length, covered,
    comparisons: covered ? Object.fromEntries(DROP_LEVELS.map((level) => [level, split(level)])) : null };
}

module.exports = { readNasdaqMarketBreadth, attachNasdaqMarketBreadth, auditNasdaqBreadthAlternatives, replayNasdaqBreadthControl };
