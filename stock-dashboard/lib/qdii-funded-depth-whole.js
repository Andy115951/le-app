const { scanDrawdown } = require("./top-up-trend-study");
const { fundingSchedule, scanLocalDrawdownSnapshots } = require("./top-up-local-reset-review");
const { knownAtOpen } = require("./top-up-review-opportunity");
const { qualifying } = require("./qdii-funded-depth-short");
const { priceWindow } = require("./qdii-shallow-alert-ledger");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure } = require("./top-up-joint-friction");
const { worstCommonNavEdge, navBandBreakEvenBps } = require("./top-up-common-nav-band");

const SIZE = 4000, LAG = 2, COST = 10, MARK_OFFSET = 27, WINDOW_MONTHS = 36, TOLERANCE = 1e-8;
const edge = (x, y) => 100 * (x / y - 1);

function plans(rows, marked, allocations, protocol, includeDatedUnits = false, reference = allocations) {
  const positions = (list) => new Map(list.toSorted((a, b) => a.start - b.start).map(({ start, lag }) => [start, lag]));
  const trial = positions(allocations), base = reference === allocations ? trial : positions(reference);
  if (trial.size !== allocations.length || base.size !== allocations.length) return null;
  const first = Math.min(trial.keys().next().value, base.keys().next().value);
  const plan = rows.slice(first, marked + 1).map((row, offset) =>
    ({ ...row, i: first + offset, deposit: base.has(first + offset) }));
  const alternative = trial === base ? plan : plan.map((row) => ({ ...row, deposit: trial.has(row.i) }));
  const earliest = fillTrace(plan, SIZE, protocol), candidate = fillTrace(alternative, SIZE, protocol, [...trial.values()]);
  if ([earliest, candidate].some(({ invested }) => invested !== SIZE * allocations.length)) return null;
  const fills = plan.map(({ date, nav }, i) => ({ date, nav, earliestCents: earliest.amounts[i], candidateCents: candidate.amounts[i] }));
  const { earliestUnits, candidateUnits, movedUnits } = costExposure(fills);
  return { earliestUnits, candidateUnits: candidateUnits - movedUnits * COST / (10000 + COST),
    changedOrderDays: earliest.amounts.filter((amount, i) => amount !== candidate.amounts[i]).length,
    ...(includeDatedUnits ? { datedUnits: fills.map(({ nav, earliestCents: base, candidateCents: trial }) => ({
      earliestUnits: base / nav, candidateUnits: (trial - Math.max(0, trial - base) * COST / (10000 + COST)) / nav
    })) } : {}) };
}

function exactCutoffPatterns(parts) {
  const eligible = parts.filter((part) => part.late);
  if (eligible.length > 20) return null;
  if (!parts.length || parts.some(({ timely, late }) => [timely, ...(late ? [late] : [])].some((row) =>
    ![row?.earliestUnits, row?.candidateUnits].every((units) => Number.isFinite(units) && units > 0)))) {
    throw new Error("Each compared path needs finite positive acquired units");
  }
  const initial = parts.reduce((x, p) => [x[0] + p.timely.earliestUnits, x[1] + p.timely.candidateUnits], [0, 0]);
  const changes = eligible.map(({ timely, late }) => [late.earliestUnits - timely.earliestUnits, late.candidateUnits - timely.candidateUnits]);
  const byExactMisses = Array(eligible.length + 1).fill(null), selected = [];
  function visit(i, base, trial) {
    if (i === eligible.length) {
      const score = edge(trial, base), slot = selected.length;
      if (!byExactMisses[slot] || score < byExactMisses[slot].edgePercent) {
        byExactMisses[slot] = { edgePercent: score, missedNominalDates: selected.slice() };
      }
      return;
    }
    visit(i + 1, base, trial);
    selected.push(eligible[i].nominal);
    visit(i + 1, base + changes[i][0], trial + changes[i][1]);
    selected.pop();
  }
  visit(0, ...initial);
  return { paths: 2 ** eligible.length, byExactMisses, weakest: byExactMisses.reduce((a, b) => b.edgePercent < a.edgePercent ? b : a),
    firstNonpositiveMissCount: (() => {
      const i = byExactMisses.findIndex(({ edgePercent }) => edgePercent <= TOLERANCE);
      return i < 0 ? null : i;
    })() };
}

