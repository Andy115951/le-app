const { continuousReplayRows, configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { buildOpeningSignalMap } = require("./nq-onshore-opening-control");
const { fitNikkeiMorningControl } = require("./nq-nikkei-morning-control");
const { cfetsParityFeatures } = require("./nq-cfets-parity-control");
const { attachNasdaqMarketBreadth } = require("./nq-market-breadth-control");

const DAYS = [1, 14, 28];
const EPS = 1e-8, MAX_PATTERNS = 20;
const maskKey = (bits) => bits.map(Number).join("");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function pickWorstScheduleCeiling(lanes, minimumDistinctMonths) {
  if (!lanes.length || lanes.some(({ lots, baseline }) => !(baseline > 0 && Number.isFinite(baseline)) ||
      new Set(lots.map(({ date }) => date)).size !== lots.length)) throw new Error("Need positive baselines and unique dates within each schedule");
  const patterns = new Map();
  for (const [lane, { lots, baseline }] of lanes.entries()) {
    for (const { date, bits, delta } of lots) {
      if (!bits) continue;
      const key = maskKey(bits);
      const cell = patterns.get(key) ?? { key, months: new Set(), dates: new Set(), byLane: lanes.map(() => 0), maxGain: lanes.map(() => 0) };
      cell.months.add(date.slice(0, 7));
      cell.dates.add(date);
      const contribution = 100 * delta / baseline;
      cell.byLane[lane] += contribution;
      cell.maxGain[lane] = Math.max(cell.maxGain[lane], contribution);
      patterns.set(key, cell);
    }
  }
  const eligible = [...patterns.values()].filter(({ months }) => months.size >= minimumDistinctMonths);
  const unconstrained = lanes.map((_, i) => sum(eligible.map(({ byLane }) => Math.max(0, byLane[i]))));
  const shape = { minimumDistinctMonths, uniquePatterns: patterns.size, eligiblePatterns: eligible.length,
    uniquelyCoveredDates: new Set([...patterns.values()].flatMap(({ dates }) => [...dates])).size,
    relaxedSeparateScheduleCeilingPercent: unconstrained };
  if (eligible.length > MAX_PATTERNS) return { ...shape, status: "exact_common_map_unavailable_too_many_patterns" };
  let best = { worstPercent: 0, bySchedulePercent: lanes.map(() => 0), selectedPatterns: [] };
  let robust = { worstPercent: 0, selectedPatterns: [] };
  const zeroes = lanes.map(() => 0);
  const search = (i, totals, largestGain, chosen) => {
    if (i === eligible.length) {
      const worst = Math.min(...totals);
      if (worst > best.worstPercent + EPS) best = { worstPercent: worst, bySchedulePercent: totals, selectedPatterns: chosen };
      const stressed = Math.min(...totals.map((total, j) => total - largestGain[j]));
      if (stressed > robust.worstPercent + EPS) robust = { worstPercent: stressed, selectedPatterns: chosen };
      return;
    }
    const { byLane, maxGain, key } = eligible[i];
    search(i + 1, totals, largestGain, chosen);
    search(i + 1, totals.map((v, j) => v + byLane[j]), largestGain.map((v, j) => Math.max(v, maxGain[j])), [...chosen, key]);
  };
  search(0, zeroes, zeroes, []);
  const selected = new Set(best.selectedPatterns);
  const run = (selection, omitted) => lanes.map(({ lots, score }) => score(lots.map(({ date, bits }) =>
    Number(Boolean(date !== omitted && bits && selection.has(maskKey(bits)))))));
  const stressedQueue = (selection) => {
    const dates = new Set(lanes.flatMap(({ lots }) => lots.flatMap(({ date, bits }) =>
      bits && selection.has(maskKey(bits)) ? [date] : [])));
    return dates.size ? Math.min(...[undefined, ...dates].flatMap((date) => run(selection, date))) : null;
  };
  if (run(selected).some((v, i) => Math.abs(v - best.bySchedulePercent[i]) > EPS) ||
      Math.abs((stressedQueue(new Set(robust.selectedPatterns)) ?? 0) - robust.worstPercent) > EPS) {
    throw new Error("Joint pattern ceiling failed shared-queue replay");
  }
  return { ...shape, status: "exact_retrospective_not_a_rule", worstPercent: best.worstPercent,
    bySchedulePercent: best.bySchedulePercent, selectedPatternCount: selected.size, worstAfterDateCancelPercent: stressedQueue(selected),
    directlyOptimizedOneDateCancelCeilingPercent: robust.worstPercent };
}

function compareJpxIncrement(lanes, quoteAt) {
  const quotes = new Map();
  for (const { lots } of lanes) for (const { date, bits } of lots) {
    if (!bits || quotes.has(date)) continue;
    const raw = quoteAt(date);
    if (raw && raw.date !== date) throw new Error("JPX quote must match its modeled dealing date");
    quotes.set(date, Number.isFinite(raw?.unhedged) && Number.isFinite(raw?.yenHedged) ?
      [raw.unhedged <= -1, raw.yenHedged <= -1] : null);
  }
  const aligned = (expand) => lanes.map(({ lots, ...lane }) => ({ ...lane, lots: lots.map((lot) => {
    const extra = quotes.get(lot.date);
    return { ...lot, bits: lot.bits && extra ? (expand ? [...lot.bits, ...extra] : lot.bits) : null };
  }) }));
  const base = aligned(false), expanded = aligned(true);
  return { scope: "same_intersection_of_public_archives_not_cutoff_receipts", testedAdditionalBits: ["jpxUnhedgedDown1", "jpxYenHedgedDown1"],
    coverage: base.map(({ lots }) => ({ funded: lots.length, covered: lots.filter(({ bits }) => bits).length })),
    comparisons: [1, 2].map((months) => ({
      matchedBase: pickWorstScheduleCeiling(base, months), matchedExpanded: pickWorstScheduleCeiling(expanded, months)
    })) };
}

function buildArchiveJointCeiling({ periods, market, nav, protocol, onshore, nikkei, parity, breadth, quoteJpxAt = null }) {
  const { rows, bridgedClosures } = continuousReplayRows(periods, protocol, market, nav);
  const exclude = new Set([...periods.flatMap(({ nasdaqCalendar }) => nasdaqCalendar.closedDates), ...bridgedClosures.map(({ date }) => date)]);
  const closes = market.filter(({ date }) => !exclude.has(date));
  const from = "2026-01-01", through = periods.at(-1).through;
  const sz = buildOpeningSignalMap({ bars: onshore, market: closes, through });
  const jp = fitNikkeiMorningControl(nikkei, closes, through).byDate;
  const features = attachNasdaqMarketBreadth(cfetsParityFeatures(rows, closes, parity), closes, breadth.filter(({ date }) => date <= through));
  const bits = (row) => {
    const a = sz.get(row.date), b = jp.get(row.date);
    if (!a || !b || !row.parityX || !row.broadDown) return null;
    if (a.priorUsCloseDate !== row.priorCloseDate || b.closeDate !== row.priorCloseDate) throw new Error("Archive inputs disagree on the known US close");
    return [row.bucket === "drop", a.gapPercent <= -1, a.residualPercent <= -1, b.asiaGap <= -1, b.residual <= -1,
      row.broadDown[0], row.parityX.sameDayFixing[5] > 0];
  };
  const days = configureCapacity(features, protocol, "announced");
  const lanes = DAYS.map((day) => {
    const lots = fundingDates(days, day).filter(({ scheduledDate, index }) => scheduledDate >= from && days[index + protocol.waitSessions]);
    if (!lots.length) throw new Error("Expected mature monthly funded lots");
    const dates = new Set(lots.map(({ date }) => date));
    const plan = days.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1).map((row, i) =>
      ({ ...row, i, deposit: dates.has(row.date) }));
    const matrix = releaseMatrix(plan, lots.map(() => false), protocol, 1);
    if (matrix.failure) throw new Error("Expected independent settled blocks in the monthly queue");
    const priced = lots.map((row, i) => ({ date: row.date, bits: bits(row), delta: matrix.lots[i].values[1] - matrix.lots[i].values[0] }));
    return { lots: priced, baseline: sum(matrix.lots.map(({ values }) => values[0])), mark: matrix.mark,
      score: (lags) => matrix.score(lags).edgeVsEarliestPercent };
  });
  const schedules = Object.fromEntries(lanes.map(({ lots, score, mark }, i) => [DAYS[i], {
    funded: lots.length, covered: lots.filter(({ bits }) => bits).length, mark,
    arbitraryOneDayOraclePercent: score(lots.map(({ delta }) => Number(delta > EPS))),
    commonArchiveDateOraclePercent: score(lots.map(({ bits, delta }) => Number(Boolean(bits && delta > EPS)))),
    knownNasdaqDropOnCoveredPercent: score(lots.map(({ bits }) => Number(Boolean(bits?.[0]))))
  }]));
  return { scope: "historical_same_coverage_upper_bound_no_cutoff_receipts_no_adoption", from, through, schedules,
    exactSamePatternCeilings: [1, 2].map((months) => pickWorstScheduleCeiling(lanes, months)),
    ...(quoteJpxAt ? { jpxIncrement: compareJpxIncrement(lanes, quoteJpxAt) } : {}) };
}

module.exports = { pickWorstScheduleCeiling, buildArchiveJointCeiling, compareJpxIncrement };
