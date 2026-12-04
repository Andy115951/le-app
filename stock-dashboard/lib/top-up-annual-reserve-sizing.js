const { annualChoiceMenu } = require("./top-up-annual-choice-ceiling");
const { fillTrace } = require("./top-up-burst-study");
const { earliestReceiptHeadroom } = require("./top-up-month-end-queue-gate");
const { priceTouchPaths } = require("./top-up-month-end-touch-cost");
const { pickFirstVisit, sameVisitBudget } = require("./top-up-once-yearly-wait");

const PERCENTAGES = [25, 75], WAIT = 5, INITIAL_MISS = 0.25, FLAT_CENTS = 10, EPS = 1e-8;

function splitEligible({ available, pendingBefore, minimum }, lot, percent) {
  const tail = Math.floor(lot * percent / 100);
  return pendingBefore === 0 && available >= lot && Math.min(tail, lot - tail) >= minimum;
}

function startAnnualReserveSizing(months, lot, protocol) {
  if (protocol.reservePercent !== 50 || !Number.isInteger(months) || months < 1 || months > 12) {
    throw new Error("Use the same half-lot benchmark and a single funding year");
  }
  const count = 2 ** months, seen = new Set(), paths = [];
  const changes = PERCENTAGES.map((percent) => ({ percent, variant: { ...protocol, reservePercent: percent } }));
  return {
    add(mask, plan) {
      if (!Number.isInteger(mask) || mask < 0 || mask >= count || seen.has(mask)) throw new Error("Need every original cutoff path once");
      seen.add(mask);
      const arrivals = earliestReceiptHeadroom(plan, lot), baseline = fillTrace(plan, lot, protocol);
      if (arrivals.length !== months) throw new Error("Preserve the same funded months");
      const missed = mask.toString(2).replace(/0/g, "").length;
      const weight = baseline.markedFundCents * INITIAL_MISS ** missed * (1 - INITIAL_MISS) ** (months - missed);
      const byPercent = Object.fromEntries(changes.map(({ percent, variant }) => {
        const offers = arrivals.map((row) => ({ eligible: splitEligible(row, lot, percent) }));
        const cache = new Map();
        const price = (selected, lag) => {
          const key = selected + ":" + lag;
          if (!cache.has(key)) {
            const lags = offers.map((_, i) => i === selected ? lag : 0);
            const actual = fillTrace(plan, lot, variant, lags);
            const result = priceTouchPaths(plan, lot, variant, lags, false).planned;
            if (selected < 0 && (baseline.markedFundCents !== actual.markedFundCents || baseline.invested !== actual.invested)) {
              throw new Error("Reserve sizing cannot change earliest execution");
            }
            cache.set(key, { edge: result ? result.netPercent - result.dates.newExtraFillDates.costSlopePointsPerCent * FLAT_CENTS : null,
              shape: sameVisitBudget(baseline.amounts, actual.amounts) });
          }
          return cache.get(key);
        };
        const menu = annualChoiceMenu(offers, price, WAIT);
        const blind = pickFirstVisit(offers, () => true);
        const first = price(blind, blind < 0 ? 0 : WAIT);
        return [percent, { menu, first, eligibleOffers: offers.filter(({ eligible }) => eligible).length }];
      }));
      paths.push({ weight, byPercent });
    },
    report() {
      if (paths.length !== count) throw new Error("Do not report a partial cutoff path set");
      return Object.fromEntries(PERCENTAGES.map((percent) => {
        const rows = paths.map(({ weight, byPercent }) => ({ weight, ...byPercent[percent] }));
        const total = rows.reduce((sum, { weight }) => sum + weight, 0);
        const mean = (value, complete) => complete && total > 0 ?
          rows.reduce((sum, row) => sum + row.weight * value(row), 0) / total : null;
        const menuComplete = rows.every(({ menu }) => menu !== null);
        const blindComplete = rows.every(({ first }) => first.shape.compatible && Number.isFinite(first.edge));
        const blind = mean(({ first }) => first.edge, blindComplete);
        const flexible = mean(({ menu }) => menu.bestFlexible.edge, menuComplete);
        if (Number.isFinite(blind) && Number.isFinite(flexible) && blind > flexible + EPS) {
          throw new Error("The flexible sizing ceiling must contain its same-ratio blind rule");
        }
        return [percent, { paths: count, pathsWithEligibleOffer: rows.filter(({ eligibleOffers }) => eligibleOffers > 0).length,
          weightedFixedFiveBestPercent: mean(({ menu }) => menu.bestFixed.edge, menuComplete),
          weightedFlexibleBestPercent: flexible, weightedBlindPercent: blind }];
      }));
    }
  };
}

function compareAnnualSizes(byDay) {
  const entries = Object.entries(byDay);
  return Object.fromEntries(PERCENTAGES.map((ratio) => {
    const candidates = Object.fromEntries(entries.map(([day, { half, sizes }]) => {
      const changed = sizes[ratio];
      const all = [changed.weightedFlexibleBestPercent, changed.weightedBlindPercent, half.flexibleVsEarliestPercent, half.blindVsEarliestPercent];
      return [day, { ...changed,
        flexibleIncrementVsHalfPoints: all.every(Number.isFinite) ? all[0] - all[2] : null,
        flexibleVsAllControlsPoints: all.every(Number.isFinite) ? all[0] - Math.max(0, all[1], all[3]) : null,
        blindVsHalfAndEarliestPoints: all.every(Number.isFinite) ? all[1] - Math.max(0, all[3]) : null }];
    }));
    const min = (key) => {
      const values = Object.values(candidates).map((row) => row[key]);
      return values.length === 3 && values.every(Number.isFinite) ? Math.min(...values) : null;
    };
    return [ratio, { byDay: candidates, weakestFlexibleVsAllControlsPoints: min("flexibleVsAllControlsPoints"),
      weakestBlindVsHalfAndEarliestPoints: min("blindVsHalfAndEarliestPoints") }];
  }));
}

module.exports = { splitEligible, startAnnualReserveSizing, compareAnnualSizes };