function prepareLots({ rows, market, protocol, from, peakMode = "history", payday = 28 }) {
  if (protocol.reservePercent !== 50 || !rows.length) throw new Error("Use the fixed half-lot comparison and a dealing book");
  if (!Number.isInteger(payday) || payday < 1 || payday > 28) throw new Error("Use a nominal monthly payday from 1 through 28");
  const funding = fundingSchedule(rows, from, rows.at(-1).date, String(payday).padStart(2, "0"));
  const snapshots = peakMode === "local252Calm22" ? scanLocalDrawdownSnapshots(market) : scanDrawdown(market, "history");
  const { byDay, knownCloses } = knownAtOpen(snapshots, rows.map(({ date }) => date));
  return funding.map(({ nominal, index }, i) => {
    const timely = !!qualifying(knownCloses[index], byDay[index]);
    const episode = timely ? knownCloses[index].episode : null;
    const late = timely && knownCloses[index + 1]?.episode === episode &&
      !!qualifying(knownCloses[index + 1], byDay[index + 1]);
    const features = (snapshot) => {
      if (!snapshot || !snapshot.index) return null;
      const previous = market[snapshot.index - 1].adjustedClose;
      return { depth20: snapshot.depth + TOLERANCE >= 20,
        drop2: market[snapshot.index].adjustedClose <= previous * 0.98 };
    };
    const settlementLimit = i + 1 < funding.length ? funding[i + 1].index - 1 : index + MARK_OFFSET;
    return { nominal, index, episode, wait: timely ? LAG : 0, lateWait: late ? LAG : 0, settlementLimit,
      timelyState: timely ? features(knownCloses[index]) : null, lateState: late ? features(knownCloses[index + 1]) : null };
  });
}

function runLots(rows, mark, lots, protocol, missed = [], skipEpisode = null, includeDatedUnits = false) {
  const hit = new Set(missed);
  return plans(rows, mark, lots.map(({ nominal, index, episode, wait, lateWait }) => {
    const isLate = hit.has(nominal);
    return { start: index + Number(isLate), lag: episode === skipEpisode ? 0 : isLate ? lateWait : wait };
  }), protocol, includeDatedUnits);
}

function replayFundedDepthWhole(options) {
  const { rows, protocol, from } = options;
  const lots = prepareLots(options);
  const planFrom = { from, fundingMonths: lots.length, lotCents: SIZE, allocatedPrincipalCents: SIZE * lots.length,
    mark: null, authorizesChange: false };
  if (!lots.length) return { ...planFrom, status: "no_mature_funding_months" };
  const mark = lots.at(-1).index + MARK_OFFSET;
  const run = (missed) => runLots(rows, mark, lots, protocol, missed);
  const nominal = run();
  const base = { ...planFrom, mark: rows[mark].date, qualifyingMonths: lots.filter(({ wait }) => wait).length };
  if (!nominal) return { ...base, status: "unmatched_principal" };
  const reprice = (start, end, lag) => {
    if (start + lag > end) return null;
    const result = priceWindow(rows, start, end, SIZE, protocol, lag, COST);
    return result && { earliestUnits: result.earliestUnits, candidateUnits: result.earliestUnits * (1 + result.edgePercent / 100) };
  };
  const parts = lots.map(({ nominal, index, wait, lateWait, settlementLimit }) => ({ nominal,
    timely: reprice(index, settlementLimit, wait), late: wait ? reprice(index + 1, settlementLimit, lateWait) : null, wait }));
  const result = { ...base, onTimeWholeSleevePercent: edge(nominal.candidateUnits, nominal.earliestUnits),
    changedOrderDays: nominal.changedOrderDays };
  // Dated fill effects add only if both arms settle every receipt before the next nominal opening.
  if (parts.some(({ timely, wait, late }) => !timely || wait && !late)) return { ...result, status: "cross_receipt_queue_bound_unverified" };
  const stress = exactCutoffPatterns(parts);
  if (!stress) return { ...result, status: "enumeration_limit" };
  for (const row of [stress.byExactMisses[0], stress.weakest]) {
    const actual = run(row.missedNominalDates);
    if (!actual || Math.abs(edge(actual.candidateUnits, actual.earliestUnits) - row.edgePercent) > TOLERANCE) {
      throw new Error("Separated paths must reproduce the whole shared queue on the nominal and weakest paths");
    }
  }
  return { ...result, status: "verified_nonoverlapping_fills", stress };
}

