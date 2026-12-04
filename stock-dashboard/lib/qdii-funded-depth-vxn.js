const { vxnRankMap } = require("./top-up-vxn-five-day");
const { realizedRankAnnotator } = require("./top-up-review-stage-fill-realized");

const EPS = 1e-8, THRESHOLD = 90;
const MODES = [["conservativeLag1", 0], ["sensitivityLag0", 1]];
const CONTROL_LAG = 2;
const MAX_PLACEBOS = 100_000n;
const OUTAGE_BUDGETS = [0, 1, 2];

function buildPriorRows(openings, market) {
  const dates = [...new Set(openings)].sort();
  const rows = [];
  let last = -1;
  for (const date of dates) {
    while (market[last + 1]?.date < date) last++;
    if (last >= 0) rows.push({ date, priorCloseDate: market[last].date });
  }
  return rows;
}

function buildRanks(openings, market, observations) {
  const rows = buildPriorRows(openings, market);
  if (!rows.length) return new Map();
  const marketDates = new Set(market.map(({ date }) => date));
  return vxnRankMap(rows, market, { observations,
    nonSessionDates: ["2003-08-24", "2021-04-02", "2021-12-24"].filter((date) => !marketDates.has(date)) },
  rows[0].date, rows.at(-1).date);
}

function vxnWaitContrast(groups, nValuations, index, high) {
  const gated = Array(nValuations).fill(0), blind = gated.slice(), price = gated.slice();
  const retained = [];
  const variedEpisodes = [];
  for (const [episode, rows] of groups) {
    const chosen = rows.filter(({ ranks }) => (ranks[index] >= THRESHOLD) === high);
    const ratio = chosen.length / rows.length;
    if (ratio > 0 && ratio < 1) variedEpisodes.push(episode);
    for (const row of rows) for (const [i, gain] of row.gains.entries()) {
      if (!Number.isFinite(gain)) throw new Error("Use verified delayed-fill payoffs");
      price[i] += gain;
      blind[i] += gain * ratio;
    }
    for (const row of chosen) {
      retained.push(row.nominal);
      for (const [i, gain] of row.gains.entries()) gated[i] += gain;
    }
  }
  return { gated, blind, price, retained, variedRounds: variedEpisodes.length, variedEpisodes };
}

function exactMatchedWaitPlacebos(groups, retained, base) {
  const keep = new Set(retained);
  const n = base.length, total = Array(n).fill(0), realized = total.slice(), coverage = [];
  if (!n || base.some((x) => !Number.isFinite(x) || x <= 0) || keep.size !== retained.length) {
    throw new Error("Exact contrasts need distinct retained dates and matched funded units");
  }
  let available = 1n, kept = 0;
  const seen = new Set();
  for (const rows of groups.values()) {
    for (const { nominal, gains } of rows) {
      if (seen.has(nominal) || gains.length !== n || gains.some((value) => !Number.isFinite(value))) {
        throw new Error("Exact controls need unique receipts and finite shared payoffs");
      }
      seen.add(nominal);
    }
    const selected = rows.filter(({ nominal }) => keep.has(nominal));
    const count = selected.length;
    kept += count;
    for (const { gains } of selected) for (let i = 0; i < n; i++) realized[i] += gains[i];
    if (count === rows.length) {
      for (const { gains } of rows) for (let i = 0; i < n; i++) total[i] += gains[i];
    } else if (count) {
      const length = BigInt(rows.length), m = BigInt(Math.min(count, rows.length - count));
      let choices = 1n;
      for (let i = 1n; i <= m; i++) choices = choices * (length - i + 1n) / i;
      available *= choices;
      coverage.push({ rows, count });
    }
  }
  if (kept !== keep.size || [...total, ...realized].some((x) => !Number.isFinite(x))) throw new Error("Unknown wait or unpriced receipt");
  if (available > MAX_PLACEBOS) return { status: "enumeration_limit", plans: available.toString(), variedRounds: coverage.length };
  const normalized = (qs) => qs.map((q, i) => 100 * q / base[i]);
  const observed = normalized(realized), observedWeakest = Math.min(...observed);
  let count = 0, strictlyHigherWeakest = 0, tiedWeakest = 0, strictlyBetterEveryValuation = 0, bestWeakestPercent = -Infinity;
  const visit = (group, values) => {
    if (group === coverage.length) {
      const edges = normalized(values), weakest = Math.min(...edges);
      count++;
      bestWeakestPercent = Math.max(bestWeakestPercent, weakest);
      if (weakest > observedWeakest + EPS) strictlyHigherWeakest++;
      if (Math.abs(weakest - observedWeakest) <= EPS) tiedWeakest++;
      if (edges.every((edge, i) => edge > observed[i] + EPS)) strictlyBetterEveryValuation++;
      return;
    }
    const { rows, count: required } = coverage[group];
    const pick = (start, remaining, sums) => {
      if (!remaining) { visit(group + 1, sums); return; }
      for (let i = start; i <= rows.length - remaining; i++) {
        pick(i + 1, remaining - 1, sums.map((x, j) => x + rows[i].gains[j]));
      }
    };
    pick(0, required, values);
  };
  visit(0, total);
  if (BigInt(count) !== available || !tiedWeakest) throw new Error("Exact control must include the observed placement");
  return { status: count === 1 ? "only_observed_placement" : "enumerated_shared_placements_not_a_significance_test",
    plans: count, variedRounds: coverage.length, observedWeakestPercent: observedWeakest, bestWeakestPercent,
    strictlyHigherWeakest, tiedWeakest, strictlyBetterEveryValuation };
}

