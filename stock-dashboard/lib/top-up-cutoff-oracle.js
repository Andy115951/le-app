const { firstActionableDay, postponeFromChoice, LAGS } = require("./top-up-actionable-payoffs");
const { cutoffCostBasis } = require("./top-up-cutoff-friction");

const EPS = 1e-10;
const netUnits = ({ grossPayoff, movedPayoff }) => grossPayoff - movedPayoff * 10 / 10010;

function lagMenu(releaseLags, conditional) {
  return conditional ? releaseLags.flatMap((a) => releaseLags.map((b) => [a, b])) : releaseLags.map((lag) => [lag, lag]);
}

function optimizeCutoffMenus(lanes, menus, budget) {
  let ratio = 0;
  for (let iter = 0; iter < 100; iter++) {
    // At a trial edge, each month's weakest access branch contributes an additive surplus.
    const options = lanes.map((pair, i) => {
      const evaluate = (lags) => {
        const outcomes = pair.map((lane, o) => lane[lags[o]]);
        const values = outcomes.map(({ weight, payoff }) => payoff - ratio * weight);
        const offset = Number(values[1] < values[0]);
        return { lags, offset, surplus: values[offset], ...outcomes[offset] };
      };
      const baseline = evaluate([0, 0]);
      const best = menus[i].reduce((a, lags) => {
        const b = evaluate(lags);
        return b.surplus > a.surplus + EPS ? b : a;
      }, baseline);
      return { i, baseline, best, improvement: best.surplus - baseline.surplus };
    });
    const favored = new Set(options.filter(({ improvement }) => improvement > EPS)
      .sort((a, b) => b.improvement - a.improvement || a.i - b.i).slice(0, budget).map(({ i }) => i));
    const choices = options.map(({ i, best, baseline }) => favored.has(i) ? best : baseline);
    const edgePercent = choices.reduce((sum, x) => sum + x.payoff, 0) / choices.reduce((sum, x) => sum + x.weight, 0);
    if (Math.abs(edgePercent - ratio) <= EPS) return { edgePercent, choices };
    ratio = edgePercent;
  }
  throw new Error("Robust cutoff frontier failed to converge");
}

function robustCutoffPlan(lanes, releaseLags, budget, conditional) {
  const menu = lagMenu(releaseLags, conditional);
  return optimizeCutoffMenus(lanes, lanes.map(() => menu), budget);
}

function cutoffFrontierData({ capacity, receipts, lot, protocol }) {
  if (!receipts.length) throw new Error("The robust timing frontier needs common mature receipts");
  const months = receipts.map(({ nominal }) => nominal.slice(0, 7));
  const lanes = receipts.map(({ index }, i) => [0, 1].map((offset) => {
    const start = index + offset, through = receipts[i + 1]?.index ?? capacity.length;
    const days = capacity.slice(start, through).map((row, j) => ({ ...row, i: j, deposit: !j }));
    if (days.length < LAGS.at(-1)) throw new Error("Need each cutoff lane to settle before the next extra lot");
    const choice = firstActionableDay(days, lot, protocol);
    return Object.fromEntries(LAGS.map((lag) => {
      const release = postponeFromChoice(choice, lag);
      const basis = cutoffCostBasis(days, lot, protocol, [release]);
      return [lag, { release, weight: basis.weight, payoff: netUnits(basis) }];
    }));
  }));
  function certify({ edgePercent, choices }) {
    const starts = new Set(receipts.map(({ index }, i) => index + choices[i].offset));
    const plan = capacity.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
    const releases = choices.map(({ release }) => release);
    const basis = cutoffCostBasis(plan, lot, protocol, releases);
    if (Math.abs(edgePercent - netUnits(basis) / basis.weight) > 10 * EPS) {
      throw new Error("Robust cutoff frontier must reconcile to its shared-queue witness");
    }
    return { edgePercent, allowedWaitMonths: choices.flatMap(({ lags }, i) => lags.some(Boolean) ?
      [{ month: months[i], byAccess: lags }] : []),
    missed: choices.flatMap(({ offset }, i) => offset ? [months[i]] : []) };
  }
  return { months, lanes, certify };
}

function auditCutoffAttribution({ capacity, receipts, lot, protocol, choose, observedEdgePercent }) {
  const { months, lanes, certify } = cutoffFrontierData({ capacity, receipts, lot, protocol });
  const observed = receipts.map(({ index }, i) => [0, 1].map((offset) => {
    const release = choose(index + offset, offset);
    const lag = LAGS.find((k) => lanes[i][offset][k].release === release);
    if (lag === undefined) throw new Error("The observed release must belong to the actionable lag menu");
    return lag;
  }));
  const chosen = observed.map((lags) => lags.some(Boolean));
  const budget = chosen.filter(Boolean).length;
  const unrestricted = lagMenu(LAGS, true);
  const score = (menus) => certify(optimizeCutoffMenus(lanes, menus, budget));
  const veto = score(observed.map((pair) => [pair]));
  const retime = score(chosen.map((keep) => keep ? unrestricted : []));
  const replace = score(lanes.map(() => unrestricted));
  if (veto.edgePercent < observedEdgePercent - EPS || retime.edgePercent < veto.edgePercent - EPS ||
      replace.edgePercent < retime.edgePercent - EPS) {
    throw new Error("Attribution relaxations must be nested over the same cutoff uncertainty");
  }
  return { nominated: months.filter((_, i) => chosen[i]), budget, observedEdgePercent, veto, retime, replace,
    gainsPoints: { veto: veto.edgePercent - observedEdgePercent, retime: retime.edgePercent - veto.edgePercent,
      replace: replace.edgePercent - retime.edgePercent } };
}

function auditRobustCutoffOracle({ capacity, receipts, lot, protocol }) {
  const { months, lanes, certify } = cutoffFrontierData({ capacity, receipts, lot, protocol });
  const budgets = [...new Set([0, 1, 3, 5, 10, receipts.length].filter((max) => max <= receipts.length))];
  return { scope: "hindsight_robust_frontier_for_isolated_lots_not_a_forecast", months,
    mark: capacity.at(-1).date, byMenu: Object.fromEntries(Object.entries({ one: [0, 1], short: LAGS })
      .map(([key, lags]) => {
        const positiveBothSameLagMonths = lanes.filter((pair) =>
          lags.slice(1).some((lag) => pair.every((lane) => lane[lag].payoff > EPS))).length;
        const memo = new Map();
        const at = (budget, conditional) => {
          const label = `${budget}:${conditional}`;
          if (!memo.has(label)) memo.set(label, certify(robustCutoffPlan(lanes, lags, budget, conditional)));
          return memo.get(label);
        };
        const afterPoint = (conditional) => {
          let lo = 0, hi = receipts.length;
          if (at(hi, conditional).edgePercent < 0.5 - EPS) return null;
          while (hi - lo > 1) {
            const mid = Math.floor((lo + hi) / 2);
            if (at(mid, conditional).edgePercent >= 0.5 - EPS) hi = mid;
            else lo = mid;
          }
          return { maxAllowedWaitMonths: hi, edgePercent: at(hi, conditional).edgePercent,
            previousEdgePercent: at(hi - 1, conditional).edgePercent };
        };
        return [key, { positiveBothSameLagMonths, byBudget: Object.fromEntries(budgets.map((budget) => [budget, {
          fixedLag: at(budget, false), conditionalLag: at(budget, true)
        }])), firstAtHalfPoint: { fixedLag: afterPoint(false), conditionalLag: afterPoint(true) } }];
      })) };
}

module.exports = { robustCutoffPlan, auditRobustCutoffOracle, auditCutoffAttribution };
