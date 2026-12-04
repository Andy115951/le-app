const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { fundedPlan } = require("./top-up-normalized-drop");
const { trailingDirection } = require("./top-up-five-day-regime");
const { replayStoppingRule } = require("./top-up-sequential-stop");
const { omitKnownMismatches, alignMarketCalendar } = require("./top-up-return-basis");
const { pairedHoldoutCalendar } = require("./top-up-five-day-transfer");
const { fitSequentialCashControl, compareSequentialCashControl } = require("./top-up-sequential-cash-control");
const { lockedDepthAtArrival } = require("./top-up-short-drawdown-attribution");
const { replayDepthStop } = require("./top-up-depth-conditioned-stop");

const PAYDAYS = [1, 7, 14, 21, 28];
const END = "2014-12-31";
const EXCLUDED = ["2001-01-01", "2002-01-29"];
const TRAINING = { pre2000: ["1990-01-01", "1999-12-31"], pre2008: ["1998-01-01", "2007-12-31"] };
const EVALUATIONS = { pre2000: { years2000to2002: ["2000-01-01", "2002-12-31"], years2003to2007: ["2003-01-01", "2007-12-31"] },
  pre2008: { years2008to2009: ["2008-01-01", "2009-12-31"], years2010to2014: ["2010-01-01", END] } };
const TRANSFER = ["2011-01-01", END];

function matchedPlanIdentity(plans) {
  const dated = (plan) => plan.map(({ date, deposit, headroom, minOrderCents, priorCloseDate }) =>
    [date, deposit, headroom, minOrderCents, priorCloseDate]);
  const first = JSON.stringify(dated(plans[0]));
  if (!plans.every((p) => JSON.stringify(dated(p)) === first)) throw new Error("Valuation comparison must hold dates, cash flows and capacity fixed");
}

function buildSequentialVintages({ market, gross, cathay, protocol, includeCashDurationControl = false, includeDepthConditioning = false }) {
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) throw new Error("Use the original half-lot and day-22 comparison");
  const paired = omitKnownMismatches({ market, gross }, EXCLUDED, 2000, END);
  market = paired.market;
  const indexNav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const grossNav = alignMarketCalendar(market, paired.gross, 2000, END);
  const direction = trailingDirection(market);
  const depthAt = includeDepthConditioning ? lockedDepthAtArrival(market) : null;
  const daily = (nav, [from, through]) => reserveModeledDca(attachShortWaitSignals(
    prepareSouthernDealing({ market, nav, from, through, protocol }).rows, market), protocol.ordinaryCents, 20000, 100);
  const transfer = pairedHoldoutCalendar(market, { indexClose: indexNav, indexGross: grossNav, cathay }, ...TRANSFER);
  const develop = Object.fromEntries(Object.entries(TRAINING).map(([key, block]) => [key, daily(indexNav, block)]));
  const evaluate = Object.fromEntries(Object.entries(EVALUATIONS).map(([vintage, periods]) => [vintage, Object.fromEntries(
    Object.entries(periods).map(([period, block]) => [period, { indexClose: daily(indexNav, block), indexGross: daily(grossNav, block) }]))]));
  evaluate.pre2008.fundTransfer2011to2014 = Object.fromEntries(Object.entries(transfer.nav).map(([basis, nav]) => [basis, daily(nav, TRANSFER)]));
  const plan = (rows, day) => fundedPlan(rows, fundingDates(rows, day).flatMap((lot) => rows[lot.index + protocol.waitSessions] ?
    [{ ...lot, end: lot.index + protocol.waitSessions }] : []));
  const vt = (vintage, day) => {
    const windows = Object.entries(evaluate[vintage]).map(([period, bases]) => {
      const plans = Object.fromEntries(Object.entries(bases).map(([key, rows]) => [key, plan(rows, day)]));
      matchedPlanIdentity(Object.values(plans));
      return [period, plans];
    });
    const named = Object.fromEntries(windows.flatMap(([period, plans]) => Object.entries(plans).map(([basis, p]) => [`${period}:${basis}`, p])));
    const trainPlan = plan(develop[vintage], day);
    const fit = replayStoppingRule(trainPlan, named, direction, protocol);
    if (fit.status !== "trained") return fit;
    const { evaluations, ...training } = fit;
    const cashControlFit = includeCashDurationControl ? fitSequentialCashControl(trainPlan, fit.model, direction, protocol) : null;
    const depth = depthAt ? replayDepthStop(trainPlan, named, direction, depthAt, protocol, fit) : null;
    return { ...training, ...(cashControlFit ? { cashControlFit } : {}), ...(depth ? { depthConditioned: depth } : {}),
      evaluations: Object.fromEntries(windows.map(([period, plans]) => [period,
      Object.fromEntries(Object.entries(plans).map(([basis, current]) => {
        const original = evaluations[`${period}:${basis}`];
        const cashControl = cashControlFit ? compareSequentialCashControl(cashControlFit, current, fit.model, direction, protocol) : null;
        if (cashControl?.status === "priced" && (original.status !== "priced" || original.principalCents !== cashControl.principalCents ||
            original.mark !== cashControl.mark || Math.abs(original.policies.sequential.edgeVsEarliestPercent - cashControl.sequentialEdgeVsEarliestPercent) > 1e-8)) {
          throw new Error("Cash-duration sensitivity must reproduce the same sequential replay");
        }
        return [basis, { ...original, ...(cashControl ? { cashControl } : {}) }];
      }))])) };
  };
  return { scope: "early_vintage_chronological_proxy_and_same_market_fund_transfer_not_prospective", through: END,
    trainingPeriods: TRAINING, evaluationPeriods: EVALUATIONS, fundTransferPeriod: TRANSFER, excludedDates: EXCLUDED,
    paydays: Object.fromEntries(PAYDAYS.map((day) => [day, Object.fromEntries(Object.keys(TRAINING).map((vintage) =>
      [vintage, vt(vintage, day)]))])) };
}

module.exports = { buildSequentialVintages, matchedPlanIdentity };