function studyFundedDepthStability(options) {
  const { rows, protocol, from } = options;
  const lots = prepareLots(options);
  const fullMark = lots.length ? lots.at(-1).index + MARK_OFFSET : null;
  const rounds = Map.groupBy(lots.filter(({ episode }) => episode), ({ episode }) => episode);
  const score = (matched) => matched ? edge(matched.candidateUnits, matched.earliestUnits) : null;
  const byOmittedRound = [...rounds].map(([episode, omitted]) => ({ episode, disabledWaits: omitted.length,
    edgePercent: score(runLots(rows, fullMark, lots, protocol, [], episode)) }));
  const windows = [];
  for (let i = 0; i + WINDOW_MONTHS <= lots.length; i++) {
    const selection = lots.slice(i, i + WINDOW_MONTHS), last = selection.at(-1);
    const mark = last.index + MARK_OFFSET;
    const qualified = selection.filter(({ episode }) => episode);
    const onTime = score(runLots(rows, mark, selection, protocol));
    let worstSingleMiss = onTime === null ? null : { edgePercent: onTime, missed: null };
    if (worstSingleMiss) {
      for (const { nominal } of qualified) {
        const late = score(runLots(rows, mark, selection, protocol, [nominal]));
        if (late === null) { worstSingleMiss = null; break; }
        if (late < worstSingleMiss.edgePercent) worstSingleMiss = { edgePercent: late, missed: nominal };
      }
    }
    windows.push({ firstReceipt: selection[0].nominal, lastReceipt: last.nominal, mark: rows[mark].date,
      qualifyingMonths: qualified.length, onTimeEdgePercent: onTime, worstSingleMiss });
  }
  const summarize = (metric) => windows.filter(({ qualifyingMonths }) => qualifyingMonths).reduce((counts, row) => {
    const value = metric(row);
    const bucket = value == null ? "unmatched" : value > TOLERANCE ? "ahead" : value < -TOLERANCE ? "behind" : "tied";
    counts[bucket]++;
    return counts;
  }, { ahead: 0, tied: 0, behind: 0, unmatched: 0 });
  return { from, windowMonths: WINDOW_MONTHS, mark: fullMark === null ? null : rows[fullMark].date,
    fullFundingMonths: lots.length, distinctQualifyingRounds: rounds.size, byOmittedRound,
    rolling: { windows: windows.length, noQualifyingReceipt: windows.filter(({ qualifyingMonths }) => !qualifyingMonths).length,
      unmatchedWithoutQualifying: windows.filter(({ qualifyingMonths, onTimeEdgePercent }) => !qualifyingMonths && onTimeEdgePercent === null).length,
      onTime: summarize((row) => row.onTimeEdgePercent), atMostOneMiss: summarize((row) => row.worstSingleMiss?.edgePercent), rows: windows },
    authorizesChange: false };
}

function studyFundedDepthAccess(options) {
  const { rows, protocol, from } = options;
  const lots = prepareLots(options);
  const base = { from, fundingMonths: lots.length, status: "no_mature_funding_months", authorizesChange: false };
  if (!lots.length) return base;
  const mark = lots.at(-1).index + MARK_OFFSET;
  const timely = runLots(rows, mark, lots, protocol);
  if (!timely) return { ...base, mark: rows[mark].date, status: "unmatched_timely_principal" };
  const onTimePolicyPercent = edge(timely.candidateUnits, timely.earliestUnits);
  const pctDifference = (a, b) => 100 * (a - b) / timely.earliestUnits;
  const cases = lots.map(({ nominal, index, episode }) => {
    const late = runLots(rows, mark, lots, protocol, [nominal]);
    const receipt = { nominal, firstOpening: rows[index].date, nextOpening: rows[index + 1].date, originallyEligible: !!episode };
    if (!late) return { ...receipt, accessPercent: null, policyPercent: null, totalPercent: null };
    // Use one denominator so the change in access plus the effect of the rule equals the total.
    const accessPercent = pctDifference(late.earliestUnits, timely.earliestUnits);
    const policyPercent = pctDifference(late.candidateUnits, late.earliestUnits);
    const totalPercent = pctDifference(late.candidateUnits, timely.earliestUnits);
    return { ...receipt, accessPercent, policyPercent, totalPercent };
  });
  function summarize(scenarios) {
    const matched = scenarios.filter(({ accessPercent }) => accessPercent !== null);
    const extremes = (key) => {
      const byValue = matched.toSorted((a, b) => a[key] - b[key]);
      const pick = (row) => row ? { nominal: row.nominal, percent: row[key] } : null;
      return { weakest: pick(byValue[0]), strongest: pick(byValue.at(-1)) };
    };
    return { scenarios: scenarios.length, matched: matched.length, unmatched: scenarios.length - matched.length,
      lossFromLaterAccess: matched.filter(({ accessPercent }) => accessPercent < -TOLERANCE).length,
      gainFromLaterAccess: matched.filter(({ accessPercent }) => accessPercent > TOLERANCE).length,
      accessLossExceedsAbsoluteOnTimePolicyEffect: matched.filter(({ accessPercent }) =>
        accessPercent < -Math.abs(onTimePolicyPercent) - TOLERANCE).length,
      access: extremes("accessPercent"), combined: extremes("totalPercent") };
  }
  return { ...base, mark: rows[mark].date, status: "matched_timely_principal", onTimePolicyPercent,
    all: summarize(cases), ordinary: summarize(cases.filter(({ originallyEligible }) => !originallyEligible)),
    deepDrawdown: summarize(cases.filter(({ originallyEligible }) => originallyEligible)), cases };
}

