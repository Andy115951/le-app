const { fillTrace } = require("./top-up-burst-study");
const { auditFillFriction } = require("./top-up-five-day-fill-friction");

const LAGS = [0, 1, 2, 3, 4, 5], SPANS = [0, 1, 3], COST = 10, EPS = 1e-8;

function prepareLots({ rows, deposits, endIndex, budgetCents, protocol }, span) {
  const mark = rows[endIndex].nav, fee = 1 + protocol.purchaseFeeBps / 10000;
  const lots = [];
  for (const [position, { index }] of deposits.entries()) {
    const until = deposits[position + 1]?.index ?? endIndex + 1;
    const plan = rows.slice(index, until).map((row, i) => ({ ...row, i, deposit: i === 0 }));
    const trace = (days) => LAGS.map((lag) => fillTrace(days, budgetCents, protocol, [lag]));
    const evaluate = (fills) => {
      if (fills.some(({ invested }) => invested !== budgetCents)) return null;
      const base = fills[0].markedFundCents * mark / plan.at(-1).nav;
      const deltas = fills.map(({ markedFundCents, amounts }) => {
        const moved = amounts.reduce((sum, n, i) => sum + Math.max(0, n - fills[0].amounts[i]) * mark / fee / plan[i].nav, 0);
        return markedFundCents * mark / plan.at(-1).nav - base - moved * COST / (10000 + COST);
      });
      return { base, deltas };
    };
    const normal = trace(plan), info = evaluate(normal);
    if (!info) return null;
    const outages = [];
    for (let j = 0; span > 0 && j + span <= plan.length; j++) {
      if (!normal.some(({ amounts }) => amounts.slice(j, j + span).some(Boolean))) continue;
      const stressed = trace(plan.map((row, i) => i >= j && i < j + span ? { ...row, headroom: 0 } : row));
      const outcome = evaluate(stressed);
      if (!outcome) return null;
      outages.push({ start: index + j, ...outcome });
    }
    lots.push({ ...info, outages });
  }
  return lots;
}

function optimizeTarget(lots, ratio, maxWaits) {
  const allowed = lots.map(({ base, deltas, outages }) => LAGS.map((lag) => {
    const normal = deltas[lag] - ratio * base;
    const damage = Math.max(0, ...outages.map((s) => normal - (s.deltas[lag] - ratio * s.base)));
    return { lag, damage, normal };
  }));
  const thresholds = [...new Set(allowed.flatMap((row) => row.map(({ damage }) => damage)))];
  let best = { slack: -Infinity, lags: null };
  for (const ceiling of thresholds) {
    let forcedWaits = 0, total = 0;
    const lags = [], optional = [];
    for (const [i, choices] of allowed.entries()) {
      const immediate = choices[0].damage <= ceiling ? choices[0] : null;
      const waiting = choices.slice(1).filter(({ damage }) => damage <= ceiling)
        .reduce((a, b) => !a || b.normal > a.normal ? b : a, null);
      if (!immediate && !waiting) break;
      if (!immediate) forcedWaits++;
      const chosen = immediate ?? waiting;
      lags.push(chosen.lag);
      total += chosen.normal;
      if (immediate && waiting && waiting.normal > immediate.normal) {
        optional.push({ i, lag: waiting.lag, gain: waiting.normal - immediate.normal });
      }
    }
    if (lags.length !== lots.length || forcedWaits > maxWaits) continue;
    for (const { i, lag, gain } of optional.sort((a, b) => b.gain - a.gain).slice(0, maxWaits - forcedWaits)) {
      lags[i] = lag;
      total += gain;
    }
    // Only one lot can be stressed, so the maximum individual damage is subtracted once.
    const damage = Math.max(...lags.map((lag, i) => allowed[i][lag].damage));
    const slack = total - damage;
    if (slack > best.slack) best = { slack, lags };
  }
  return best;
}

function scorePlan(lots, lags) {
  const base = lots.reduce((sum, lot) => sum + lot.base, 0);
  const delta = lots.reduce((sum, lot, i) => sum + lot.deltas[lags[i]], 0);
  const normalPercent = 100 * delta / base;
  let worst = { start: null, percent: normalPercent };
  for (const [i, lot] of lots.entries()) for (const scenario of lot.outages) {
    const pct = 100 * (delta - lot.deltas[lags[i]] + scenario.deltas[lags[i]]) / (base - lot.base + scenario.base);
    if (pct < worst.percent) worst = { start: scenario.start, percent: pct };
  }
  return { normalPercent, worst };
}

