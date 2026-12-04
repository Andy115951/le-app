const { fillTrace } = require("./top-up-burst-study");
const { fitPayoffs, chooseWait, estimatesForWait, bestWaitIndex } = require("./top-up-entry-payoff");
const { auditFillFriction } = require("./top-up-five-day-fill-friction");

const LAGS = [0, 1, 2, 3, 4, 5], FRICTION_BPS = 10;
const ARMS = ["priceDirect", "volDirect", "volAmongOriginal", "volDirectWithMargin"];
const CALIBRATED = { priceCalibrated: "price", volCalibrated: "withRelative" };
const EPS = 1e-8;

function trainingLots(rows, months, features, budgetCents, protocol) {
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  return months.flatMap(({ deposits, markIndex }) => {
    const usableOn = rows[markIndex + 2]?.date;
    if (!usableOn) return [];
    return deposits.flatMap(({ date, index }) => {
      const x = features.get(date);
      if (!x) return [];
      const plan = rows.slice(index, markIndex + 1).map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
      const fills = LAGS.map((lag) => fillTrace(plan, budgetCents, protocol, [lag]));
      if (fills.some(({ invested }) => invested !== budgetCents)) return [];
      const base = fills[0], nav = plan.at(-1).nav;
      const y = fills.map(({ markedFundCents, amounts }) => {
        const movedValue = amounts.reduce((sum, amount, j) => sum + Math.max(0, amount - base.amounts[j]) * nav / fee / plan[j].nav, 0);
        return 100 * ((markedFundCents - movedValue * FRICTION_BPS / (10000 + FRICTION_BPS)) / base.markedFundCents - 1);
      });
      return [{ date, usableOn, features: x, y }];
    });
  });
}

function fitDirectEntryYear(labels, year) {
  const from = `${year - 5}-01-01`, cutoff = `${year}-01-01`;
  const train = labels.filter(({ date, usableOn }) => date >= from && date < cutoff && usableOn < cutoff);
  if (new Set(train.map(({ date }) => date.slice(0, 4))).size < 3) return null;
  return { trainingLots: train.length, lastUsableOn: train.map(({ usableOn }) => usableOn).sort().at(-1),
    ...Object.fromEntries(["price", "withRelative"].map((key) => [key, fitPayoffs(train.map(({ date, features, y }) =>
      ({ date, x: features[key], y })), LAGS)])) };
}

function directEntryChoices(book, x, originalWait) {
  if (!book || !x) return Object.fromEntries(ARMS.map((key) => [key, 0]));
  const priceDirect = chooseWait(book.price, x.price, 0, false, LAGS);
  const volDirect = chooseWait(book.withRelative, x.withRelative, 0, false, LAGS);
  return { priceDirect, volDirect, volAmongOriginal: originalWait ? volDirect : 0,
    volDirectWithMargin: chooseWait(book.withRelative, x.withRelative, 0.10, false, LAGS) };
}

function positiveForecast(book, features, key) {
  if (!book || !features) return null;
  const estimates = estimatesForWait(book[key], features[key], false);
  const lag = bestWaitIndex(estimates);
  return lag ? { lag, band: estimates[lag] > 0.10 ? "higher" : "lower" } : null;
}

function buildPrequentialForecasts(labels) {
  // Each calibration outcome belongs to a prediction made by an earlier-only fit.
  const years = [...new Set(labels.map(({ date }) => Number(date.slice(0, 4))))];
  const fits = new Map(years.map((year) => [year, fitDirectEntryYear(labels, year)]));
  return labels.flatMap(({ date, usableOn, features, y }) => {
    const fit = fits.get(Number(date.slice(0, 4)));
    if (!fit) return [];
    return Object.values(CALIBRATED).flatMap((key) => {
      const prediction = positiveForecast(fit, features, key);
      return prediction ? [{ date, usableOn, key, band: prediction.band, edge: y[prediction.lag] }] : [];
    });
  });
}

