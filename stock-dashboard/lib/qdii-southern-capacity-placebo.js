const { replaySizing, scheduledPlan, SPLIT, PREMIUM } = require("./qdii-southern-capacity-sizing");
const { exactMatchedWaitPlacebos } = require("./qdii-funded-depth-vxn");

const EPS = 1e-8;
const EARLIEST = {}, HOLD = { percent: 50 }, SIGNAL = { ...HOLD, gated: true };
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const ctrls = { sameCount: () => "", sameYear: ({ nominal }) => nominal.slice(0, 4),
  sameYearAndExposure: ({ nominal, movedCents, addedCashCentDays }) => [nominal.slice(0, 4), movedCents, addedCashCentDays].join(":") };

function compareMatchedPlacement(rows, retained, base, stratum) {
  const selected = new Set(retained), groups = Map.groupBy(rows, stratum);
  const contributions = [];
  let observed = 0, blind = 0, mixedGroups = 0;
  for (const group of groups.values()) {
    const keep = group.filter(({ nominal }) => selected.has(nominal));
    const mean = sum(group.map(({ gain }) => gain)) / group.length;
    mixedGroups += Number(keep.length > 0 && keep.length < group.length);
    observed += sum(keep.map(({ gain }) => gain));
    blind += mean * keep.length;
    for (const { nominal, gain, priorCloseDate } of keep) {
      contributions.push({ nominal, priorCloseDate: priorCloseDate ?? null, gainVsBlindPoints: 100 * (gain - mean) / base });
    }
  }
  const rank = exactMatchedWaitPlacebos(new Map([...groups].map(([key, group]) => [key,
    group.map((r) => ({ nominal: r.nominal, gains: [r.gain] }))])), retained, [base]);
  if (rank.observedWeakestPercent !== undefined && Math.abs(rank.observedWeakestPercent - 100 * observed / base) > EPS) {
    throw new Error("The matched rank and mean must use the same observed placement");
  }
  if (!mixedGroups) return { status: "no_distinct_matched_placement", mixedGroups, gainVsBlindPoints: null, rank };
  return { status: "matched", mixedGroups, gainVsBlindPoints: 100 * (observed - blind) / base, rank, contributions };
}

function reviewBook(plan, funded, protocol) {
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  const anchors = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  return anchors.map((start, j) => {
    const segment = plan.slice(start, anchors[j + 1]);
    const price = (i) => fee * segment[i].nav;
    const earliest = replaySizing(segment, funded, protocol, EARLIEST, -1);
    const held = replaySizing(segment, funded, protocol, HOLD, -1);
    const late = replaySizing(segment, funded, protocol, EARLIEST, 0);
    if ([earliest, held, late].some(({ deployed }) => deployed !== funded)) return null;
    const change = held.fills.map((amount, i) => amount - earliest.fills[i]);
    const moved = change.map((n) => Math.max(0, n));
    const movedCents = sum(moved);
    const gain = held.units - earliest.units - sum(moved.map((n, i) => n / price(i))) * PREMIUM / (10000 + PREMIUM);
    return { start, nominal: plan[start].date, priorDrop: plan[start].bucket === "drop", priorCloseDate: plan[start].priorCloseDate,
      base: earliest.units, lateBase: late.units, gain, movedCents, addedCashCentDays: sum(change.map((n, i) => n * i)) };
  });
}

function replayPlacement(plan, funded, protocol, { includeMisses = true } = {}) {
  const book = reviewBook(plan, funded, protocol);
  if (!book.length || book.some((r) => !r)) return { status: "insufficient_settlement_between_funded_lots", scenarios: [] };
  const fee = 1 + protocol.purchaseFeeBps / 10000, principal = book.length * funded;
  const one = (missed) => {
    const base = sum(book.map((row) => row.start === missed ? row.lateBase : row.base));
    const choices = book.filter((r) => r.movedCents > 0 && r.start !== missed);
    const retained = choices.filter(({ priorDrop }) => priorDrop).map(({ nominal }) => nominal);
    const net = 100 * sum(choices.filter(({ priorDrop }) => priorDrop).map(({ gain }) => gain)) / base;
    const exactBase = replaySizing(plan, funded, protocol, EARLIEST, missed), exact = replaySizing(plan, funded, protocol, SIGNAL, missed);
    const premium = sum(exact.fills.map((n, i) => Math.max(0, n - exactBase.fills[i]) / (fee * plan[i].nav))) * PREMIUM / (10000 + PREMIUM);
    if (exact.deployed !== principal || exactBase.deployed !== principal || Math.abs(base - exactBase.units) > EPS ||
        exact.effective !== retained.length || Math.abs(net - 100 * (exact.units - exactBase.units - premium) / base) > EPS) {
      throw new Error("Separated placements must reproduce the shared cutoff-aware queue");
    }
    return { missed: plan[missed]?.date ?? null, waits: retained, eligibleDates: choices.length, signalEdgePercent: net,
      controls: Object.fromEntries(Object.entries(ctrls).map(([name, group]) =>
        [name, compareMatchedPlacement(choices, retained, base, group)])) };
  };
  return { status: "replayed", months: book.length,
    scenarios: [-1, ...(includeMisses ? book.map(({ start }) => start) : [])].map(one) };
}