function matchedPriceControl(rows, retained, denom, names, lag, includeVolatility, includeExact) {
  const scope = { includesRealizedVolatility: includeVolatility };
  if (rows.some(({ state, realizedRanks }) => typeof state?.depth20 !== "boolean" || typeof state?.drop2 !== "boolean" ||
    includeVolatility && !Number.isFinite(realizedRanks?.[lag]))) return { ...scope, status: "incomplete_price_state" };
  const groups = Map.groupBy(rows, ({ episode, state, realizedRanks }) =>
    [episode, state.depth20, state.drop2, ...(includeVolatility ? [realizedRanks[lag] >= THRESHOLD] : [])].join(":"));
  const keep = new Set(retained), n = names.length, difference = Array(n).fill(0), varied = new Set();
  let mixedStrata = 0;
  for (const group of groups.values()) {
    const selected = group.filter(({ nominal }) => keep.has(nominal));
    if (!selected.length || selected.length === group.length) continue;
    mixedStrata++;
    varied.add(group[0].episode);
    for (let i = 0; i < n; i++) {
      const covered = group.reduce((sum, row) => sum + row.gains[i], 0);
      const actual = selected.reduce((sum, row) => sum + row.gains[i], 0);
      difference[i] += actual - selected.length / group.length * covered;
    }
  }
  let ranking;
  if (includeExact) {
    const { variedRounds: variedStrata, ...exact } = exactMatchedWaitPlacebos(groups, retained, denom);
    ranking = { ...exact, variedStrata };
  }
  return { ...scope, status: "priced", strata: groups.size, mixedStrata, informativeRounds: [...varied],
    deltaVsBlindPoints: mixedStrata ? Object.fromEntries(names.map((name, i) => [name, 100 * difference[i] / denom[i]])) : null,
    ...(ranking ? { ranking } : {}) };
}

