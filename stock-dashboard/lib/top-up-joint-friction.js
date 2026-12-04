const { buildJointRulePanel, walkPanel } = require("./top-up-joint-rule-screen");
const { selectByTerminal, terminalEdges } = require("./top-up-joint-terminal");

const BPS = [0, 5, 10, 25], FLAT_CENTS = [0, 1, 5, 10];
const mean = (xs) => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const worst = (xs) => Math.min(...xs);

function netEdge(grossPercent, movedUnitsPerBaseline, flatUnitCostPerBaseline, premiumBps, flatCents) {
  return grossPercent - 100 * (movedUnitsPerBaseline * premiumBps / (10000 + premiumBps) + flatUnitCostPerBaseline * flatCents);
}

function breakEvenPremium(grossPercent, exposedFraction) {
  if (grossPercent <= 0) return 0;
  const gain = grossPercent / 100;
  return exposedFraction > gain ? 10000 * gain / (exposedFraction - gain) : null;
}

function costExposure(ledgers) {
  const dated = new Map();
  for (const { date, earliestCents, candidateCents, nav } of ledgers.flat()) {
    const day = dated.get(date) ?? { nav, earliestCents: 0, candidateCents: 0 };
    if (!(Number.isFinite(nav) && nav > 0) || day.nav !== nav) throw new Error("Dated purchases require the same NAV");
    day.earliestCents += earliestCents;
    day.candidateCents += candidateCents;
    dated.set(date, day);
  }
  let movedUnits = 0, extraDates = 0, unitsPerFlatCent = 0, earliestUnits = 0, candidateUnits = 0;
  for (const { nav, earliestCents, candidateCents } of dated.values()) {
    earliestUnits += earliestCents / nav;
    candidateUnits += candidateCents / nav;
    if (candidateCents <= earliestCents) continue;
    movedUnits += (candidateCents - earliestCents) / nav;
    if (earliestCents === 0) {
      extraDates++;
      unitsPerFlatCent += 1 / nav;
    }
  }
  return { movedUnits, extraDates, unitsPerFlatCent, earliestUnits, candidateUnits };
}

function profile(rows, ruleAt, laneCount = 6) {
  const gross = terminalEdges(rows, ruleAt, laneCount);
  const sums = gross.map((_, phase) => {
    const costs = costExposure(rows.map(({ costs, year }) => costs[ruleAt(year)][phase]));
    const base = rows.reduce((sum, row) => sum + row.earliestUnits[phase], 0);
    if (Math.abs(costs.earliestUnits / base - 1) > 1e-9 || Math.abs(100 * (costs.candidateUnits / base - 1) - gross[phase]) > 1e-8) {
      throw new Error("Merged dated fills must reproduce the no-cost terminal comparison");
    }
    return { movedFraction: costs.movedUnits / base,
      flatCostPerCent: costs.unitsPerFlatCent / base, additionalDates: costs.extraDates };
  });
  const summarize = (edges) => ({ meanPercent: mean(edges), weakestPercent: worst(edges), phasesPercent: edges });
  const at = (bp, cents) => summarize(sums.map(({ movedFraction, flatCostPerCent }, i) => netEdge(gross[i], movedFraction, flatCostPerCent, bp, cents)));
  const each = sums.map(({ movedFraction }, i) => breakEvenPremium(gross[i], movedFraction));
  return { gross: summarize(gross), additionalDates: sums.map(({ additionalDates }) => additionalDates),
    breakEvenPremiumBps: { averageEdge: breakEvenPremium(mean(gross), mean(sums.map(({ movedFraction }) => movedFraction))),
      allPhases: each.some(Number.isFinite) ? Math.min(...each.filter(Number.isFinite)) : null, phases: each },
    pricePremiumOnly: Object.fromEntries(BPS.map((bp) => [bp, at(bp, 0)])),
    perAdditionalDateOnly: Object.fromEntries(FLAT_CENTS.map((cents) => [cents, at(0, cents)])) };
}

function auditJointFriction(options) {
  const rolled = buildJointRulePanel({ ...options, includeCosts: true });
  const choices = new Map(walkPanel(rolled.annual, selectByTerminal).map(({ year, mean }) => [year, mean.rule]));
  const annual = rolled.annual.filter(({ year }) => choices.has(year));
  if (annual.length < 5) throw new Error("Need the same fully replayed terminal candidate years");
  return { scope: "historical_same_ledger_hypothetical_cost_not_actual_fund_fees", from: annual[0].from,
    mark: annual.at(-1).mark, extraMonths: 12 * annual.length,
    selectedByTerminalMean: profile(annual, (year) => choices.get(year)), fixedShallow1: profile(annual, () => "shallow1") };
}

module.exports = { auditJointFriction, breakEvenPremium, costExposure, netEdge, profileJointFriction: profile };
