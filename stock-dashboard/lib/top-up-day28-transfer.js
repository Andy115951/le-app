const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { prepareBlock } = require("./top-up-threshold-search");
const { priorDrawdowns } = require("./top-up-pullback-ladder");
const { breakEvenPremium, costExposure, netEdge } = require("./top-up-joint-friction");
const { auditDay28Cutoff, auditDay28ArrivalSpread } = require("./top-up-day28-cutoff");
const { auditDay28Placebo } = require("./top-up-day28-placebo");
const { buildNearHighPanel, compareNearHighPanels } = require("./top-up-day28-near-high");

const PAYDAY = 28, THRESHOLD_BPS = 100, LOT_CENTS = 4000;
const FUNDS = ["cathay", "guangfa", "dacheng"];
const REGIMES = [
  { from: "2015-01-01", through: "2023-08-31", product: "original_index_fund" },
  { from: "2023-09-01", through: "2026-09-10", product: "etf_feeder" }
];
const addMonths = (date, offset) => {
  const month = new Date(date);
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().slice(0, 10);
};

function scoreBlock(market, rows, from, through, fundingThrough = through) {
  const depths = priorDrawdowns(rows, market);
  const block = prepareBlock(rows, depths, from, through, LOT_CENTS, fundingThrough, [PAYDAY]);
  if (!block.months) return null;
  const score = block.price(THRESHOLD_BPS);
  const [ledger] = block.executionLedger(THRESHOLD_BPS);
  if (!score || ledger?.principal !== block.months * LOT_CENTS || block.mark > through) {
    throw new Error("Day-28 timing requires equal deployed principal and a mark within the same product regime");
  }
  const nav = new Map(rows.map((row) => [row.date, row.nav]));
  const costs = costExposure([ledger.fills.map((row) => ({ ...row, nav: nav.get(row.date) }))]);
  const gross = score.phaseEdges[PAYDAY];
  if (Math.abs(100 * (costs.candidateUnits / costs.earliestUnits - 1) - gross) > 1e-8) {
    throw new Error("Incremental fees must use the same funds and fills as the original strategy");
  }
  const movedFraction = costs.movedUnits / costs.earliestUnits;
  const perCent = costs.unitsPerFlatCent / costs.earliestUnits;
  return { months: block.fundingMonths, mark: block.mark, grossPercent: gross, extraOrderDates: costs.extraDates,
    breakEvenAddedPriceBps: gross > 0 ? breakEvenPremium(gross, movedFraction) : null,
    breakEvenPerExtraOrderCents: gross > 0 && perCent > 0 ? gross / (100 * perCent) : null,
    netAt10Bps: netEdge(gross, movedFraction, perCent, 10, 0),
    netAt10CentsPerExtraOrder: netEdge(gross, movedFraction, perCent, 0, 10) };
}

function threeFundRows({ cathay, guangfa, dacheng, from, through }) {
  const paired = pairedFundCalendars({ reference: cathay, other: guangfa, from, through });
  const { calendar, rows } = pairedFundCalendars({ reference: paired.rows[0], other: dacheng, from, through });
  if (calendar.at(-1) !== through) throw new Error("Require checked three-fund endpoint for each legal regime");
  const common = new Set(calendar);
  return [rows[0], paired.rows[1].filter(({ date }) => common.has(date)), rows[1]];
}

