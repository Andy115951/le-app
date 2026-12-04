const { fillTrace } = require("./top-up-burst-study");
const { earliestReceiptHeadroom } = require("./top-up-month-end-queue-gate");
const { priceTouchPaths } = require("./top-up-month-end-touch-cost");
const { tailReleaseLags, compareTailRelease } = require("./top-up-annual-tail-release");
const { annualChoiceMenu, annualStaticActionScores, summarizeAnnualChoiceMenus } = require("./top-up-annual-choice-ceiling");
const { auditAnnualCutoffSensitivity } = require("./top-up-annual-cutoff-sensitivity");
const { SIGNALS, CONTROLS, LATE_CONTROLS } = require("./top-up-annual-month-selection");

const POLICIES = ["blind", "nearHigh", "drop2", "fittedPrice"];
const WAIT = 5, FLAT_CENTS = 10, FIRST_MISS = 0.25, EPS = 1e-8;

function pickFirstVisit(offers, choose) {
  return offers.findIndex(({ eligible, row }, i) => eligible && choose(row, i));
}

function sameVisitBudget(base, actual, horizon = WAIT) {
  if (base.length !== actual.length) throw new Error("Match every modeled opening across both traces");
  const prefix = base.map(() => 0);
  let paid = 0, additions = 0, removals = 0, changedDays = 0, withinDelay = true;
  for (const [i, amount] of actual.entries()) {
    prefix[i] = (prefix[i - 1] ?? 0) + base[i];
    paid += amount;
    if (amount && !base[i]) additions++;
    if (!amount && base[i]) removals++;
    if (amount !== base[i]) changedDays++;
    if (paid > prefix[i] || paid < (prefix[i - horizon] ?? 0)) withinDelay = false;
  }
  return { additions, removals, changedDays, withinDelay,
    compatible: additions <= 1 && removals === 0 && withinDelay && paid === prefix.at(-1) };
}