function summarize(panels, mode) {
  const states = panels.flatMap(({ payday, scenarios }) =>
    scenarios.filter(({ missed }) => mode || missed == null).map((r) => ({ ...r, payday })));
  return Object.fromEntries(Object.keys(ctrls).map((key) => {
    const paired = states.flatMap(({ payday, missed, controls, signalEdgePercent }) =>
      controls[key].status === "matched" ? [{ payday, missed, signalEdgePercent, ...controls[key] }] : []);
    const margins = paired.map(({ gainVsBlindPoints }) => gainVsBlindPoints);
    const count = (predicate) => paired.filter(predicate).length;
    const aggregate = new Map();
    if (key === "sameYearAndExposure") for (const { contributions } of paired) {
      for (const { priorCloseDate, gainVsBlindPoints } of contributions) {
        if (!priorCloseDate) throw new Error("A dated prior close is required for matched exposure attribution");
        aggregate.set(priorCloseDate, (aggregate.get(priorCloseDate) ?? 0) + gainVsBlindPoints);
      }
    }
    const support = [...aggregate].map(([date, total]) => ({ date, meanPoints: total / margins.length }))
      .sort((a, b) => b.meanPoints - a.meanPoints || a.date.localeCompare(b.date));
    const mean = margins.length ? sum(margins) / margins.length : null;
    const strongest = support[0]?.meanPoints > EPS ? support[0] : null;
    return [key, { scenarios: states.length, informative: paired.length,
      ahead: count(({ gainVsBlindPoints }) => gainVsBlindPoints > EPS),
      behind: count(({ gainVsBlindPoints }) => gainVsBlindPoints < -EPS),
      aboveBlindAndEarliest: count(({ gainVsBlindPoints, signalEdgePercent }) => gainVsBlindPoints > EPS && signalEdgePercent > EPS),
      meanGainVsBlindPoints: mean,
      worstGainVsBlindPoints: margins.length ? Math.min(...margins) : null,
      bestGainVsBlindPoints: margins.length ? Math.max(...margins) : null,
      rankingUnavailable: count(({ rank }) => rank.status === "enumeration_limit"),
      ...(key === "sameYearAndExposure" ? { sourceDateAttribution: { uniquePriorCloses: support.length,
        strongest, meanAfterCancellingItsWaitsPoints: mean == null ? null : mean - (strongest?.meanPoints ?? 0),
        scope: "fixed_original_matching_pools_and_scenario_weights_cancel_one_prior_close" } } : {}) }];
  }));
}

function buildCapacityPlacementStudy({ rows, lots, protocol, minimumTrailingSessions }) {
  const later = rows.filter(({ date }) => date >= SPLIT);
  if (!later.length || !Number.isInteger(minimumTrailingSessions) || minimumTrailingSessions < 2) {
    throw new Error("Use the later matched dealing calendar and common settlement buffer");
  }
  const byLot = Object.fromEntries(lots.map((funded) => {
    const paydays = Array.from({ length: 28 }, (_, i) => {
      const payday = i + 1, plan = scheduledPlan(later, payday, minimumTrailingSessions);
      return { payday, ...replayPlacement(plan, funded, protocol) };
    });
    return [funded, { pricedPaydays: paydays.filter(({ status }) => status === "replayed").length,
      onTime: summarize(paydays, false), atMostOneMiss: summarize(paydays, true), paydays }];
  }));
  return { scope: "historical_same_count_exposure_blind_placements_not_signal_selection_or_inference", authorizesChange: false,
    since: SPLIT, through: later.at(-1).date, premiumBps: PREMIUM, byLot };
}

module.exports = { buildCapacityPlacementStudy, compareMatchedPlacement, replayPlacement };