function studyFundedDepthCeiling(options) {
  const { rows, protocol, from } = options;
  const lots = prepareLots(options);
  const lags = [0, 1, 2];
  const base = { from, fundingMonths: lots.length, qualifyingMonths: lots.filter(({ wait }) => wait).length,
    lags, authorizesChange: false };
  if (!lots.length) return { ...base, status: "no_mature_funding_months" };
  const mark = lots.at(-1).index + MARK_OFFSET;
  const solveLot = (lot, late) => {
    const start = lot.index + Number(late);
    const choices = (late ? lot.lateWait : lot.wait) ? lags : [0];
    let best = null;
    for (const lag of choices) {
      if (start + lag > lot.settlementLimit) return null;
      const priced = priceWindow(rows, start, lot.settlementLimit, SIZE, protocol, lag, COST);
      if (!priced) return null;
      if (!best || priced.edgePercent > best.edgePercent) best = { ...priced, lag };
    }
    return { ...best, start, nominal: lot.nominal, episode: lot.episode,
      candidateUnits: best.earliestUnits * (1 + best.edgePercent / 100) };
  };
  const timely = lots.map((lot) => solveLot(lot, false)), late = lots.map((lot) => solveLot(lot, true));
  if (timely.some((row) => !row) || late.some((row) => !row)) {
    return { ...base, mark: rows[mark].date, status: "cross_receipt_queue_bound_unverified" };
  }
  const aggregate = (paths) => {
    const earliest = paths.reduce((sum, row) => sum + row.earliestUnits, 0);
    const candidate = paths.reduce((sum, row) => sum + row.candidateUnits, 0);
    const waits = paths.filter(({ lag }) => lag > 0);
    return { edgePercent: edge(candidate, earliest), waits: waits.length };
  };
  const sameQueue = (paths, expected) => {
    const replay = plans(rows, mark, paths, protocol);
    if (!replay || Math.abs(edge(replay.candidateUnits, replay.earliestUnits) - expected.edgePercent) > TOLERANCE) {
      throw new Error("Ceiling must reconcile to the continuous dealing queue");
    }
  };
  const onTime = aggregate(timely);
  sameQueue(timely, onTime);
  const omitPaths = (episode) => timely.map((row) => row.episode === episode ?
    { ...row, lag: 0, candidateUnits: row.earliestUnits } : row);
  const rounds = new Set(timely.filter(({ lag }) => lag > 0).map(({ episode }) => episode));
  const withoutRound = [...rounds].map((episode) => ({ episode, ...aggregate(omitPaths(episode)) }));
  const weakestRound = withoutRound.toSorted((a, b) => a.edgePercent - b.edgePercent)[0] ?? null;
  if (weakestRound) sameQueue(omitPaths(weakestRound.episode), weakestRound);
  const replace = (i) => timely.map((row, j) => i === j ? late[j] : row);
  const exactOneMiss = lots.map(({ nominal }, i) => ({ i, missedNominal: nominal, ...aggregate(replace(i)) }));
  const extreme = exactOneMiss.toSorted((a, b) => a.edgePercent - b.edgePercent);
  const witness = ({ i, ...result }) => { sameQueue(replace(i), result); return result; };
  return { ...base, mark: rows[mark].date, status: "verified_nonoverlapping_fills", onTime, withoutRound,
    strongestSingleMiss: witness(extreme.at(-1)), weakestSingleMiss: witness(extreme[0]),
    exactOneMissPaths: exactOneMiss.length };
}

