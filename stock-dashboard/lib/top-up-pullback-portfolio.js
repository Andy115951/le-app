const { fillTrace } = require("./top-up-burst-study");
const { evaluateHorizon } = require("./qdii-southern-pullback-forward");
const { priorDrawdowns, firstPullbackLag } = require("./top-up-pullback-ladder");

const EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

function valuePortfolioPath(marks, ledger, initialCents) {
  if (!marks.length || !(initialCents > 0)) throw new Error("Portfolio return needs an initial marked holding");
  let shares = initialCents / marks[0].nav, cash = 0;
  let unit = 1, peak = 1, value = initialCents, drawdown = 0, trough = marks[0].date, read = 0;
  for (const { date, nav } of marks) {
    const before = cash + shares * nav;
    unit *= before / value;
    const event = ledger[read];
    if (event?.date === date) {
      cash += event.credit - event.fill;
      if (cash < 0 || event.fill < 0 || event.credit < 0) throw new Error("Unfunded simulated purchase");
      shares += event.fill / nav;
      read++;
    }
    value = cash + shares * nav;
    // New contributions buy units at the prevailing value, so deposits do not erase a loss.
    peak = Math.max(peak, unit);
    const low = (unit / peak - 1) * 100;
    if (low < drawdown) { drawdown = low; trough = date; }
  }
  if (read !== ledger.length) throw new Error("Each simulated fill and contribution needs a dated NAV");
  return { value, cash, maxDrawdownPercent: drawdown, trough };
}

function portfolioWindow(raw, depths, marks, start, months, protocol, model) {
  let previous = "";
  const planned = raw.map((row, i) => {
    const current = row.date.slice(0, 7);
    const deposit = current !== previous;
    previous = current;
    return { ...row, i, deposit, depth: depths[i], headroom: row.grossCents };
  });
  const core = fillTrace(planned, model.ordinaryCents, model);
  const days = planned.map((row, i) => ({ ...row, headroom: row.headroom - core.amounts[i] }));
  const report = evaluateHorizon(days, { ...protocol, start }, model, months);
  if (report.maturity !== "ended") return null;
  const terminal = days.findIndex(({ date }) => date === report.mark) + 1;
  const plan = days.slice(0, terminal);
  const prices = marks.filter(({ date }) => date >= plan[0].date && date <= report.mark);
  if (prices[0]?.date !== plan[0].date || prices.at(-1)?.date !== report.mark) {
    throw new Error("Use the same initial and terminal NAV for every portfolio");
  }
  const coreDeposits = plan.filter(({ deposit }) => deposit).length;
  const coreInvested = core.amounts.slice(0, terminal).reduce((sum, n) => sum + n, 0);
  if (coreInvested !== coreDeposits * model.ordinaryCents) {
    return { from: start, mark: report.mark, settled: false, reason: "unmatched_core_principal" };
  }
  const initial = model.ordinaryCents * 24;
  const price = (payday) => {
    const lane = report.paydays[payday];
    if (lane.status !== "mature") return null;
    const offsets = new Map(plan.map(({ date }, i) => [date, i]));
    const arrivals = lane.fundingDates.map(({ date }) => offsets.get(date));
    const set = new Set(arrivals);
    const orders = plan.map((day, i) => ({ ...day, deposit: set.has(i) }));
    const run = (lags) => {
      const extra = fillTrace(orders, model.budgetCents, model, lags);
      if (extra.invested !== months * model.budgetCents) throw new Error("Extra fills must match the frozen historical sleeve");
      const ledger = plan.map((row, i) => ({ date: row.date,
        credit: (row.deposit ? model.ordinaryCents : 0) + (set.has(i) ? model.budgetCents : 0),
        fill: core.amounts[i] + extra.amounts[i] }));
      const path = valuePortfolioPath(prices, ledger, initial);
      const expected = prices.at(-1).nav * (initial / prices[0].nav + core.amounts.slice(0, terminal)
        .reduce((sum, amount, i) => sum + amount / plan[i].nav, 0)) + extra.markedFundCents;
      if (path.cash !== 0 || Math.abs(path.value - expected) > EPS * expected) throw new Error("Portfolio and sleeve marks must reconcile");
      return { ...path, extraValue: extra.markedFundCents };
    };
    const early = run();
    return Object.fromEntries(protocol.levels.map((level) => {
      const scenario = run(arrivals.map((index) => firstPullbackLag(depths, index, level)));
      const sleeve = (scenario.extraValue / early.extraValue - 1) * 100;
      if (Math.abs(sleeve - lane.thresholds[level].versusEarliestPercent) > EPS) {
        throw new Error("Portfolio sleeve result must match frozen threshold scoring");
      }
      return [level, { extraWeightPercent: early.extraValue / early.value * 100, extraOnlyEdgePercent: sleeve,
        totalTerminalEdgeBps: (scenario.value / early.value - 1) * 10000,
        maxDrawdownImprovementPoints: scenario.maxDrawdownPercent - early.maxDrawdownPercent,
        earliestMaxDrawdownPercent: early.maxDrawdownPercent, candidateMaxDrawdownPercent: scenario.maxDrawdownPercent }];
    }));
  };
  const paydays = Object.fromEntries(protocol.paydays.map((day) => [day, price(day)]));
  return { from: start, mark: report.mark, settled: Object.values(paydays).every(Boolean), coreDeposits, paydays };
}