function stressVxnPublication(covered, retained, priceEligible, denom, names, lagIndex) {
  const waits = new Set(retained);
  const active = covered.filter(({ nominal }) => waits.has(nominal));
  const bySourceDate = Map.groupBy(active, (row) => row.sourceDates?.[lagIndex]);
  if ([...bySourceDate.keys()].some((date) => typeof date !== "string" || !date) || active.length !== waits.size) {
    throw new Error("An affected wait needs an exact VXN observation date");
  }
  return Object.fromEntries(names.map((name, i) => {
    const baseline = priceEligible.reduce((sum, row) => sum + row.gains[i], 0);
    const gated = active.reduce((sum, row) => sum + row.gains[i], 0);
    if (!Number.isFinite(baseline) || !Number.isFinite(gated) || !(denom[i] > 0)) throw new Error("Use matched priced signal paths");
    // Only the unavailable signal falls back; the baseline remains keyed to executable dealing days.
    const costs = [...bySourceDate].map(([date, rows]) => ({ date, rows, gain: rows.reduce((sum, row) => sum + row.gains[i], 0) }))
      .filter(({ gain }) => gain > 0).sort((a, b) => b.gain - a.gain || a.date.localeCompare(b.date));
    return [name, Object.fromEntries(OUTAGE_BUDGETS.map((budget) => {
      const missing = costs.slice(0, budget);
      const units = gated - missing.reduce((sum, row) => sum + row.gain, 0);
      return [budget, { vsEarliestPercent: 100 * units / denom[i], vsPricePoints: 100 * (units - baseline) / denom[i],
        missingVxnDates: missing.map(({ date }) => date), cancelledWaits: missing.flatMap(({ rows }) => rows.map(({ nominal }) => nominal)) }];
    }))];
  }));
}

function prepareFundedDepthVxn(lanes, market, observations, { intersectEpisodes = false, includeRealized = true } = {}) {
  const names = Object.keys(lanes);
  if (!names.length || names.some((name) => !lanes[name]?.menus?.length)) return { status: "unverified_lanes" };
  const reference = lanes[names[0]].menus;
  if (names.some((name) => !lanes[name].lags.includes(CONTROL_LAG) || lanes[name].menus.length !== reference.length ||
      lanes[name].menus.some((row, i) => row.nominal !== reference[i].nominal || (!intersectEpisodes && row.episode !== reference[i].episode) ||
        !row.firstOpening || !row.lateOpening))) return { status: "unmatched_receipts" };
  const rows = reference.map(({ nominal, episode: firstEpisode }, i) => {
    const inputs = names.map((name) => ({ row: lanes[name].menus[i], lagIndex: lanes[name].lags.indexOf(CONTROL_LAG) }));
    const episodeMismatch = inputs.some(({ row }) => row.episode !== firstEpisode);
    const episode = episodeMismatch ? null : firstEpisode;
    const shared = (open, path, state) => {
      const first = inputs.reduce((a, b) => b.row[open] < a.row[open] ? b : a).row;
      return { open: first[open], state: first[state], eligible: !!episode && inputs.every(({ row }) => row[state]),
        base: inputs.map(({ row }) => row[path][0].base), gains: inputs.map(({ row, lagIndex }) => row[path][lagIndex].gain) };
    };
    return { nominal, episode, episodeMismatch, timely: shared("firstOpening", "timely", "timelyState"),
      late: shared("lateOpening", "late", "lateState") };
  });
  const openings = rows.flatMap(({ timely, late }) => [timely, late]).filter(({ eligible }) => eligible).map(({ open }) => open);
  const ranks = buildRanks(openings, market, observations);
  const prior = buildPriorRows(openings, market);
  const realized = includeRealized ? new Map(realizedRankAnnotator(market)(prior).map(({ date, realizedRanks }) => [date, realizedRanks])) : new Map();
  const marketIndices = new Map(market.map(({ date }, i) => [date, i]));
  const sourceDates = new Map(prior.map(({ date, priorCloseDate }) => {
    const i = marketIndices.get(priorCloseDate);
    return [date, [market[i - 1]?.date, priorCloseDate]];
  }));
  const readCase = (missed, omitted) => {
    const available = rows.map(({ nominal, episode, timely, late }) => ({ nominal, episode, ...(nominal === missed ? late : timely) }));
    const denom = names.map((_, i) => available.reduce((sum, row) => sum + row.base[i], 0));
    if (denom.some((n) => !Number.isFinite(n) || n <= 0)) throw new Error("Use fully settled VXN comparisons");
    const eligible = available.filter((row) => row.eligible && row.episode !== omitted);
    const covered = eligible.map((row) => ({ ...row, ranks: ranks.get(row.open), realizedRanks: realized.get(row.open),
      sourceDates: sourceDates.get(row.open) }))
      .filter((row) => row.ranks?.every(Number.isFinite));
    return { denom, eligible, covered };
  };
  return { names, rows, readCase };
}