function calibrateForecasts(forecasts, year) {
  const from = `${year - 5}-01-01`, cutoff = `${year}-01-01`;
  const available = forecasts.filter(({ date, usableOn }) => date >= from && date < cutoff && usableOn < cutoff);
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  return Object.fromEntries(Object.values(CALIBRATED).map((key) => [key, Object.fromEntries(["lower", "higher"].map((band) => {
    const monthly = new Map(), yearly = new Map();
    for (const { date, edge } of available.filter((row) => row.key === key && row.band === band)) {
      const month = date.slice(0, 7);
      if (!monthly.has(month)) monthly.set(month, []);
      monthly.get(month).push(edge);
    }
    for (const [month, edges] of monthly) {
      const y = month.slice(0, 4);
      if (!yearly.has(y)) yearly.set(y, []);
      yearly.get(y).push(mean(edges));
    }
    const edges = [...yearly.values()].map(mean);
    const averagePoints = edges.length ? mean(edges) : null;
    const weakestWithoutYearPoints = edges.length > 1 ?
      Math.min(...edges.map((_, i) => mean(edges.filter((__, j) => j !== i)))) : null;
    return [band, { months: monthly.size, years: edges.length, averagePoints, weakestWithoutYearPoints,
      permitsWait: monthly.size >= 12 && edges.length >= 3 && weakestWithoutYearPoints > EPS }];
  }))]));
}

function evaluateDirectEntry({ rows, deposits, endIndex, budgetCents, protocol, releasesByPolicy, features, books, calibration }) {
  const choose = deposits.map(({ date }, i) => directEntryChoices(books.get(Number(date.slice(0, 4))),
    features.get(date), releasesByPolicy.withRelative[i] > 0));
  const lagPlans = Object.fromEntries(ARMS.map((key) => [key, choose.map((row) => row[key])]));
  const calibratedLags = calibration && Object.fromEntries(Object.entries(CALIBRATED).map(([name, key]) =>
    [name, deposits.map(({ date }) => {
      const year = Number(date.slice(0, 4)), forecast = positiveForecast(books.get(year), features.get(date), key);
      return forecast && calibration.get(year)?.[key]?.[forecast.band]?.permitsWait ? forecast.lag : 0;
    })]));
  const input = { rows, deposits, endIndex, budgetCents, protocol };
  const priced = auditFillFriction({ ...input, strategies: { ...lagPlans, originalCheckpoint: releasesByPolicy.withRelative } });
  if (priced.status !== "priced") return { status: priced.status };
  const edgeAt = (result) => result.edgeVsEarliest.find(({ bps }) => bps === FRICTION_BPS).edgePercent;
  const report = (plans, auditResult, includeAttribution = false) => {
    if (auditResult.status !== "priced") return { status: auditResult.status };
    return { status: "priced", outcomes: Object.fromEntries(Object.entries(plans).map(([key, lags]) => {
      const audit = auditResult.results[key];
      const canceled = Object.fromEntries(lags.flatMap((lag, i) => !lag ? [] :
        [[String(i), lags.map((value, j) => i === j ? 0 : value)]]));
      const reverted = auditFillFriction({ ...input, strategies: canceled });
      const edge = edgeAt(audit);
      const pairedEffects = reverted.status === "priced" ? Object.values(reverted.results)
        .map((withoutWait) => edge - edgeAt(withoutWait)) : null;
      return [key, { waitMonths: lags.filter(Boolean).length, newWaitMonths: lags.filter((lag, i) => lag && !releasesByPolicy.withRelative[i]).length,
        movedPrincipalPercent: audit.movedPrincipalPercent, edgePercent: edge,
        worstAtMostOneReversionPercent: pairedEffects ? Math.min(edge, ...Object.values(reverted.results).map(edgeAt)) : null,
        ...(includeAttribution && pairedEffects ? { waitAttribution: {
          better: pairedEffects.filter((d) => d > EPS).length, worse: pairedEffects.filter((d) => d < -EPS).length,
          helpfulPoints: pairedEffects.reduce((sum, d) => sum + Math.max(0, d), 0),
          harmfulPoints: pairedEffects.reduce((sum, d) => sum + Math.max(0, -d), 0)
        } } : {}) }];
    })) };
  };
  const base = report(lagPlans, priced);
  return { ...base, coveredMonths: deposits.filter(({ date }) =>
    features.get(date) && books.get(Number(date.slice(0, 4)))).length,
    originalCheckpointPercent: edgeAt(priced.results.originalCheckpoint),
    ...(calibratedLags ? { calibration: {
      controls: report({ priceDirect: lagPlans.priceDirect, volDirect: lagPlans.volDirect }, priced, true).outcomes,
      ...report(calibratedLags, auditFillFriction({ ...input, strategies: calibratedLags }), true) } } : {}) };
}

module.exports = { trainingLots, fitDirectEntryYear, directEntryChoices, buildPrequentialForecasts, calibrateForecasts, evaluateDirectEntry };