function summarize(windows, levels, paydays) {
  const paired = windows.filter(({ settled }) => settled);
  const detail = (level) => {
    const paths = paired.map((row) => paydays.map((day) => row.paydays[day][level]));
    const average = (metric) => mean(paths.map((lane) => mean(lane.map((row) => row[metric]))));
    const beatsBoth = (p) => p.totalTerminalEdgeBps > EPS && p.maxDrawdownImprovementPoints > EPS;
    return { meanExtraWeightPercent: average("extraWeightPercent"), meanExtraOnlyEdgePercent: average("extraOnlyEdgePercent"),
      meanTotalTerminalEdgeBps: average("totalTerminalEdgeBps"), meanMaxDrawdownImprovementPoints: average("maxDrawdownImprovementPoints"),
      anyPaydayWinsBoth: paths.filter((lane) => lane.some(beatsBoth)).length,
      everyPaydayWinsBoth: paths.filter((lane) => lane.every(beatsBoth)).length };
  };
  return { mature: windows.length, fullyMatched: paired.length, levels: Object.fromEntries(levels.map((n) => [n, detail(n)])) };
}

function auditPullbackPortfolio({ market, rows, marks, from, model, protocol }) {
  if (model.purchaseFeeBps !== 0 || model.ordinaryCents <= 0 || !rows.length || rows[0].date < from ||
      market.filter(({ date }) => date < from).length < protocol.lookback ||
      rows.some(({ grossCents, nav, date }, i) => !(grossCents === Infinity || Number.isSafeInteger(grossCents) && grossCents >= 0) ||
        !(Number.isFinite(nav) && nav > 0) || (i && date <= rows[i - 1].date)) ||
      marks.some(({ nav, date }, i) => !(Number.isFinite(nav) && nav > 0) || (i && date <= marks[i - 1].date))) {
    throw new Error("Require ordered, positive valuations and known gross capacity under the zero-cost model");
  }
  const pricing = new Map(marks.map(({ date, nav }) => [date, nav]));
  if (rows.some(({ date, nav }) => pricing.get(date) !== nav)) throw new Error("Dealing marks must reconcile to the daily NAV series");
  const through = rows.at(-1).date;
  const depths = priorDrawdowns(rows, market);
  const firstYear = Number(from.slice(0, 4)) + Number(!from.endsWith("-01-01"));
  const evaluate = (months) => {
    const windows = [];
    for (let year = firstYear; year <= Number(through.slice(0, 4)); year++) {
      const start = `${year}-01-01`;
      const startIndex = rows.findIndex(({ date }) => date >= start);
      if (startIndex < 0) break;
      const window = portfolioWindow(rows.slice(startIndex), depths.slice(startIndex), marks, start, months, protocol, model);
      if (window) windows.push(window);
    }
    let lastMark = "";
    const disjoint = windows.filter((row) => {
      if (row.from <= lastMark) return false;
      lastMark = row.mark;
      return true;
    });
    return { months, rolling: summarize(windows, protocol.levels, protocol.paydays),
      disjoint: summarize(disjoint, protocol.levels, protocol.paydays), windows };
  };
  return { scope: "historical_hypothetical_total_portfolio_including_constant_nasdaq_holding_no_orders",
    from, through, oldHoldingInMonthsOfDca: 24, annualStartStudies: [12, 60].map(evaluate) };
}

module.exports = { auditPullbackPortfolio, valuePortfolioPath };