function studyFundedDepthNavBand(options) {
  const { rows, protocol, from } = options;
  const lots = prepareLots(options);
  const bandsBps = [0, 0.25, 0.5, 1, 2, 5, 10];
  const base = { from, bandsBps, fundingMonths: lots.length, qualifyingMonths: lots.filter(({ wait }) => wait).length, authorizesChange: false };
  if (!lots.length) return { ...base, status: "no_mature_funding_months" };
  const mark = lots.at(-1).index + MARK_OFFSET;
  const evaluate = (missedNominal) => {
    const trace = runLots(rows, mark, lots, protocol, missedNominal ? [missedNominal] : [], null, true);
    if (!trace) return null;
    const worstByBand = bandsBps.map((bps) => worstCommonNavEdge(trace.datedUnits, bps));
    if (Math.abs(worstByBand[0] - edge(trace.candidateUnits, trace.earliestUnits)) > TOLERANCE) {
      throw new Error("Zero valuation perturbation must reproduce the unchanged whole queue");
    }
    return { missedNominal, worstByBand, breakEvenBandBps: navBandBreakEvenBps(trace.datedUnits) };
  };
  const onTime = evaluate(null);
  if (!onTime) return { ...base, mark: rows[mark].date, status: "unmatched_timely_principal" };
  const scenarios = [onTime, ...lots.map(({ nominal }) => evaluate(nominal))];
  const atMostOneMiss = scenarios.every(Boolean) ? bandsBps.map((bandBps, i) => {
    const weakest = scenarios.reduce((a, b) => b.worstByBand[i] < a.worstByBand[i] ? b : a);
    return { bandBps, edgePercent: weakest.worstByBand[i], missedNominal: weakest.missedNominal };
  }) : null;
  return { ...base, mark: rows[mark].date, status: "matched_timely_principal", onTime, atMostOneMiss,
    unmatchedScenarios: scenarios.filter((row) => !row).length };
}

function buildFundedDepthMenus(options, lags = [0, 1, 2]) {
  const { rows, protocol, fundingMonths, markAtEnd = false } = options;
  const lots = prepareLots(options).filter(({ nominal }) => !fundingMonths || fundingMonths.has(nominal.slice(0, 7)));
  if (lags[0] !== 0 || lags.some((lag, i) => !Number.isInteger(lag) || lag < 0 || lag > 10 || (i && lag <= lags[i - 1]))) {
    throw new Error("Use increasing shared opening delays from zero through ten");
  }
  if (!lots.length) return null;
  const mark = markAtEnd ? rows.length - 1 : lots.at(-1).index + MARK_OFFSET;
  const menus = lots.map((lot) => {
    const price = (late) => lags.map((lag) => {
      const start = lot.index + Number(late), wait = (late ? lot.lateWait : lot.wait) ? lag : 0;
      if (start + wait > lot.settlementLimit) return null;
      const result = priceWindow(rows, start, lot.settlementLimit, SIZE, protocol, wait, COST);
      return result ? { base: result.earliestUnits, gain: wait ? result.earliestUnits * result.edgePercent / 100 : 0 } : null;
    });
    return { nominal: lot.nominal, episode: lot.episode, timely: price(false), late: price(true),
      timelyState: lot.timelyState, lateState: lot.lateState,
      firstOpening: rows[lot.index].date, lateOpening: rows[lot.index + 1].date,
      labelReady: rows[Math.max(lot.index + MARK_OFFSET, lot.settlementLimit)].date };
  });
  if (menus.some(({ timely, late }) => [...timely, ...late].some((row) => !row))) return null;
  return { menus, lags, mark: rows[mark].date, replay: ({ selected, choose, missed, omitted }) => {
    const alloc = lots.map(({ nominal, index, wait, lateWait, episode, timelyState, lateState }) => {
      const late = nominal === missed;
      const lag = !(late ? lateWait : wait) || episode === omitted ? 0 :
        choose ? choose(late ? lateState : timelyState, episode) : selected.get(nominal) ?? 0;
      return { start: index + Number(late), lag };
    });
    const trace = plans(rows, mark, alloc, protocol);
    return trace ? edge(trace.candidateUnits, trace.earliestUnits) : null;
  }, replaySignalGaps: ({ gaps, defer, choose }) => {
    const baseline = lots.map(({ index }) => ({ start: index, lag: 0 }));
    const candidate = lots.map(({ nominal, index, episode, wait, lateWait, timelyState, lateState }) => {
      const gap = gaps.has(nominal), late = gap && defer;
      const eligible = late ? lateWait : !gap && wait;
      return { start: index + Number(late), lag: eligible ? choose(late ? lateState : timelyState, episode) : 0 };
    });
    const trace = plans(rows, mark, candidate, protocol, false, baseline);
    return trace ? { edgePercent: edge(trace.candidateUnits, trace.earliestUnits), changedOrderDays: trace.changedOrderDays } : null;
  } };
}

module.exports = { replayFundedDepthWhole, exactCutoffPatterns, studyFundedDepthStability, studyFundedDepthAccess,
  studyFundedDepthCeiling, studyFundedDepthNavBand, buildFundedDepthMenus };
