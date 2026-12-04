const { EPS, mean, group } = require("./qdii-shallow-alert-ledger");
const { priorOnlyFeatures } = require("./qdii-shallow-alert-signals");
const { OFFSETS } = require("./qdii-shallow-alert-arrival");

const primary = (fund) => fund === "southern" ? "announced" : "constant200";
const fractions = Array.from({ length: 101 }, (_, i) => i);
const choose = (score) => fractions.reduce((best, reserve) => {
  const edge = score(reserve);
  return edge > best.edge + EPS ? { reserve, edge } : best;
}, { reserve: 0, edge: 0 });

function joinCases(byFund, size, funds, feature) {
  const lanes = funds.map((fund) => new Map(byFund[fund].lots[size].guardedCases.map((row) => [row.alert, row])));
  return [...lanes[0].keys()].map((alert) => {
    const rows = lanes.map((lane) => lane.get(alert));
    if (rows.some((row) => !row)) return null;
    return { alert, markDate: rows.map(({ markDate }) => markDate).sort().at(-1), features: feature(alert),
      availableDate: rows.every(({ availableDate }) => availableDate) ? rows.map(({ availableDate }) => availableDate).sort().at(-1) : null,
      lanes: Object.fromEntries(funds.map((fund, i) => [fund, rows[i].edges])) };
  }).filter(Boolean).sort((a, b) => a.alert.localeCompare(b.alert));
}

function analyze(rows, includeUncapped) {
  const blocks = group(rows);
  const weight = new Map(blocks.flatMap(({ rows: block }) => block.map(({ alert }) => [alert, 1 / (block.length * blocks.length)])));
  const prepared = rows.map((row) => {
    const surfaces = Object.entries(row.lanes).flatMap(([fund, modes]) =>
      includeUncapped ? [modes[primary(fund)], modes.uncapped] : [modes[primary(fund)]]);
    if (!surfaces.length) throw new Error("Use common matched ledgers on every requested lane");
    const edge = fractions.map((reserve) => Math.min(...surfaces.flatMap((surface) => {
      const path = surface?.[reserve];
      if (!path || path.length !== OFFSETS.length || !path.every(Number.isFinite)) {
        throw new Error("Use common matched ledgers on every requested lane");
      }
      return path;
    })));
    if (Math.abs(edge[0]) > EPS) throw new Error("Earliest must reproduce the comparison baseline");
    return { ...row, edge };
  });
  const score = (members, n) => members.reduce((total, row) => total + row.edge[n] * weight.get(row.alert), 0);
  const bestShared = prepared.length ? choose((n) => score(prepared, n)) : null;
  const oracle = prepared.map(({ alert, edge, features }) => ({ alert, features, ...choose((n) => edge[n]) }));
  const byAlert = new Map(oracle.map((row) => [row.alert, row]));
  const blockContributions = blocks.map(({ rows: block }) => ({ firstAlert: block[0].alert, alerts: block.length,
    edge: mean(block.map(({ alert }) => byAlert.get(alert).edge)) }));
  const ranked = blockContributions.map(({ edge }) => edge).toSorted((a, b) => b - a);
  const oracleMean = mean(ranked);
  const covered = prepared.filter(({ features }) => features);
  const bucketed = new Map();
  for (const row of covered) {
    const key = `${row.features.rapid ? "rapid" : "other"}:${row.features.highVxn ? "high" : "other"}`;
    if (!bucketed.has(key)) bucketed.set(key, []);
    bucketed.get(key).push(row);
  }
  const bucketChoices = Object.fromEntries([...bucketed].map(([key, members]) =>
    [key, { ...choose((n) => score(members, n)), alerts: members.length }]));
  return { sharedAlerts: rows.length, blocks: blocks.length, missingFeatures: rows.length - covered.length,
    bestFixed: bestShared, oracleByAlert: oracle, oracleByBlock: blockContributions,
    oracleMeanPercent: oracleMean, positiveOracleBlocks: ranked.filter((edge) => edge > EPS).length,
    largestBlockShare: oracleMean > EPS ? ranked[0] / (oracleMean * ranked.length) : null,
    oracleResetBestBlockPercent: ranked.length ? ranked.slice(1).reduce((a, b) => a + b, 0) / ranked.length : null,
    oracleOmitBestBlockPercent: ranked.length > 1 ? mean(ranked.slice(1)) : null,
    bucketChoices,
    observableBucketOraclePercent: covered.length === rows.length && rows.length ?
      Object.values(bucketChoices).reduce((sum, { edge }) => sum + edge, 0) : null };
}

function studyQdiiShallowAlertOpportunity({ studyByFund, market, volatility }) {
  const feature = priorOnlyFeatures(market, volatility);
  return { scope: "historical_coherent_fraction_oracle_not_a_signal", lots: Object.fromEntries(Object.keys(studyByFund.cathay.lots).map((size) => {
    const longer = joinCases(studyByFund, size, ["cathay", "guangfa"], feature);
    const common = joinCases(studyByFund, size, ["cathay", "guangfa", "southern"], feature);
    const evaluate = (rows) => ({ capped: analyze(rows, false), includeUncapped: analyze(rows, true) });
    return [size, { olderFunds: evaluate(longer), southernOverlap: evaluate(common),
      strictlyBeforeSouthernOverlap: common.length ? evaluate(longer.filter(({ availableDate }) => availableDate &&
        availableDate < common[0].alert)) : null }];
  })) };
}

module.exports = { analyze, joinCases, studyQdiiShallowAlertOpportunity };
