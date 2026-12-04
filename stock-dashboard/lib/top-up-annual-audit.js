const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { planAnnualFundingMonth } = require("./top-up-funding-study");
const { buildTopUpPortfolioImpact } = require("./top-up-portfolio-impact");
const { alignMarketCalendar, omitKnownMismatches } = require("./top-up-return-basis");
const { jointBands } = require("./top-up-edge-audit");

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const WAITS = [22, 63];
const RULES = ["calendarReserve", "review15And20", "review10To20", "monthly10"];
const columns = (fn) => MONTHS.flatMap((month) => WAITS.flatMap((wait) => RULES.map((rule) =>
  fn(month, wait, rule, `${month}/${wait}/${rule}`))));
const FAMILIES = columns((_, _wait, _rule, key) => key);
const FEBRUARY = "2/22/review10To20";

function annualLotPanel(config, market, nav) {
  const { open, observedPrices, rule } = prepareExtraAllocation({ ...config, market, nav });
  const index = new Map(open.map(({ date }, i) => [date, i]));
  const { fromYear, through } = config;
  const complete = [], missing = [];
  for (let year = fromYear; year < Number(through.slice(0, 4)); year++) {
    const yearPrefix = String(year) + "-";
    const sessions = open.filter(({ date }) => date.startsWith(yearPrefix));
    const lots = MONTHS.map((month) => {
      const dates = planAnnualFundingMonth(sessions, year, 1, month);
      if (!dates) return null;
      const from = index.get(dates.values().next().value);
      const last = open[from + 63];
      if (!last) return null;
      const days = open.slice(from, from + 64).map((day, i) => ({ ...day, deposit: i === 0 }));
      const mark = { rows: observedPrices, endIndex: last.navIndex };
      const budgetCents = 12 * Math.floor(rule.budgetCents / 4);
      const run = (policy, waitSessions) => {
        const value = simulateExtraAllocation(policy, days, mark, { ...rule, budgetCents, waitSessions });
        if (value.status !== "scored" || value.investedCents !== budgetCents || value.contributions !== budgetCents) {
          throw new Error("Annual matched lots must use the same full principal");
        }
        return value.endingValueCents;
      };
      const base = run("arrival", 63);
      return { from: days[0].date, mark: last.date, edges: Object.fromEntries(WAITS.flatMap((wait) =>
        RULES.map((policy) => [`${month}/${wait}/${policy}`, (run(policy, wait) / base - 1) * 100]))) };
    });
    if (lots.some((lot) => lot === null)) missing.push(year);
    else complete.push({ year, dates: lots.map(({ from, mark }) => [from, mark]), edges: Object.assign({}, ...lots.map(({ edges }) => edges)) });
  }
  return { complete, missing };
}

function summarizeAnnualBasis(config, market, nav) {
  const { complete, missing } = annualLotPanel(config, market, nav);
  const bands = !missing.length && complete.length >= 12 ? [1, 3].map((years) => jointBands(complete, years, FAMILIES)) : [];
  const portfolio = buildTopUpPortfolioImpact({ ...config, market, nav, annualMonthSweep: true, waitSessions: 22 });
  return { annualYears: complete.map(({ year }) => year), missingYears: missing,
    annualLots: complete.map(({ dates }) => dates), bands,
    positiveAfterBothFamilyBands: bands.length ? FAMILIES.filter((key) =>
      bands.every((band) => band.policies[key].simultaneousBandPercent?.[0] > 0)) : null,
    february: { key: FEBRUARY, wholePortfolio: portfolio.horizons.map(({ years, annualMonthPanel, windows }) => {
      const r = annualMonthPanel[2], key = "review10To20";
      return { years, dates: windows.map(({ from, mark }) => [from, mark]),
        windows: r.rolling.windows, rollingValueBps: r.rolling.policies[key].meanWholePortfolioDeltaBps,
        fixedWaitValueBps: r.rolling.policies.calendarReserve.meanWholePortfolioDeltaBps,
        disjointValueBps: r.disjoint.policies[key].meanWholePortfolioDeltaBps,
        originRangeValueBps: r.robustness.originSensitivity[key].meanEdgeRangeBps };
    }) } };
}

function buildTopUpAnnualAudit({ config, market, gross }) {
  if ((config.dealing && config.dealing.capMode !== "unlimited") || config.sharedQuota ||
      config.purchaseFeeBps || config.cashAnnualYieldPercent ||
      (config.reservePercent !== undefined && config.reservePercent !== 50)) {
    throw new Error("The annual family audit requires uncapped full investment, no fees or cash yield, and a half-lot wait");
  }
  const { fromYear, through } = config;
  const paired = omitKnownMismatches({ market, gross }, config.excludedSessionDates ?? [], fromYear, through);
  const bases = Object.fromEntries(["market", "gross"].map((key) =>
    [key, summarizeAnnualBasis(config, paired.market, alignMarketCalendar(paired.market, paired[key], fromYear, through))]));
  const basisCalendar = ({ annualYears, missingYears, annualLots, february }) =>
    JSON.stringify([annualYears, missingYears, annualLots, february.wholePortfolio.map(({ dates }) => dates)]);
  if (basisCalendar(bases.market) !== basisCalendar(bases.gross)) throw new Error("Valuation basis changed a paired timeline");
  return { version: "top-up-annual-audit-v1", scope: "retrospective_correlated_family_not_selection", testedComparisons: FAMILIES.length,
    fromYear, through, bandUnit: "equal_weight_annual_extra_lot_value_percent", bases };
}

module.exports = { annualLotPanel, buildTopUpAnnualAudit, FAMILIES };
