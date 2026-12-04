const { replayNoticeAccess } = require("./top-up-day28-neighbor-labels");
const { MODELED_CAP_CENTS } = require("./top-up-capacity-training-labels");

const POLICIES = ["directTenBps", "scaledDirectTenBps"];
const FUNDS = ["cathay", "guangfa", "dacheng"];
const LOT = 80000;

function attributionPath(earlierFund, laterFundFixedCap, laterSouthernFixedCap, laterSouthernAnnounced) {
  if (![earlierFund, laterFundFixedCap, laterSouthernFixedCap, laterSouthernAnnounced].every(Number.isFinite)) return null;
  return {
    earlierFund, laterFundFixedCap, laterSouthernFixedCap, laterSouthernAnnounced,
    differencesPoints: {
      laterCohortAndDealingCalendar: laterFundFixedCap - earlierFund,
      replaceFundValuation: laterSouthernFixedCap - laterFundFixedCap,
      useAnnouncedCap: laterSouthernAnnounced - laterSouthernFixedCap,
      total: laterSouthernAnnounced - earlierFund
    }
  };
}

function auditVolatilityScaleAttribution({ rows, overlappingNavs, protocol, trainingThrough, policies, earlierHoldout }) {
  if (!rows.length || FUNDS.some((fund) => !Array.isArray(overlappingNavs?.[fund]) || !overlappingNavs[fund].length) ||
      POLICIES.some((key) => typeof policies[key] !== "function" || !earlierHoldout[key])) {
    throw new Error("Need earlier held-out scores and original overlapping NAVs for the fixed wait policies");
  }
  const endpoint = [rows.at(-1).date, ...FUNDS.map((fund) => overlappingNavs[fund].at(-1).date)].sort()[0];
  const days = rows.filter(({ date }) => date <= endpoint);
  if (!days.length || days.at(-1).date !== endpoint) throw new Error("Need an exact common NAV endpoint");
  const replaceNav = (fund) => {
    const nav = new Map(overlappingNavs[fund].map(({ date, nav }) => [date, nav]));
    return days.map((row) => {
      const price = nav.get(row.date);
      if (!Number.isFinite(price) || price <= 0) throw new Error("Missing a Southern dealing date in " + fund + " NAV");
      return { ...row, nav: price };
    });
  };
  const choices = Object.fromEntries(POLICIES.map((key) => [key, policies[key]]));
  const replay = (calendar, fixedCap) => replayNoticeAccess({
    rows: fixedCap ? calendar.map((row) => ({ ...row, grossCents: MODELED_CAP_CENTS })) : calendar,
    protocol, from: days[0].date, trainingThrough, policies: choices, lots: [LOT]
  });
  const announced = replay(days, false), fixed = replay(days, true);
  const proxies = Object.fromEntries(FUNDS.map((fund) => [fund, replay(replaceNav(fund), true)]));
  if (!announced.byMissedCutoff) return { status: "no_matched_later_months" };
  const sameSet = (comparison) => JSON.stringify(comparison.months) === JSON.stringify(announced.months) && comparison.mark === announced.mark;
  if (![fixed, ...Object.values(proxies)].every(sameSet)) throw new Error("Attribution must preserve the later matched funding and mark");
  return { scope: "same_later_funding_decisions_not_causal_attribution", lotCents: LOT,
    fixedCapCents: MODELED_CAP_CENTS, modeledOpeningDays: days.length, mark: announced.mark, months: announced.months,
    byMissedCutoff: Object.fromEntries([0, 1].map((offset) => [offset, Object.fromEntries(POLICIES.map((key) => {
      const actual = announced.byMissedCutoff[offset][key];
      const earlier = earlierHoldout[key].byMissedCutoff[offset];
      const panels = Object.fromEntries([["southern", fixed], ...Object.entries(proxies)]
        .map(([fund, report]) => [fund, report.byMissedCutoff[offset][key]]));
      if (!Object.values(panels).every(({ waits }) => JSON.stringify(waits) === JSON.stringify(actual.waits))) {
        throw new Error("Changing valuation or capacity cannot change these cutoff-time choices");
      }
      return [key, { laterWaits: actual.waits.length, earlierWaits: earlier.waits.length, earlierMonths: earlierHoldout[key].months.length,
        funds: Object.fromEntries(FUNDS.map((fund) => [fund, attributionPath(
          earlier.funds[fund]?.netAt10BpsPercent, panels[fund].byLot[LOT]?.netAt10BpsPercent,
          panels.southern.byLot[LOT]?.netAt10BpsPercent, actual.byLot[LOT]?.netAt10BpsPercent)])) }];
    }))])) };
}

module.exports = { auditVolatilityScaleAttribution, attributionPath };
