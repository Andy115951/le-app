const { prepareLots, auditRobustCeiling } = require("./top-up-five-day-robust-ceiling");
const { fitDirectEntryYear } = require("./top-up-five-day-direct-entry");
const { chooseWait } = require("./top-up-entry-payoff");
const { FIVE_YEAR_START, auditSixtyMonthStudy } = require("./top-up-five-day-sixty-month");

const LAGS = [0, 1, 2, 3, 4, 5];
const PAYDAYS = [1, 14, 28];
const TARGETS = ["normal", "balanced", "worst"];
const POLICIES = {
  normalPrice: ["normal", "price", false],
  normalVol: ["normal", "withRelative", false],
  balancedVol: ["balanced", "withRelative", false],
  balancedMeanOnly: ["balanced", "withRelative", true],
  worstPrice: ["worst", "price", false],
  worstVol: ["worst", "withRelative", false]
};

function buildStressLabels({ rows, months, features, budgetCents, protocol }) {
  return months.flatMap(({ deposits, markIndex }) => {
    const usableOn = rows[markIndex + 2]?.date;
    if (!usableOn) return [];
    return deposits.flatMap((deposit) => {
      const x = features.get(deposit.date);
      if (!x) return [];
      const lots = prepareLots({ rows, deposits: [deposit], endIndex: markIndex, budgetCents, protocol }, 1);
      if (!lots) return [];
      const [{ base, deltas, outages }] = lots;
      const normal = deltas.map((v) => 100 * v / base);
      const worst = normal.map((v, lag) => Math.min(v, ...outages.map((p) => 100 * p.deltas[lag] / p.base)));
      return [{ date: deposit.date, usableOn, features: x, labels: { normal, worst,
        balanced: normal.map((v, lag) => (v + worst[lag]) / 2) } }];
    });
  });
}

function fitStressYears(labels, years) {
  const data = Object.fromEntries(TARGETS.map((key) => [key, labels.map((row) => ({ ...row, y: row.labels[key] }))]));
  return new Map([...years].map((year) => [year, Object.fromEntries(TARGETS.map((key) =>
    [key, fitDirectEntryYear(data[key], year)]))]));
}

function stressChoices(books, features) {
  return Object.fromEntries(Object.entries(POLICIES).map(([key, [target, predictor, interceptOnly]]) => {
    const model = books?.[target]?.[predictor];
    return [key, model && features ? chooseWait(model, features[predictor], 0, interceptOnly, LAGS) : 0];
  }));
}

function auditStressTrained({ training, transfer, cathayMonths, southernMonths, cathayFeatures, southernFeatures, budgetCents, protocol }) {
  const endIndex = southernMonths.at(-1)?.markIndex;
  if (endIndex === undefined || !cathayMonths.length || protocol.reservePercent !== 50) {
    throw new Error("Stress-training sensitivity needs the matched Cathay and Southern half-lot control");
  }
  const yearOf = (date) => Number(date.slice(0, 4));
  const funded = cathayMonths.filter(({ start }) => start >= FIVE_YEAR_START);
  const years = new Set([...funded, ...southernMonths].flatMap(({ deposits }) => deposits.map(({ date }) => yearOf(date))));
  return { scope: "historical_stress_trained_labels_no_live_transfer", outcomes: [50, 100].map((reservePercent) => {
    const sizing = { ...protocol, reservePercent };
    const labels = buildStressLabels({ rows: training.rows, months: cathayMonths, features: cathayFeatures, budgetCents, protocol: sizing });
    const books = fitStressYears(labels, years);
    const paths = (features, deposits) => {
      const chosen = deposits.map(({ date }) => stressChoices(books.get(yearOf(date)), features.get(date)));
      return Object.fromEntries(Object.keys(POLICIES).map((key) => [key, chosen.map((row) => row[key])]));
    };
    const cathay = auditSixtyMonthStudy({ rows: training.rows, months: cathayMonths, before: transfer.from, budgetCents, protocol: sizing,
      buildLags: (deposits) => paths(cathayFeatures, deposits), revertOnce: ["worstVol"] });
    const cathayDecisions = Object.fromEntries(PAYDAYS.map((day, j) => [day,
      Object.fromEntries(Object.entries(paths(cathayFeatures, funded.map((month) => month.deposits[j])))
        .map(([key, lags]) => [key, lags.filter(Boolean).length]))]));
    const southern = Object.fromEntries(PAYDAYS.map((day, j) => {
      const deposits = southernMonths.map((month) => month.deposits[j]);
      return [day, auditRobustCeiling({ rows: transfer.rows, endIndex, deposits, budgetCents, protocol: sizing },
        { onlyThreshold: true, waitCaps: {}, fixedPlans: paths(southernFeatures, deposits), revertOnce: ["worstVol"] })];
    }));
    return { reservePercent, cathay, cathayDecisions, evaluatedCathayMonths: funded.length,
      annualTraining: Object.fromEntries([...books].map(([year, { normal }]) =>
        [year, normal && { matureLots: normal.trainingLots, lastUsableOn: normal.lastUsableOn }])), southern };
  }) };
}

module.exports = { buildStressLabels, fitStressYears, stressChoices, auditStressTrained };