function auditRobustCeiling(input, { onlyThreshold = false, waitCaps = { threeWaits: 3 }, fixedPlans = null, revertOnce = [] } = {}) {
  const { rows, deposits, protocol } = input;
  if (!deposits.length || !Number.isFinite(protocol.minRelativeEdgePercent) || protocol.minRelativeEdgePercent < 0) {
    throw new Error("Need funded lots and a nonnegative comparison threshold");
  }
  if (fixedPlans && Object.values(fixedPlans).some((lags) => lags.length !== deposits.length || lags.some((lag) => !LAGS.includes(lag)))) {
    throw new Error("Fixed paths require one zero-to-five-session release lag per funded lot");
  }
  const check = (lags, start, span, expect) => {
    const affected = start === null ? rows : rows.map((row, i) =>
      i >= start && i < start + span ? { ...row, headroom: 0 } : row);
    const result = auditFillFriction({ ...input, rows: affected, strategies: { oracle: lags } });
    const replay = result.results?.oracle.edgeVsEarliest.find(({ bps }) => bps === COST).edgePercent;
    if (result.status !== "priced" || !Number.isFinite(replay) || Math.abs(replay - expect) > EPS) {
      throw new Error("Robust historical witness must reconcile with the shared queue");
    }
  };

  return SPANS.map((span) => {
    const lots = prepareLots(input, span);
    if (!lots) return { span, status: "nonseparable_under_outage" };
    const base = lots.reduce((sum, lot) => sum + lot.base, 0), target = protocol.minRelativeEdgePercent / 100;
    const upper = lots.reduce((sum, { deltas }) => sum + Math.max(...deltas), 0) / base;
    const menus = Object.fromEntries([...Object.entries(waitCaps), ["allMonths", lots.length]].map(([key, maxWaits]) => {
      const targetFit = optimizeTarget(lots, target, maxWaits);
      const meetsIllustrativeEdge = targetFit.slack >= -EPS;
      if (onlyThreshold) {
        if (meetsIllustrativeEdge) {
          const { worst } = scorePlan(lots, targetFit.lags);
          check(targetFit.lags, worst.start, span, worst.percent);
        }
        return [key, { meetsIllustrativeEdge }];
      }
      let lo = 0, hi = upper, witness = lots.map(() => 0);
      for (let step = 0; step < 38; step++) {
        const ratio = (lo + hi) / 2, trial = optimizeTarget(lots, ratio, maxWaits);
        if (trial.slack >= 0) { lo = ratio; witness = trial.lags; } else hi = ratio;
      }
      const { normalPercent, worst } = scorePlan(lots, witness);
      check(witness, null, span, normalPercent);
      check(witness, worst.start, span, worst.percent);
      if (Math.abs(worst.percent - lo * 100) > EPS) throw new Error("Witness must reach the certified interval");
      return [key, { meetsIllustrativeEdge, ceilingPercent: worst.percent, normalPercent,
        waitMonths: witness.filter(Boolean).length, worstOutageStart: rows[worst.start]?.date ?? null }];
    }));
    let minWaitsAtIllustrativeEdge = null;
    if (!onlyThreshold && menus.allMonths.meetsIllustrativeEdge) {
      let lo = 0, hi = lots.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (optimizeTarget(lots, target, mid).slack >= -EPS) hi = mid;
        else lo = mid + 1;
      }
      const fit = optimizeTarget(lots, target, lo);
      const { worst } = scorePlan(lots, fit.lags);
      check(fit.lags, worst.start, span, worst.percent);
      minWaitsAtIllustrativeEdge = lo;
    }
    const fixed = fixedPlans && Object.fromEntries(Object.entries(fixedPlans).map(([key, lags]) => {
      const { normalPercent, worst } = scorePlan(lots, lags);
      check(lags, worst.start, span, worst.percent);
      const result = { normalPercent, worstPercent: worst.percent, waitMonths: lags.filter(Boolean).length };
      if (revertOnce.includes(key)) {
        let weakest = { ...worst, lags };
        for (const [i, lag] of lags.entries()) if (lag) {
          const changed = lags.map((v, j) => i === j ? 0 : v);
          const { worst: score } = scorePlan(lots, changed);
          if (score.percent < weakest.percent) weakest = { ...score, lags: changed };
        }
        if (weakest.lags !== lags) check(weakest.lags, weakest.start, span, weakest.percent);
        result.worstAfterReversionPercent = weakest.percent;
      }
      return [key, result];
    }));
    return { span, status: "local_outage_historical_ceiling", scenarios: lots.reduce((n, { outages }) => n + outages.length, 0), menus,
      ...(!onlyThreshold ? { minWaitsAtIllustrativeEdge } : {}), ...(fixed ? { fixed } : {}) };
  });
}

module.exports = { SPANS, prepareLots, optimizeTarget, auditRobustCeiling };
