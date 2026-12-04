const { priorCloseFeatures } = require("./top-up-entry-payoff");

const EPS = 1e-8;
const SIGNALS = Object.freeze(["nearHigh", "drop2", "nearHighOrDrop2", "weakWeek"]);
const CONTROLS = Object.freeze(["blind", "skipOne", "skipTwo"]);
const LATE_CONTROLS = Object.freeze({ skipOne: 1, skipTwo: 2 });
const mean = (xs) => xs.reduce((sum, n) => sum + n, 0) / xs.length;

function annualMonthFlags(nearHigh, drop2, week) {
  return { nearHighOrDrop2: nearHigh || drop2, weakWeek: week <= 100 * Math.log(0.98) };
}

function annualMonthSignal(market) {
  const closeByDate = new Map(market.map(({ date }, i) => [date, i]));
  const featureAt = priorCloseFeatures(market);
  return (row) => {
    const [week, , , depth] = featureAt(row), i = closeByDate.get(row.priorCloseDate);
    const nearHigh = depth < 1, drop2 = market[i].adjustedClose <= 0.98 * market[i - 1].adjustedClose;
    return { blind: true, nearHigh, drop2, ...annualMonthFlags(nearHigh, drop2, week) };
  };
}

function chooseAnnualMonthRule(history, before, signals = SIGNALS) {
  let previous = "";
  for (const { year, mark, edges } of history) {
    if (!(previous < year && year === mark.slice(0, 4) && mark < before) || !edges.length) {
      throw new Error("Annual rule selection needs distinct earlier settled years");
    }
    previous = year;
  }
  const candidates = Object.fromEntries(signals.map((key) => {
    const yearFloors = history.map(({ edges }) => {
      if (edges.some((edge) => !Number.isFinite(edge[key]) || !Number.isFinite(edge.blind))) return null;
      return Math.min(...edges.map((edge) => edge[key] - Math.max(0, edge.blind)));
    });
    const average = yearFloors.length && yearFloors.every(Number.isFinite) ? mean(yearFloors) : null;
    return [key, { yearFloors, average, wins: yearFloors.filter((floor) => floor > EPS).length }];
  }));
  let selected = "earliest", best = 0;
  for (const [key, { average, wins }] of Object.entries(candidates)) {
    if (history.length >= 4 && wins > history.length / 2 && average > best + EPS) {
      selected = key;
      best = average;
    }
  }
  return { years: history.map(({ year }) => year), selected, candidates };
}

function monthRuleEdges(rules) {
  return Object.fromEntries([...CONTROLS, ...SIGNALS].map((key) => [key, rules[key]?.weightedWithinBudgetPercent ?? null]));
}

function compareAnnualMonthRule(edge, selected) {
  const vsEarliest = selected === "earliest" ? 0 : edge[selected];
  const versus = (key) => Number.isFinite(vsEarliest) && Number.isFinite(edge[key]) ? vsEarliest - edge[key] : null;
  return { vsEarliest, vsFirstEligible: versus("blind"), vsSecondEligible: versus("skipOne"), vsThirdEligible: versus("skipTwo") };
}

function annualMonthSelectionReport(training, holdout, southern) {
  const base = (year, { mark, funds }) => ({
    year, mark, edges: ["cathay", "guangfa"].map((fund) => monthRuleEdges(funds[fund][80000].rules))
  });
  const pre = Object.entries(training).map(([year, row]) => base(year, row));
  const saved = Object.entries(holdout.byGrossCapCents[100000]).map(([year, row]) => base(year, row));
  const frozen = chooseAnnualMonthRule(pre, holdout.from);
  const laterControls = CONTROLS.slice(1);
  const ordinalFrozen = chooseAnnualMonthRule(pre, holdout.from, laterControls);
  const score = (rules, expanding, ordinalExpanding) => {
    const edge = monthRuleEdges(rules);
    return { edge, frozen: compareAnnualMonthRule(edge, frozen.selected), expanding: compareAnnualMonthRule(edge, expanding.selected),
      ordinalFrozen: compareAnnualMonthRule(edge, ordinalFrozen.selected),
      ordinalExpanding: compareAnnualMonthRule(edge, ordinalExpanding.selected) };
  };
  return { scope: "historical_predeclared_candidates_earlier_settled_proxy_years_only", trainingCapCents: 100000,
    trainingLotCents: 80000, frozen, ordinalFrozen, byExpandingYear: Object.fromEntries([...saved.map(({ year }) => year), ...Object.keys(southern)]
      .map((year) => {
        const prior = [...pre, ...saved].filter((row) => row.year < year), before = year + "-01-01";
        const expanding = chooseAnnualMonthRule(prior, before);
        const ordinalExpanding = chooseAnnualMonthRule(prior, before, laterControls);
        const scoreLots = (audits) => Object.fromEntries(Object.entries(audits)
          .map(([lot, { rules }]) => [lot, score(rules, expanding, ordinalExpanding)]));
        return [year, { expanding, ordinalExpanding, ...(southern[year] ? {
          southern: scoreLots(southern[year].annualVisitTest)
        } : {
          proxyByCap: Object.fromEntries(Object.entries(holdout.byGrossCapCents).map(([cap, years]) =>
            [cap, Object.fromEntries(Object.entries(years[year].funds).map(([fund, audits]) => [fund, scoreLots(audits)]))]))
        }) }];
      })) };
}

module.exports = { SIGNALS, CONTROLS, LATE_CONTROLS, annualMonthFlags, annualMonthSignal, chooseAnnualMonthRule, monthRuleEdges,
  compareAnnualMonthRule, annualMonthSelectionReport };