function startAnnualVisitAudit(months, lot, protocol, signals) {
  if (!months.length || months.length > 12 || months.some((month) => month.slice(0, 4) !== months[0].slice(0, 4)) ||
      protocol.reservePercent !== 50) throw new Error("A single annual wait needs a settled funding year and a half-lot policy");
  const policies = signals.onlyMonthRules ? [...CONTROLS, ...SIGNALS] :
    [...POLICIES, ...(signals.includeAnnualReservation ? ["optionValue", "flatOptionValue"] : []),
      ...(signals.includeAnnualMonthRules ? ["skipOne", "skipTwo", "nearHighOrDrop2", "weakWeek"] : [])];
  const count = 2 ** months.length, profiles = Object.fromEntries(policies.map((key) => [key, []]));
  const seen = new Set(), menus = [], cutoffLanes = [];
  if (signals.compareTailReleases && typeof signals.closeAt !== "function") throw new Error("Need dated closes for adaptive releases");
  return {
    add(mask, plan) {
      if (!Number.isInteger(mask) || mask < 0 || mask >= count || seen.has(mask)) throw new Error("Need each original cutoff path");
      seen.add(mask);
      const headroom = earliestReceiptHeadroom(plan, lot), half = Math.floor(lot / 2);
      const receipts = plan.filter(({ deposit }) => deposit);
      if (receipts.length !== months.length) throw new Error("Need the same original monthly receipts across rules");
      const offers = receipts.map((row, i) => {
        const { available, minimum, pendingBefore } = headroom[i];
        return { row, eligible: pendingBefore === 0 && available >= lot && half >= minimum };
      });
      const baseline = fillTrace(plan, lot, protocol);
      if (signals.includeAnnualCutoffSensitivity) cutoffLanes.push({ mask, fundValue: baseline.markedFundCents });
      const misses = mask.toString(2).replace(/0/g, "").length;
      const weight = baseline.markedFundCents * FIRST_MISS ** misses * (1 - FIRST_MISS) ** (months.length - misses);
      const cache = new Map();
      const price = (selected, lag) => {
        const key = selected + ":" + lag;
        if (!cache.has(key)) {
          const lags = receipts.map((_, i) => i === selected ? lag : 0);
          const candidate = fillTrace(plan, lot, protocol, lags);
          const result = priceTouchPaths(plan, lot, protocol, lags, false).planned;
          const edge = result ? result.netPercent - result.dates.newExtraFillDates.costSlopePointsPerCent * FLAT_CENTS : null;
          const shape = sameVisitBudget(baseline.amounts, candidate.amounts);
          const extraPurchaseMonths = plan.flatMap(({ date }, i) => !baseline.amounts[i] && candidate.amounts[i] > 0 ?
            [date.slice(0, 7)] : []);
          cache.set(key, { edge, shape, lag, extraPurchaseMonths });
        }
        return cache.get(key);
      };
      for (const key of policies) {
        let skip = LATE_CONTROLS[key];
        const selected = pickFirstVisit(offers, (row, i) => skip === undefined ? signals.pick(row, months[i])[key] : skip-- === 0);
        const fixed = price(selected, selected < 0 ? 0 : WAIT);
        const lags = signals.compareTailReleases ? (selected < 0 ? { fixedOne: 0, dipOnePercent: 0, eitherOnePercent: 0 } :
          tailReleaseLags(plan, receipts[selected].i, signals.closeAt)) : null;
        const releases = lags && Object.fromEntries(Object.entries(lags).map(([name, lag]) => [name, price(selected, lag)]));
        profiles[key].push({ ...fixed, selected, weight, releases });
      }
      if (signals.includeAnnualChoiceCeiling) menus.push({
        weight, menu: annualChoiceMenu(offers, price, WAIT, signals.includeAnnualPhaseCeiling)
      });
    },
    report() {
      if (seen.size !== count) throw new Error("Cannot report a subset of initial cutoff paths");
      return { scope: "chronological_first_eligible_trigger_not_prospective", paths: count, waitDealingDays: WAIT,
        flatCostCentsPerAdditionalDate: FLAT_CENTS, hypotheticalInitialMissProbability: FIRST_MISS,
        ...(signals.compareTailReleases ? { releaseComparison: Object.fromEntries(Object.entries(profiles).map(([key, rows]) =>
          [key, compareTailRelease(rows, count)])) } : {}),
        ...(signals.includeAnnualChoiceCeiling ? { choiceCeiling: summarizeAnnualChoiceMenus(menus, profiles, months) } : {}),
        ...(signals.includeAnnualPhaseCeiling ? { staticChoices: annualStaticActionScores(menus, months, WAIT) } : {}),
        ...(signals.includeAnnualCutoffSensitivity ? { cutoffSensitivity: auditAnnualCutoffSensitivity(cutoffLanes, profiles, months.length) } : {}),
        rules: Object.fromEntries(Object.entries(profiles).map(([key, rows]) => {
          const covered = rows.filter(({ edge }) => edge !== null);
          const eligible = covered.filter(({ shape }) => shape.compatible);
          const selectedReceiptMonths = {};
          const additionalPurchaseMonths = {};
          for (const { selected } of rows) if (selected >= 0) {
            const month = months[selected];
            selectedReceiptMonths[month] = (selectedReceiptMonths[month] ?? 0) + 1;
          }
          for (const { extraPurchaseMonths } of covered) for (const month of extraPurchaseMonths) {
            additionalPurchaseMonths[month] = (additionalPurchaseMonths[month] ?? 0) + 1;
          }
          const denominator = covered.reduce((total, row) => total + row.weight, 0);
          const weighted = covered.length === count ? covered.reduce((total, row) =>
            total + row.weight * row.edge, 0) / denominator : null;
          return [key, { pathsChoosingWait: rows.filter(({ selected }) => selected >= 0).length, selectedReceiptMonths,
            additionalPurchaseMonths,
            pathsChangedDailyFills: covered.filter(({ shape }) => shape.changedDays > 0).length,
            fullyCoveredPaths: covered.length, sameVisitBudgetPaths: eligible.length,
            addedMoreThanOneDatePaths: covered.filter(({ shape }) => shape.additions > 1).length,
            removedOriginalDatePaths: covered.filter(({ shape }) => shape.removals > 0).length,
            exceededDelayPaths: covered.filter(({ shape }) => !shape.withinDelay).length,
            negativePaths: covered.filter(({ edge }) => edge < -EPS).length, positivePaths: covered.filter(({ edge }) => edge > EPS).length,
            weightedEdgePercent: weighted, weightedWithinBudgetPercent: eligible.length === count ? weighted : null,
            worstCoveredEdgePercent: covered.length ? Math.min(...covered.map(({ edge }) => edge)) : null }];
        })) };
    }
  };
}

module.exports = { pickFirstVisit, sameVisitBudget, startAnnualVisitAudit };
