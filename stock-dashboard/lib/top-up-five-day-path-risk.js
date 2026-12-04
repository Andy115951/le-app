const { fillTrace } = require("./top-up-burst-study");

const COSTS = [0, 10], EPS = 1e-8;

function markFundedPath({ plan, amounts, basis, budgetCents, feeBps, movedFillBps }) {
  let cash = 0, units = 0, prior = 0, growth = 1, high = 1, drawdown = 0;
  for (const [i, { nav, deposit }] of plan.entries()) {
    const inflow = deposit ? budgetCents : 0;
    const amount = amounts[i], moved = Math.max(0, amount - basis[i]);
    cash += inflow - amount;
    if (cash < 0) throw new Error("Risk path cannot invest unfunded cash");
    units += (amount - moved + moved / (1 + movedFillBps / 10000)) / ((1 + feeBps / 10000) * nav);
    const value = cash + units * nav, denominator = prior + inflow;
    if (!(denominator > 0) || !(value > 0)) throw new Error("A funded daily mark must be positive");
    growth *= value / denominator;
    prior = value;
    high = Math.max(high, growth);
    drawdown = Math.max(drawdown, 100 * (1 - growth / high));
  }
  return { terminalValue: prior, maximumDrawdownPercent: drawdown, uninvestedCents: cash };
}

function auditFundedPathRisk({ rows, deposits, endIndex, budgetCents, protocol, strategies }) {
  const indices = new Set(deposits.map(({ index }) => index));
  const plan = rows.slice(deposits[0].index, endIndex + 1).map((row, i) =>
    ({ ...row, i, deposit: indices.has(row.index) }));
  const traces = Object.fromEntries(Object.entries({ earliest: deposits.map(() => 0), ...strategies })
    .map(([key, lags]) => [key, fillTrace(plan, budgetCents, protocol, lags)]));
  const total = budgetCents * deposits.length;
  if (Object.values(traces).some(({ invested }) => invested !== total)) return { status: "unmatched_principal" };
  return { status: "priced", outcomes: COSTS.map((movedFillBps) => {
    const marked = Object.fromEntries(Object.entries(traces).map(([key, { amounts, markedFundCents }]) => {
      const path = markFundedPath({ plan, amounts, basis: traces.earliest.amounts, budgetCents,
        feeBps: protocol.purchaseFeeBps, movedFillBps });
      if (path.uninvestedCents !== 0 || (!movedFillBps && Math.abs(path.terminalValue - markedFundCents) > EPS * total)) {
        throw new Error("Risk path must match the common terminal queue");
      }
      return [key, path];
    }));
    const pct = (a, b) => 100 * (a.terminalValue - b.terminalValue) / marked.earliest.terminalValue;
    const compare = (a, b) => ({ terminalPoints: pct(a, b), drawdownReductionPoints: b.maximumDrawdownPercent - a.maximumDrawdownPercent });
    return { movedFillBps, earliestDrawdownPercent: marked.earliest.maximumDrawdownPercent,
      versusEarliest: Object.fromEntries(Object.entries(marked).filter(([key]) => key !== "earliest")
        .map(([key, value]) => [key, compare(value, marked.earliest)])),
      ...(marked.fixed ? { volatilityVersusFixed: compare(marked.withRelative, marked.fixed) } : {}) };
  }) };
}

module.exports = { auditFundedPathRisk, markFundedPath };
