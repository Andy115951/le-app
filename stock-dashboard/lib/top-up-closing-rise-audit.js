const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { closingFillTrace } = require("./top-up-closing-fill");
const { weakestCutoffFee } = require("./top-up-cutoff-friction");
const { costExposure } = require("./top-up-joint-friction");

const LOT = 4000, FEE = 10, EPS = 1e-8, MAX_RANK = 100000n;
const total = (numbers) => numbers.reduce((a, b) => a + b, 0);
const net = ({ grossPayoff, movedPayoff }, fee = FEE) => grossPayoff - movedPayoff * fee / (10000 + fee);
const normal = (edge) => Math.abs(edge) < EPS ? 0 : edge;
const relative = (selected, weight) => normal(total(selected) / weight);

function price(plan, earliest, candidate) {
  const basis = costExposure([plan.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: earliest.amounts[i], candidateCents: candidate.amounts[i] }))]);
  return { weight: basis.earliestUnits, grossPayoff: 100 * (basis.candidateUnits - basis.earliestUnits),
    movedPayoff: 100 * basis.movedUnits };
}

function pickCount(n, k) {
  let count = 1n;
  for (let i = 1; i <= k; i++) count = count * BigInt(n - i + 1) / BigInt(i);
  return count;
}

function exactBlindWaits(rows, groupByYear, rank = true) {
  const weight = total(rows.map(({ forced }) => forced.weight));
  const eligible = rows.filter(({ wait }) => wait);
  const groups = new Map();
  for (const row of eligible) {
    const key = (groupByYear ? row.month.slice(0, 4) + ":" : "") + row.wait.cents;
    if (!groups.has(key)) groups.set(key, { payoffs: [], signalCount: 0 });
    const value = groups.get(key);
    value.payoffs.push(net(row.forced));
    value.signalCount += Number(row.signal);
  }
  const active = [...groups.values()].filter(({ signalCount }) => signalCount);
  const assignments = active.reduce((n, { payoffs, signalCount }) => n * pickCount(payoffs.length, signalCount), 1n);
  const signalPayoff = total(eligible.filter(({ signal }) => signal).map(({ forced }) => net(forced)));
  const blindMean = total(active.map(({ payoffs, signalCount }) => signalCount * total(payoffs) / payoffs.length));
  let tiedOrBetter = null;
  if (rank && assignments <= MAX_RANK) {
    tiedOrBetter = 0;
    const visit = (i, carried) => {
      if (i === active.length) {
        tiedOrBetter += Number((carried - signalPayoff) / weight >= -EPS);
        return;
      }
      const { payoffs, signalCount } = active[i];
      if (signalCount === payoffs.length) return visit(i + 1, carried + total(payoffs));
      const pick = (start, left, sum) => {
        if (!left) return visit(i + 1, sum);
        for (let j = start; j <= payoffs.length - left; j++) pick(j + 1, left - 1, sum + payoffs[j]);
      };
      pick(0, signalCount, carried);
    };
    visit(0, 0);
  }
  return { eligibleMonths: eligible.length, assignments: assignments.toString(), tiedOrBetter,
    signalPercent: relative([signalPayoff], weight), meanBlindPercent: relative([blindMean], weight),
    signalVsMeanPoints: relative([signalPayoff - blindMean], weight) };
}

function closingRiseStability(dated) {
  const score = (sample) => {
    if (!sample.length) return null;
    const comparison = exactBlindWaits(sample, true, false);
    return { months: sample.length, waits: sample.filter(({ signal }) => signal).length,
      allTimelyPercent: comparison.signalPercent, vsBlindMeanPoints: comparison.signalVsMeanPoints,
      worstMixedPercent: normal(weakestCutoffFee(sample.map(({ lanes }) => lanes), FEE).edgePercent) };
  };
  const groups = (partition) => {
    const bins = new Map();
    for (const row of dated) {
      const id = partition(row);
      if (!id) continue;
      if (!bins.has(id)) bins.set(id, []);
      bins.get(id).push(row);
    }
    return [...bins].map(([id, members]) => {
      const omitted = new Set(members);
      return { id, only: score(members), without: score(dated.filter((row) => !omitted.has(row))) };
    });
  };
  const calendarBlocks = groups(({ month }) => {
    const start = 1987 + Math.floor((Number(month.slice(0, 4)) - 1987) / 3) * 3;
    return start + "-" + (start + 2);
  });
  return { full: score(dated), calendarBlocks, drawdownEpisodes: groups(({ episode }) => episode),
    knownEpisodeMonths: dated.filter(({ episode }) => episode).length };
}