function adjudicate(regime, market, funds, { includeCutoff, includePlacebo, includeArrivalSpread }) {
  const { from, through } = regime;
  const rows = threeFundRows({ ...funds, from, through });
  const price = (start, fundingEnd = through) => {
    const values = rows.map((one) => scoreBlock(market, one, start, through, fundingEnd));
    if (values.some((row) => row?.mark !== values[0]?.mark ||
        JSON.stringify(row?.months) !== JSON.stringify(values[0]?.months))) {
      throw new Error("A change in NAV must not change the funding months or settlement");
    }
    if (!values[0]) return null;
    return { from: start, mark: values[0].mark, fundingMonths: values[0].months,
      funds: Object.fromEntries(values.map(({ months, mark, ...score }, i) => [FUNDS[i], score])) };
  };
  const full = price(from);
  if (!full) throw new Error("Require mature funding months in each regime");
  const windows = [];
  for (let start = from; addMonths(start, 12) <= through;) {
    const until = addMonths(start, 12);
    const result = price(start, new Date(Date.parse(until) - 86_400_000).toISOString().slice(0, 10));
    if (result?.fundingMonths.length !== 12) break;
    windows.push(result);
    start = addMonths(result.mark.slice(0, 7) + "-01", 1);
  }
  const result = { ...regime, commonDealingDays: rows[0].length, full, disjointTwelveMonthWindows: windows };
  if (includeCutoff) {
    const { byFund, ...scope } = auditDay28Cutoff({ market, navs: rows, from, through, payday: PAYDAY, thresholdBps: THRESHOLD_BPS });
    const onTime = price(from, scope.fundingMonths.at(-1) + "-" + PAYDAY);
    if (JSON.stringify(scope.fundingMonths) !== JSON.stringify(onTime.fundingMonths) ||
        byFund.some(({ steady }, i) => Math.abs(steady[0].edgeVsSameAccessEarliestPercent -
          onTime.funds[FUNDS[i]].grossPercent) > 1e-8)) {
      throw new Error("On-time fills must reproduce the original fixed day-28 replay on the common mature months");
    }
    result.cutoff = { ...scope, funds: Object.fromEntries(FUNDS.map((fund, i) => [fund, byFund[i]])) };
  }
  if (includePlacebo) {
    const placebo = auditDay28Placebo({ market, navs: rows, from, through, payday: PAYDAY, thresholdBps: THRESHOLD_BPS });
    if (placebo.mark !== full.mark || JSON.stringify(placebo.fundingMonths) !== JSON.stringify(full.fundingMonths) ||
        [placebo.reassignAllWithinYear, placebo.sameDelayedMonthsWithinYear].some(({ byFund }) =>
          byFund.some(({ actualPercent }, i) => Math.abs(actualPercent - full.funds[FUNDS[i]].grossPercent) > 1e-8))) {
      throw new Error("Blinding timing decisions must leave the original event ledger and benchmark intact");
    }
    const named = ({ byFund, ...control }) => ({
      ...control, funds: Object.fromEntries(FUNDS.map((fund, i) => [fund, byFund[i]]))
    });
    result.placebo = { fundingMonths: placebo.fundingMonths, mark: placebo.mark, delayedLots: placebo.delayedLots,
      reassignAllWithinYear: named(placebo.reassignAllWithinYear),
      sameDelayedMonthsWithinYear: named(placebo.sameDelayedMonthsWithinYear) };
  }
  if (includeArrivalSpread) {
    const { byFund, ...scope } = auditDay28ArrivalSpread({ market, navs: rows, from, through, payday: PAYDAY,
      thresholdBps: THRESHOLD_BPS });
    if (JSON.stringify(scope.fundingMonths) !== JSON.stringify(full.fundingMonths) ||
        byFund.some((fees, i) => Math.abs(fees[0].steady[0] - full.funds[FUNDS[i]].grossPercent) > 1e-8)) {
      throw new Error("The arrival-spread diagnostic must reproduce the original unshifted lot book");
    }
    result.arrivalSpread = { ...scope, funds: Object.fromEntries(FUNDS.map((fund, i) => [fund, byFund[i]])) };
  }
  return result;
}

function auditDay28Transfer({ market, cathay, guangfa, dacheng, includeCutoff = false, includePlacebo = false,
  includeNearHigh = false, includeArrivalSpread = false }) {
  const funds = { cathay, guangfa, dacheng };
  const result = { scope: "fixed_natural_payday_historical_third_fund_nav_not_prospective",
    payday: PAYDAY, thresholdBps: THRESHOLD_BPS, shareCode: "000834",
    regimes: REGIMES.map((regime) => adjudicate(regime, market, funds, { includeCutoff, includePlacebo, includeArrivalSpread })) };
  if (includeNearHigh) {
    const build = ({ from, through }) => buildNearHighPanel({ market, navs: threeFundRows({ ...funds, from, through }),
      from, through, payday: PAYDAY, thresholdBps: THRESHOLD_BPS });
    const [original, feeder] = REGIMES.map(build);
    const before2020 = build({ from: original.from, through: "2019-12-31" });
    const since2020 = build({ from: "2020-01-01", through: original.through });
    if ([original, feeder].some(({ pullback, fundingMonths, mark }, i) => {
      const full = result.regimes[i].full;
      return JSON.stringify(fundingMonths) !== JSON.stringify(full.fundingMonths) || mark !== full.mark ||
        pullback.valuations.some(({ grossPercent }, j) => Math.abs(grossPercent - full.funds[FUNDS[j]].grossPercent) > 1e-8);
    })) throw new Error("Near-high gate needs to reproduce the original rule on identical receipts and final marks");
    result.nearHigh = [compareNearHighPanels(before2020, since2020, FUNDS), compareNearHighPanels(original, feeder, FUNDS)];
  }
  return result;
}

module.exports = { auditDay28Transfer, scoreBlock };
