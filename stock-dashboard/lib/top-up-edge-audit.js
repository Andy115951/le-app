const { buildDualBarrierStudy } = require("./top-up-dual-barrier");
const { buildShortWaitStudy } = require("./top-up-short-wait");
const { pairedBlockBands } = require("./top-up-paired-block-bands");

const POLICIES = ["fixed1", "fixed2", "fixed5", "fixed22", "afterDrop", "afterRise", "dip3", "dual3"];
const MIN_YEARS = 12;
const EPS = 1e-10;
const average = (values) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;
const columns = (fn) => Object.fromEntries(POLICIES.map((key, i) => [key, fn(key, i)]));

function joinLotReplays(short, long) {
  if (short.length !== long.length) throw new Error("Replays do not cover the same funding schedule");
  return short.flatMap((lot, i) => {
    const other = long[i];
    if (lot.from !== other.from || lot.mark !== other.mark ||
        !Number.isFinite(lot.reference?.valueCents) || !Number.isFinite(other.reference?.valueCents) ||
        lot.reference.investedCents !== other.reference.investedCents ||
        Math.abs(lot.reference.valueCents - other.reference.valueCents) > EPS * Math.max(1, lot.reference.valueCents)) {
      throw new Error("The paired replays must agree on the date, valuation and earliest-execution fills");
    }
    if (!lot.comparable || !other.equalDeployment || lot.reference.investedCents <= 0) return [];
    const edges = { ...lot.differences, ...other.edges };
    if (POLICIES.some((key) => !Number.isFinite(edges[key]))) throw new Error("A matched lot must price every policy");
    return [{ from: lot.from, mark: lot.mark, edges }];
  });
}

function completeYearPanel(rows, from, through) {
  const first = Number(from.slice(0, 4)) + (from.slice(5) === "01-01" ? 0 : 1);
  const last = Number(through.slice(0, 4)) - (through.slice(5) === "12-31" ? 0 : 1);
  const complete = [], missingYears = [];
  for (let year = first; year <= last; year++) {
    const slice = rows.filter((row) => row.from.startsWith(`${year}-`));
    const months = new Set(slice.map((row) => row.from.slice(5, 7)));
    if (slice.length !== 12 || months.size !== 12) {
      missingYears.push(year);
    } else {
      complete.push({ year, edges: columns((key) => average(slice.map(({ edges }) => edges[key]))) });
    }
  }
  return { complete, missingYears };
}

function jointBands(years, blockYears, policies = POLICIES) {
  const n = years.length;
  if (n < MIN_YEARS || ![1, 3].includes(blockYears)) throw new Error("Need at least 12 years and a supported block length");
  if (!policies.length || new Set(policies).size !== policies.length ||
      years.some(({ year, edges }, i) => !Number.isInteger(year) || (i > 0 && year !== years[i - 1].year + 1) ||
      policies.some((key) => !Number.isFinite(edges[key])))) throw new Error("Use a contiguous complete annual panel");
  return { blockYears, ...pairedBlockBands(years.map(({ edges }) => edges), blockYears, policies) };
}

function buildTopUpEdgeAudit(options) {
  const long = buildDualBarrierStudy(options), short = buildShortWaitStudy(options);
  const rows = joinLotReplays(short.paydays[1].lots, long.windows);
  const { from, through } = options;
  const { complete, missingYears } = completeYearPanel(rows, from, through);
  const ready = !missingYears.length && complete.length >= MIN_YEARS;
  const bands = ready ? [1, 3].map((length) => jointBands(complete, length)) : [];
  const post2015 = rows.filter(({ from: day }) => day >= "2015-01-01");
  const pooled = columns((key) => average(rows.map(({ edges }) => edges[key])));
  const recent = columns((key) => average(post2015.map(({ edges }) => edges[key])));
  return { version: "top-up-edge-audit-v1", scope: "historical_family_sensitivity_not_forward_validation",
    basis: short.basis, from, through, policies: [...POLICIES], totalPairedLots: rows.length,
    excludedUnmatchedLots: long.windows.length - rows.length, completeYears: complete.map(({ year }) => year), missingYears,
    allLotMeanPercent: pooled, lotsSince2015: post2015.length, meanSince2015Percent: recent,
    status: ready ? "scored" : missingYears.length ? "incomplete_annual_panel" : "insufficient_history",
    bands, positiveLowerBandAtBothLengths: ready ?
      POLICIES.filter((key) => bands.every((band) => band.policies[key].simultaneousBandPercent?.[0] > 0)) : null };
}

module.exports = { buildTopUpEdgeAudit, joinLotReplays, completeYearPanel, jointBands, POLICIES };