function auditClosingRise({ rows, receipts = null, includeAccessAudit = false, episodeByClose = null }) {
  receipts ??= actionablePaydaySchedule(rows, rows[0].date, rows.at(-1).date,
    { payday: "01", accessOffset: 1, matchAllPaydays: true });
  if (!receipts.length) throw new Error("No matched month-start lots for the rise rule");
  const dated = receipts.map(({ index, nominal }, i) => {
    const range = rows.slice(index, receipts[i + 1]?.index);
    const traces = (offset, predicate) => closingFillTrace(range.map((row, j) => ({ ...row, deposit: j === offset })), LOT, predicate);
    const early = traces(0, () => false), late = traces(1, () => false);
    const blind = traces(0, () => true), signal = traces(0, (bucket) => bucket === "rise");
    const refreshed = includeAccessAudit ? traces(1, (bucket) => bucket === "rise") : null;
    if (range.length < 2 || [early, late, blind, signal, ...(refreshed ? [refreshed] : [])]
      .some(({ amounts, pending }) => pending || total(amounts) !== LOT)) {
      throw new Error("A month-start tail overlaps the next receipt; independent mixed-cutoff pricing is invalid");
    }
    const sameWait = signal.waits.length === 0 || (signal.waits.length === 1 && signal.waits[0].date === blind.waits[0]?.date &&
      signal.waits[0].cents === blind.waits[0]?.cents && signal.amounts.every((fill, j) => fill === blind.amounts[j]));
    if (!sameWait) throw new Error("The blind control must defer the identical closing fill on a signal month");
    const decisionDate = blind.waits[0]?.date ?? range[early.amounts.findLastIndex(Boolean)]?.date;
    const decision = episodeByClose ? range.find(({ date }) => date === decisionDate) : null;
    if (episodeByClose && !(decision?.priorCloseDate < decision.date && episodeByClose.has(decision.priorCloseDate))) {
      throw new Error("Every stability comparison needs its strictly prior market state");
    }
    return { month: nominal.slice(0, 7), forced: price(range, early, blind), wait: blind.waits[0] ?? null,
      signal: signal.waits.length > 0, lanes: [price(range, early, signal), price(range, late, late)],
      ...(episodeByClose ? { episode: episodeByClose.get(decision.priorCloseDate) } : {}),
      ...(refreshed ? { access: price(range, early, late), refreshed: price(range, late, refreshed),
        lateWait: refreshed.waits[0] ?? null } : {}) };
  });
  const lanes = dated.map(({ lanes }) => lanes);
  const allIndices = receipts.map((_, i) => i);
  const reprice = (missed, cancelled, fee, route = "original") => {
    const late = new Set(missed);
    const starts = new Set(receipts.map(({ index }, i) => index + Number(late.has(i))));
    const timely = route === "accessOnly";
    const timelyStarts = new Set(receipts.map(({ index }) => index));
    const holds = new Set(dated.flatMap(({ signal, wait, lateWait }, i) => {
      if (timely || i === cancelled) return [];
      const selected = late.has(i) ? route === "recheck" && lateWait : signal && wait;
      return selected ? [selected.date] : [];
    }));
    const plan = rows.map((row, i) => ({ ...row, deposit: starts.has(i) }));
    const earliestPlan = timely ? rows.map((row, i) => ({ ...row, deposit: timelyStarts.has(i) })) : plan;
    const base = closingFillTrace(earliestPlan, LOT, () => false);
    const served = closingFillTrace(plan, LOT, (_, __, date) => holds.has(date));
    if (total(base.amounts) !== LOT * dated.length || total(served.amounts) !== LOT * dated.length ||
        base.pending || served.pending || served.waits.length !== holds.size) {
      throw new Error("Mixed-access witnesses must settle through the full queue");
    }
    const combined = price(plan, base, served);
    return net(combined, fee) / combined.weight;
  };
  const report = ({ missed, edgePercent }, cancelled, fee, route) => {
    if (Math.abs(reprice(missed, cancelled, fee, route) - edgePercent) > EPS) {
      throw new Error("The monthly edge must reconcile to identical full-queue principal and fills");
    }
    return { edgePercent: normal(edgePercent), missed: missed.map((i) => dated[i].month), skipped: dated[cancelled]?.month ?? null };
  };
  const triggers = dated.flatMap(({ signal }, i) => signal ? [i] : []);
  const vary = (fee, cancelled) => weakestCutoffFee(lanes, fee, cancelled);
  const allTimely = relative(triggers.map((i) => net(lanes[i][0])), total(lanes.map(([early]) => early.weight)));
  const controls = { exactAmount: exactBlindWaits(dated, false), exactYearAndAmount: exactBlindWaits(dated, true) };
  if (Math.abs(reprice([], null, FEE) - allTimely) > EPS || Math.abs(controls.exactAmount.signalPercent - allTimely) > EPS) {
    throw new Error("Matched blind waits must use the same complete, all-timely plan as the rule");
  }
  const mixed = Object.fromEntries([0, 10, 25, 50].map((fee) => {
    const noCancel = vary(fee, null);
    const worst = triggers.reduce((w, i) => {
      const candidate = vary(fee, i);
      return candidate.edgePercent < w.edgePercent - EPS ? { ...candidate, cancelled: i } : w;
    }, { ...noCancel, cancelled: null });
    const earlyWeight = total(lanes.map(([early]) => early.weight));
    const earlyPayoff = total(lanes.map(([early]) => net(early, fee)));
    const oneMiss = lanes.reduce((w, [early, late], i) => {
      const edgePercent = (earlyPayoff - net(early, fee)) / (earlyWeight - early.weight + late.weight);
      return edgePercent < w.edgePercent - EPS ? { edgePercent, missed: [i] } : w;
    }, { edgePercent: earlyPayoff / earlyWeight, missed: [] });
    return [fee, { allSchedules: report(noCancel, null, fee), atMostOneMiss: report(oneMiss, null, fee),
      allowOneSkip: report(worst, worst.cancelled, fee) }];
  }));
  const auditAccess = () => {
    const timelyWeight = total(dated.map(({ access }) => access.weight));
    const lateWeight = total(dated.map(({ refreshed }) => refreshed.weight));
    const allLateEdge = relative(dated.map(({ access }) => net(access, 0)), timelyWeight);
    report({ missed: allIndices, edgePercent: allLateEdge }, null, 0, "accessOnly");
    const firstCutoff = dated.map(({ access }) => net(access, 0) / access.weight);
    const best = firstCutoff.filter((edge) => edge > EPS).length;
    const worst = firstCutoff.filter((edge) => edge < -EPS).length;
    const accessPerMiss = dated.map(({ access }) => net(access, 0) / timelyWeight);
    const oneMiss = (select) => {
      const edgePercent = select(...accessPerMiss);
      return report({ missed: [accessPerMiss.indexOf(edgePercent)], edgePercent }, null, 0, "accessOnly");
    };
    const accessOnly = { allMissedVsAllTimelyEarliestPercent: allLateEdge,
      meanAbsoluteLotEdgePercent: total(firstCutoff.map(Math.abs)) / firstCutoff.length,
      lateBetter: best, lateWorse: worst, lateTied: dated.length - best - worst,
      singleMiss: { worst: oneMiss(Math.min), best: oneMiss(Math.max),
        absoluteEffectExceedsFullTimelySignal: accessPerMiss.filter((edge) => Math.abs(edge) > Math.abs(allTimely) + EPS).length } };
    const rerouted = dated.map(({ lanes, refreshed }) => [lanes[0], refreshed]);
    const refreshedIndices = allIndices.filter((i) => dated[i].lateWait);
    const refresh = Object.fromEntries([0, 10, 25].map((fee) => {
      const lateGain = total(dated.map(({ refreshed }) => net(refreshed, fee)));
      const allMissed = report({ missed: allIndices, edgePercent: lateGain / lateWeight }, null, fee, "recheck");
      const noCancel = weakestCutoffFee(rerouted, fee);
      const cancelOne = allIndices.reduce((worst, i) => {
        if (!dated[i].signal && !dated[i].lateWait) return worst;
        const result = weakestCutoffFee(rerouted, fee, i);
        return result.edgePercent < worst.edgePercent - EPS ? { ...result, cancelled: i } : worst;
      }, { ...noCancel, cancelled: null });
      return [fee, { allMissedVsSameCutoffEarliestPercent: allMissed.edgePercent,
        allMissedVsAllTimelyEarliestPercent: normal(allLateEdge + lateGain / timelyWeight),
        mixed: report(noCancel, null, fee, "recheck"), allowOneSkip: report(cancelOne, cancelOne.cancelled, fee, "recheck") }];
    }));
    return { accessOnly, refreshedTriggerMonths: refreshedIndices.map((i) => dated[i].month), refresh };
  };
  return { lotCents: LOT, mark: rows.at(-1).date, months: dated.map(({ month }) => month), allTimelyAt10BpsPercent: allTimely,
    triggers: triggers.map((i) => {
      const { month, wait } = dated[i], basis = lanes[i][0];
      return { month, ...wait, edgeAt10BpsPercentOfLot: net(basis) / basis.weight,
        breakEvenPremiumBps: basis.grossPayoff > 0 && basis.movedPayoff > basis.grossPayoff ?
          10000 * basis.grossPayoff / (basis.movedPayoff - basis.grossPayoff) : null };
    }), mixed, blindWaits: controls, ...(includeAccessAudit ? { execution: auditAccess() } : {}),
    ...(episodeByClose ? { stability: closingRiseStability(dated) } : {}) };
}

module.exports = { auditClosingRise };
