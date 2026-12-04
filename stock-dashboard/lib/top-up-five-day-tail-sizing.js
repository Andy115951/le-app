const { fillTrace } = require("./top-up-burst-study");
const { fitRelativeCheckpointYear, waitDecision } = require("./top-up-five-day-relative-fit");
const { recheckWaits } = require("./top-up-five-day-wait-recheck");
const { trainingLots, fitDirectEntryYear, directEntryChoices } = require("./top-up-five-day-direct-entry");
const { auditRobustCeiling } = require("./top-up-five-day-robust-ceiling");
const { FIVE_YEAR_START, auditSixtyMonthStudy } = require("./top-up-five-day-sixty-month");

const TAILS = [25, 50, 75, 100];
const PAYDAYS = [1, 14, 28];

function fillActivity({ rows, deposits, endIndex, budgetCents, protocol }) {
  if (!deposits.length || !(budgetCents > 0)) throw new Error("Fill activity requires funded lots");
  const activity = { lots: deposits.length, changed: { waitOne: 0, waitFive: 0 }, shiftedCents: { waitOne: 0, waitFive: 0 } };
  for (const [j, { index }] of deposits.entries()) {
    const stop = deposits[j + 1]?.index ?? endIndex + 1;
    const plan = rows.slice(index, stop).map((row, i) => ({ ...row, i, deposit: i === 0 }));
    const earliest = fillTrace(plan, budgetCents, protocol, [0]);
    for (const [key, lag] of [["waitOne", 1], ["waitFive", 5]]) {
      const trace = fillTrace(plan, budgetCents, protocol, [lag]);
      if ([earliest, trace].some(({ invested }) => invested !== budgetCents)) return { status: "unmatched_principal" };
      const moved = trace.amounts.reduce((acc, n, i) => acc + Math.max(0, n - earliest.amounts[i]), 0);
      activity.changed[key] += Number(moved > 0);
      activity.shiftedCents[key] += moved;
    }
  }
  return { status: "priced", lots: activity.lots, changed: activity.changed,
    shiftedPrincipalPercent: Object.fromEntries(Object.entries(activity.shiftedCents)
      .map(([key, cents]) => [key, 100 * cents / (deposits.length * budgetCents)])) };
}

function policyPaths({ rows, deposits, features, checkpointAt, directAt }) {
  const first = deposits.map(({ date }) => waitDecision("withRelative", features.get(date), checkpointAt(date).initial));
  const checkpoint = recheckWaits(rows, deposits, first, ({ date }, original, pass) =>
    waitDecision("withRelative", features.get(date), checkpointAt(original.date).checkpoints[pass - 1]) > 0).lags;
  const direct = deposits.map(({ date }, i) => directEntryChoices(directAt(date), features.get(date), checkpoint[i] > 0));
  return { checkpoint, priceDirect: direct.map(({ priceDirect }) => priceDirect), volDirect: direct.map(({ volDirect }) => volDirect) };
}

function compareSizingPaths(reservePercent, retrained, halfTrained) {
  if (reservePercent === 50) return retrained;
  return { ...retrained, halfFitCheckpoint: halfTrained.checkpoint, halfFitPrice: halfTrained.priceDirect,
    halfFitVol: halfTrained.volDirect };
}

function auditTailSizing({ training, transfer, cathayMonths, southernMonths, cathayFeatures, southernFeatures, budgetCents,
  protocol, vxn, vix, halfSizedStudy, halfSizedPlans }) {
  if (!cathayMonths.length || !southernMonths.length || protocol.reservePercent !== 50 || !halfSizedStudy || !halfSizedPlans) {
    throw new Error("Tail sizing needs the complete matched half-lot and two fund panels");
  }
  const endIndex = southernMonths.at(-1).markIndex;
  const yearOf = (date) => Number(date.slice(0, 4));
  const trainingFunding = cathayMonths.filter(({ start }) => start >= FIVE_YEAR_START);
  if (!trainingFunding.length) throw new Error("Need eligible Cathay evaluation dates");
  const years = new Set([...trainingFunding, ...southernMonths].flatMap(({ deposits }) => deposits.map(({ date }) => yearOf(date))));
  return { scope: "historical_ratio_sensitivity_same_funded_principal_not_share_allocation_advice", outcomes: TAILS.map((reservePercent) => {
    const sizing = { ...protocol, reservePercent };
    const build = () => {
      if (reservePercent === 50) return halfSizedPlans;
      const models = new Map([...years].map((year) =>
        [year, fitRelativeCheckpointYear({ ...training, vxn, vix, protocol: sizing, budgetCents, year })]));
      const labels = trainingLots(training.rows, cathayMonths, cathayFeatures, budgetCents, sizing);
      const books = new Map([...years].map((year) => [year, fitDirectEntryYear(labels, year)]));
      return (rows, features, deposits) => policyPaths({ rows, features, deposits,
        checkpointAt: (date) => models.get(yearOf(date)), directAt: (date) => books.get(yearOf(date)) });
    };
    const sizedPaths = build();
    const paths = (rows, features, deposits) => compareSizingPaths(reservePercent,
      sizedPaths(rows, features, deposits), reservePercent === 50 ? null : halfSizedPlans(rows, features, deposits));
    const cathay = reservePercent === 50 ? halfSizedStudy :
      auditSixtyMonthStudy({ rows: training.rows, months: cathayMonths, before: transfer.from, budgetCents, protocol: sizing,
        buildLags: (deposits) => paths(training.rows, cathayFeatures, deposits) });
    const southern = Object.fromEntries(PAYDAYS.map((day, j) => {
      const deposits = southernMonths.map((m) => m.deposits[j]);
      const input = { rows: transfer.rows, endIndex, deposits, budgetCents, protocol: sizing };
      const fixedPlans = paths(transfer.rows, southernFeatures, deposits);
      return [day, { fills: fillActivity(input), replay: auditRobustCeiling(input, { waitCaps: { threeWaits: 3 }, fixedPlans }) }];
    }));
    const cathayActivity = Object.fromEntries(PAYDAYS.map((day, j) => [day, fillActivity({ rows: training.rows,
      deposits: trainingFunding.map((m) => m.deposits[j]), endIndex: trainingFunding.at(-1).markIndex, budgetCents, protocol: sizing })]));
    return { reservePercent, cathay: { ...cathay, activity: cathayActivity }, southern };
  }) };
}

module.exports = { fillActivity, policyPaths, compareSizingPaths, auditTailSizing };
