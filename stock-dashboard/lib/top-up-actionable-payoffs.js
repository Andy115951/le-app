const { fillTrace } = require("./top-up-burst-study");
const { priceSparseFriction } = require("./top-up-day28-sparse-consensus");

const LAGS = [0, 1, 3, 5];
const ACTION_CAPS = [20000, 40000, 100000];
const ACTION_SPLITS = Object.freeze([25, 50, 75]);

function acceptsReserveSplit(protocol, allowReserveSweep) {
  return allowReserveSweep ? ACTION_SPLITS.includes(protocol.reservePercent) : protocol.reservePercent === 50;
}

function matchingActionCap(grossCents, lot, ordinaryCents) {
  if (ACTION_CAPS.includes(grossCents)) return grossCents;
  const max = ACTION_CAPS.at(-1);
  return grossCents >= max && max >= lot + ordinaryCents ? max : null;
}

function firstActionableDay(days, lot, protocol) {
  const immediate = lot - Math.floor(lot * protocol.reservePercent / 100);
  let spent = 0;
  for (let i = 0; i < LAGS.at(-1); i++) {
    const { headroom, minOrderCents } = days[i];
    const order = (balance) => Math.min(balance, headroom) >= minOrderCents ? Math.min(balance, headroom) : 0;
    const full = order(lot - spent);
    if (full !== order(immediate - spent)) return i;
    spent += full;
  }
  return null;
}

function postponeFromChoice(choice, lag) {
  return choice !== null && lag > 0 ? choice + lag : 0;
}

function annualUnitScales(prepared) {
  const aggregates = new Map();
  for (const { windows, baseline } of prepared) {
    const year = windows[0][0].date.slice(0, 4);
    if (!aggregates.has(year)) aggregates.set(year, baseline.map(() => ({ units: 0, lots: 0 })));
    baseline.forEach((fill, i) => {
      const acc = aggregates.get(year)[i];
      acc.units += fill.markedFundCents / windows[i].at(-1).nav;
      acc.lots++;
    });
  }
  return (year, i) => {
    const { units, lots } = aggregates.get(year)[i];
    return units / lots;
  };
}

function buildActionLabels({ navs, indices, featureAt, lot, protocol, markDelay, netTraining = false, unitTraining = false }) {
  if (unitTraining && !netTraining) throw new Error("Unit labels require the same net execution cost basis");
  const samples = { arrival: [], frozen: [], updated: [] };
  const prepared = indices.map((index) => {
    const windows = navs.map((rows) => rows.slice(index, index + markDelay + 1)
      .map((row, i) => ({ ...row, i, deposit: i === 0 })));
    if (windows.some((days) => days.length !== markDelay + 1)) throw new Error("Action labels must settle before training ends");
    const baseline = windows.map((plan) => fillTrace(plan, lot, protocol, [0]));
    if (baseline.some(({ invested }) => invested !== lot)) throw new Error("Action alternatives must deploy the same principal");
    return { windows, baseline };
  });
  const annualUnits = unitTraining ? annualUnitScales(prepared) : null;
  for (const { windows, baseline } of prepared) {
    const [days] = windows;
    const choice = firstActionableDay(days, lot, protocol);
    if (choice === null) throw new Error("Training needs a first actionable day for each matched monthly sample");
    const { date } = days[0], x = featureAt(days[0]), mark = days.at(-1).date;
    const y = (release) => LAGS.map((lag) => windows.reduce((sum, plan, i) => {
      const early = baseline[i];
      if (netTraining) {
        const priced = priceSparseFriction(plan, lot, protocol, [release(lag)], false);
        if (!priced) throw new Error("Action alternatives must deploy the same principal");
        // Convert a relative net payoff to excess units per typical lot in this fund and training year.
        const unitWeight = annualUnits ? (early.markedFundCents / plan.at(-1).nav) / annualUnits(date.slice(0, 4), i) : 1;
        return sum + priced.netAt10BpsPercent * unitWeight / windows.length;
      }
      const actual = fillTrace(plan, lot, protocol, [release(lag)]);
      if (actual.invested !== lot) throw new Error("Action alternatives must deploy the same principal");
      return sum + 100 * (actual.markedFundCents / early.markedFundCents - 1) / windows.length;
    }, 0));
    const afterChoice = y((lag) => postponeFromChoice(choice, lag));
    samples.arrival.push({ date, mark, x, y: y((lag) => lag) });
    samples.frozen.push({ date, mark, x, y: afterChoice });
    samples.updated.push({ date, mark, x: featureAt(days[choice]), y: afterChoice });
  }
  return samples;
}

function assertIsolatedActionableFills(plan, lot, protocol, lags) {
  const starts = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  if (starts.length !== lags.length) throw new Error("Actionable orders need matched funding starts");
  for (const [i, start] of starts.entries()) {
    const days = plan.slice(start, starts[i + 1]).map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
    if ([0, lags[i]].some((lag) => fillTrace(days, lot, protocol, [lag]).invested !== lot)) {
      throw new Error("Do not infer per-lot decision headroom when another extra lot overlaps or the last lot cannot settle");
    }
  }
}

function actionableBlockBounds(calendar, year, trainingYears, testYears) {
  const from = `${year}-01-01`, next = `${year + testYears}-01-01`;
  const train = calendar.filter((date) => date >= `${year - trainingYears}-01-01` && date < from);
  const test = calendar.filter((date) => date >= from && date < next);
  const monthCount = (days) => new Set(days.map((date) => date.slice(0, 7))).size;
  if (![trainingYears, testYears].every((n) => Number.isSafeInteger(n) && n > 0) ||
      monthCount(train) !== trainingYears * 12 || monthCount(test) !== testYears * 12) {
    throw new Error("Need complete chronological training and test years");
  }
  return { train: { from: `${year - trainingYears}-01-01`, through: train.at(-1) }, test: { from, through: test.at(-1) } };
}

const actionableAnnualBounds = (calendar, year, trainingYears) => actionableBlockBounds(calendar, year, trainingYears, 1);

module.exports = { LAGS, firstActionableDay, postponeFromChoice, buildActionLabels, assertIsolatedActionableFills,
  actionableAnnualBounds, actionableBlockBounds, ACTION_CAPS, matchingActionCap, ACTION_SPLITS, acceptsReserveSplit };
