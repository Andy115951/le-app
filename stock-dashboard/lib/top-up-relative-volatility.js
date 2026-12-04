const { parseFredNdxCsv } = require("./top-up-forward");
const { vxnRankMap } = require("./top-up-vxn-five-day");

const HIGH = 90;
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function parseVixCsv(csv) {
  if (!/^\uFEFF?(?:observation_date|DATE),VIXCLS(?:\r?\n|$)/.test(csv)) throw new Error("Expected FRED VIXCLS CSV");
  return parseFredNdxCsv(csv.replace(/,VIXCLS(?=\r?\n|$)/, ",NASDAQ100"))
    .map(({ date, adjustedClose }) => ({ date, value: adjustedClose }));
}

function relativeVolatilityRanks(rows, market, vxn, vix, through) {
  const nasdaq = new Set(market.map(({ date }) => date));
  const vixByDate = new Map(vix.map(({ date, value }) => [date, value]));
  const common = vxn.filter(({ date }) => nasdaq.has(date) && vixByDate.has(date));
  const ratio = common.map(({ date, value }) => ({ date, value: value / vixByDate.get(date) }));
  const rank = (observations) => vxnRankMap(rows, market, { observations, nonSessionDates: [] }, rows[0].date, through);
  return { raw: rank(common), relative: rank(ratio) };
}

function quarter(date) {
  return date.slice(0, 4) + "-Q" + (Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1);
}

function scoreFixedFrequency(rows, key) {
  const quarters = new Map();
  let signalTotal = 0, waits = 0;
  for (const row of rows) {
    const q = quarter(row.date);
    const bucket = quarters.get(q) ?? { lots: 0, waits: 0, payoff: 0, selectedPayoff: 0 };
    bucket.lots++;
    bucket.payoff += row.payoff;
    if (row[key] >= HIGH) {
      bucket.waits++;
      bucket.selectedPayoff += row.payoff;
      waits++;
      signalTotal += row.payoff;
    }
    quarters.set(q, bucket);
  }
  const cells = [...quarters.values()].map(({ lots, waits, payoff, selectedPayoff }) => {
    const neutral = payoff * waits / lots;
    return { lots, neutral, increment: selectedPayoff - neutral };
  });
  const neutral = cells.reduce((sum, cell) => sum + cell.neutral, 0);
  const increment = signalTotal - neutral;
  return { waits, edgeVsEarliestPercent: rows.length ? signalTotal / rows.length : null,
    quarterMatchedExpectedPercent: rows.length ? neutral / rows.length : null,
    edgeVsQuarterMatchedPoints: rows.length ? increment / rows.length : null,
    worstOmitQuarterPoints: cells.length > 1 ?
      Math.min(...cells.map((cell) => (increment - cell.increment) / (rows.length - cell.lots))) : null };
}

function compareRelativeVolatility(samples, ranks) {
  const valid = (pair) => pair?.length === 2 && pair.every((v) => Number.isFinite(v) && v >= 0 && v <= 100);
  const common = samples.flatMap(({ date, y }) => {
    const raw = ranks.raw.get(date), relative = ranks.relative.get(date);
    return valid(raw) && valid(relative) ? [{ date, payoff: y[1], raw, relative }] : [];
  });
  const compare = (index) => {
    const rows = common.map(({ date, payoff, raw, relative }) => ({ date, payoff, raw: raw[index], relative: relative[index] }));
    const raw = scoreFixedFrequency(rows, "raw"), relative = scoreFixedFrequency(rows, "relative");
    return { raw, relative, changedDecisions: rows.filter((row) => (row.raw >= HIGH) !== (row.relative >= HIGH)).length,
      relativeMinusRawPoints: rows.length ? relative.edgeVsEarliestPercent - raw.edgeVsEarliestPercent : null };
  };
  return { scope: "historical_fixed_relative_volatility_one_day_policy_no_fit",
    highPercentile: HIGH, priceableLots: samples.length, pairedLots: common.length,
    alwaysWaitOneEdgePercent: mean(common.map(({ payoff }) => payoff)), conservativeLag1: compare(0), sensitivityLag0: compare(1) };
}

module.exports = { parseVixCsv, relativeVolatilityRanks, compareRelativeVolatility, HIGH };