function studyFundedDepthVxn(lanes, market, observations, { intersectEpisodes = false, includeExact = true } = {}) {
  const scope = { authorizesChange: false, highPercentile: THRESHOLD, waitOpenings: CONTROL_LAG };
  const { status, names, rows, readCase } = prepareFundedDepthVxn(lanes, market, observations, { intersectEpisodes });
  if (status) return { ...scope, status };
  const last = rows.at(-1).nominal;
  const rounds = [...new Set(rows.map(({ episode }) => episode).filter(Boolean))];
  const scenario = (missed, omitted, includeExact = false) => {
    const { denom, eligible, covered } = readCase(missed, omitted);
    const groups = Map.groupBy(covered, ({ episode }) => episode);
    return { missed, omitted, eligible: eligible.length, covered: covered.length, support: groups.size,
      priceWhenVxnMissing: eligible.map(({ nominal }) => nominal),
      contrasts: Object.fromEntries(MODES.map(([mode, index]) => [mode, Object.fromEntries([true, false].map((high) => {
        const { gated, blind, price, retained, variedRounds, variedEpisodes } = vxnWaitContrast(groups, names.length, index, high);
        return [high ? "highOnly" : "belowHighOnly", { variedRounds, variedEpisodes, retained, priceDates: covered.map(({ nominal }) => nominal),
          ...(includeExact ? { exactSameCount: exactMatchedWaitPlacebos(groups, retained, denom) } : {}),
          matchedPrice: { depthAndDrop: matchedPriceControl(covered, retained, denom, names, 1 - index, false, includeExact),
            withRealized: matchedPriceControl(covered, retained, denom, names, 1 - index, true, includeExact) },
          sourceOutage: stressVxnPublication(covered, retained, eligible, denom, names, index),
          byValuation: Object.fromEntries(names.map((n, i) => [n, { vsEarliestPercent: 100 * gated[i] / denom[i],
            vsPricePoints: 100 * (gated[i] - price[i]) / denom[i], vsSameCountBlindPoints: 100 * (gated[i] - blind[i]) / denom[i] }])) }];
      }))])) };
  };
  const nominal = scenario(null, null, includeExact);
  const cases = [nominal, ...rows.map(({ nominal }) => scenario(nominal, null))];
  const omits = rounds.flatMap((omitted) => [scenario(null, omitted), ...rows.map(({ nominal }) => scenario(nominal, omitted))]);
  const summarize = (panel) => Object.fromEntries(MODES.map(([mode]) => [mode, Object.fromEntries(["highOnly", "belowHighOnly"].map((side) => {
    const fields = ["vsEarliestPercent", "vsPricePoints", "vsSameCountBlindPoints"];
    return [side, Object.fromEntries(fields.map((metric) => {
      const min = panel.flatMap((c) => names.map((valuation) => ({ value: c.contrasts[mode][side].byValuation[valuation][metric],
        valuation, missed: c.missed, omitted: c.omitted, informative: c.contrasts[mode][side].variedRounds > 0 })))
        .reduce((a, b) => b.value < a.value ? b : a);
      return [metric, min];
    }))];
  }))]));
  const oneMiss = summarize(cases), oneMissAndRoundRevert = summarize([...cases, ...omits]);
  const summarizeOutages = (panel) => Object.fromEntries(MODES.map(([mode]) => [mode,
    Object.fromEntries(["highOnly", "belowHighOnly"].map((gate) => [gate, Object.fromEntries(OUTAGE_BUDGETS.map((budget) => {
      const rows = panel.flatMap(({ missed, omitted, contrasts }) => names.map((valuation) => ({ missed, omitted, valuation,
        ...contrasts[mode][gate].sourceOutage[valuation][budget] })));
      return [budget, Object.fromEntries(["vsEarliestPercent", "vsPricePoints"].map((field) => [field,
        rows.reduce((a, b) => b[field] < a[field] ? b : a)]))];
    }))]))]));
  const summarizeMatched = (panel) => Object.fromEntries(MODES.map(([lag]) => [lag,
    Object.fromEntries(["highOnly", "belowHighOnly"].map((gate) => [gate, Object.fromEntries(["depthAndDrop", "withRealized"].map((tag) => {
      const aligned = panel.map((row) => ({ row, result: row.contrasts[lag][gate].matchedPrice[tag] }));
      const priced = aligned.filter(({ result }) => result.status === "priced");
      const informative = priced.filter(({ result }) => result.mixedStrata > 0);
      const edges = informative.flatMap(({ row, result }) => Object.entries(result.deltaVsBlindPoints)
        .map(([valuation, value]) => ({ valuation, value, missed: row.missed, omitted: row.omitted })));
      return [tag, { priced: priced.length, informative: informative.length,
        weakestInformative: edges.reduce((a, b) => !a || b.value < a.value ? b : a, null) }];
    }))]))]));
  const witnesses = (panel) => Object.values(panel).flatMap((bySide) => Object.values(bySide).flatMap(Object.values));
  const onTimeWithRoundReverted = rounds.map((round) => scenario(null, round));
  const verifyCases = new Map([nominal, ...onTimeWithRoundReverted, ...witnesses(oneMiss), ...witnesses(oneMissAndRoundRevert)]
    .map((row) => [[row.missed, row.omitted].join(":"), row]));
  for (const { missed, omitted } of verifyCases.values()) {
    const item = scenario(missed, omitted);
    for (const [mode] of MODES) for (const cut of Object.values(item.contrasts[mode])) for (const name of names) {
      const evaluate = (dates) => lanes[name].replay({ selected: new Map(dates.map((date) => [date, CONTROL_LAG])), missed, omitted });
      const value = evaluate(cut.retained), ungated = evaluate(cut.priceDates);
      const reference = cut.byValuation[name];
      if (!Number.isFinite(value) || !Number.isFinite(ungated) || Math.abs(value - reference.vsEarliestPercent) > EPS ||
          Math.abs(value - ungated - reference.vsPricePoints) > EPS) {
        throw new Error("The VXN-selected waits must reconcile to whole-sleeve buys");
      }
    }
  }
  const sourceOutages = { onTime: summarizeOutages([nominal]), atMostOneMiss: summarizeOutages(cases) };
  for (const panel of Object.values(sourceOutages)) for (const [mode, sides] of Object.entries(panel)) {
    for (const [gate, budgets] of Object.entries(sides)) for (const pair of Object.values(budgets)) for (const witness of Object.values(pair)) {
      const { missed, omitted, valuation, cancelledWaits, vsEarliestPercent, vsPricePoints } = witness;
      const s = scenario(missed, omitted), cancelled = new Set(cancelledWaits);
      const replay = (dates) => lanes[valuation].replay({ selected: new Map(dates.map((date) => [date, CONTROL_LAG])), missed, omitted });
      const result = replay(s.contrasts[mode][gate].retained.filter((date) => !cancelled.has(date)));
      const baseline = replay(s.priceWhenVxnMissing);
      if (!Number.isFinite(result) || !Number.isFinite(baseline) || Math.abs(result - vsEarliestPercent) > EPS ||
          Math.abs(result - baseline - vsPricePoints) > EPS) throw new Error("Source outage bound did not reproduce full settled buys");
    }
  }
  return { ...scope, status: "historical_vxn_publication_buffer_proxy_not_availability_proof", nominalMonths: rows.length,
    ...(intersectEpisodes ? { receiptsWithoutSharedRound: rows.filter(({ episodeMismatch }) => episodeMismatch).length } : {}),
    lastNominal: last, rounds, onTime: nominal, onTimeWithRoundReverted,
    oneMiss: { scenarios: cases.length, weakest: oneMiss, matchedPrice: summarizeMatched(cases) },
    oneMissAndRoundRevert: { scenarios: cases.length + omits.length, weakest: oneMissAndRoundRevert,
      matchedPrice: summarizeMatched([...cases, ...omits]) }, sourceOutages };
}

module.exports = { studyFundedDepthVxn, prepareFundedDepthVxn, vxnWaitContrast, buildRanks, exactMatchedWaitPlacebos,
  matchedPriceControl, stressVxnPublication };
