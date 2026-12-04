const { isDate, rankVxn } = require("./drawdown-vxn-study");
const { fundingDates } = require("./top-up-short-wait");
const { priceStressShortLots, groupStress } = require("./top-up-stress-short");

const HIGH = 90, DEPTH = 10, PAYDAYS = [1, 7, 14, 21, 28];
const mean = (values) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;

function annotatePriorVxn(rows, market, observations, { from, through, vxnNonSessionDates = [] }) {
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  const first = market.findIndex(({ date }) => date >= from);
  if (first < 506 || !isDate(from) || !isDate(through) ||
      !Array.isArray(vxnNonSessionDates) || vxnNonSessionDates.some((date) => !isDate(date) || indices.has(date))) {
    throw new Error("Need 506 Nasdaq warmup closes and explicit non-session annotations");
  }
  const warm = market[first - 506].date, excluded = new Set(vxnNonSessionDates);
  const known = new Map();
  for (const { date, value } of observations) {
    if (date < warm || date > through) continue;
    if (!isDate(date) || !Number.isFinite(value) || value <= 0 || known.has(date)) throw new Error("Invalid or duplicate VXN close");
    if (!indices.has(date)) {
      if (!excluded.has(date)) throw new Error("VXN observation does not align with a Nasdaq session: " + date);
      continue;
    }
    known.set(date, value);
  }
  return rows.map((row) => {
    const index = indices.get(row.priorCloseDate);
    if (index === undefined || market[index].date >= row.from) throw new Error("VXN cannot use the modeled dealing day's information");
    const ranks = [1, 0].map((lag) => {
      const observedOn = market[index - lag]?.date, value = known.get(observedOn);
      return value === undefined ? null : rankVxn(market, known, index, { observedOn, value })?.percentile ?? null;
    });
    return { ...row, ranks };
  });
}

function matchedStrata(covered, mode) {
  const strata = new Map();
  for (const row of covered) {
    const key = [row.episode, row.lockedEpisode >= 20 ? "deep20" : "10to20", row.bucket === "drop" ? "drop2" : "other"].join(":");
    const cell = strata.get(key) ?? { episode: row.episode, high: [], other: [] };
    cell[row.ranks[mode] >= HIGH ? "high" : "other"].push(row.edge);
    strata.set(key, cell);
  }
  const pairs = [...strata.values()].filter(({ high, other }) => high.length && other.length);
  const grouped = new Map();
  for (const { episode, high, other } of pairs) {
    const values = grouped.get(episode) ?? [];
    values.push(mean(high) - mean(other));
    grouped.set(episode, values);
  }
  return { pairedStrata: pairs.length, pairedEpisodes: grouped.size, equalEpisodeHighMinusOtherPoints: mean([...grouped.values()].map(mean)) };
}

function summarize(lots) {
  const matched = lots.filter(({ edge }) => edge !== null);
  const drawdown = matched.filter(({ lockedEpisode, episode }) => episode && lockedEpisode >= DEPTH - 1e-8);
  const covered = drawdown.filter(({ ranks }) => ranks.every((v) => v !== null));
  const byLag = (mode) => {
    const high = covered.filter(({ ranks }) => ranks[mode] >= HIGH);
    const other = covered.filter(({ ranks }) => ranks[mode] < HIGH);
    return { high: groupStress(high), other: groupStress(other),
      meanPolicyEdgeAcrossCoveredDrawdownPercent: mean(covered.map((row) => row.ranks[mode] >= HIGH ? row.edge : 0)),
      matchedStrata: matchedStrata(covered, mode) };
  };
  return { matchedLots: matched.length, drawdownLots: drawdown.length, pairedVxnCoverage: covered.length,
    missingEitherLag: drawdown.length - covered.length,
    onlyDrawdown: groupStress(covered), conservativeLag1: byLag(0), sensitivityLag0: byLag(1) };
}

function buildVxnShortStudy(options) {
  const { daily, priced } = priceStressShortLots(options);
  const tagged = annotatePriorVxn(priced, options.market, options.observations, options);
  const reports = (rows) => ({ all: summarize(rows), since2015: summarize(rows.filter(({ from }) => from >= "2015-01-01")) });
  return { version: "top-up-vxn-short-v1", scope: "historical_publication_lag_proxy_not_for_execution",
    basis: options.nav ? "southern_i_rmb_nav" : "ndx_close_proxy", from: options.from, through: options.through,
    minimumDrawdownPercent: DEPTH, highPercentile: HIGH, rankSessions: 504, publicationLags: [1, 0],
    paydays: Object.fromEntries(PAYDAYS.map((day) => [day, reports(fundingDates(daily, day).flatMap(({ index }) => tagged[index] ?? []))])),
    hypotheticalDailyReview: reports(tagged) };
}

module.exports = { buildVxnShortStudy, annotatePriorVxn, matchedStrata };
