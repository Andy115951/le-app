const { priorCloseFeatures, fitYearHeldCheckpoint, checkpointRelease } = require("./top-up-entry-payoff");
const { traceReviewAccess } = require("./top-up-review-round-access");
const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");

const FROM = "2015-01-01", LABEL_CEILING = "2014-12-18", DEADLINE = 5;
const targets = ["index", "nav"];
const margins = [0, 10];
const ids = targets.flatMap((basis) => margins.map((margin) => `${basis}:${margin}`));

function checkpointSamples(older, featureAt, prices, premiumBps) {
  const x = older.map(featureAt);
  if (prices.some((value) => !(Number.isFinite(value) && value > 0))) throw new Error("Missing matched price for learned release");
  return older.slice(0, -DEADLINE).map(({ date }, i) => ({
    date, markDate: older[i + DEADLINE].date, snapshots: x.slice(i, i + DEADLINE),
    y: [0, ...prices.slice(i + 1, i + DEADLINE + 1).map((price) =>
      50 * (prices[i] / price / (1 + premiumBps / 10000) - 1))]
  }));
}

function prepareLearnedRelease(market, trainingCalendar, premiumBps, includeRegimes = false) {
  const index = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const featureAt = priorCloseFeatures(market);
  const older = trainingCalendar.filter(({ date }) => date < LABEL_CEILING);
  if (new Set(older.slice(0, -DEADLINE).filter(({ date }, i) => date.slice(0, 4) === older[i + DEADLINE].date.slice(0, 4))
    .map(({ date }) => date.slice(0, 4))).size < 4) {
    return { status: "insufficient_training", labelCeiling: LABEL_CEILING };
  }
  const training = Object.fromEntries(targets.map((basis) => [basis, checkpointSamples(older, featureAt,
    older.map((row) => basis === "nav" ? row.nav : index.get(row.date)), premiumBps)]));
  const fits = new Map(ids.map((id) => {
    const [basis, bps] = id.split(":");
    const margin = Number(bps) / 100;
    const fit = fitYearHeldCheckpoint(training[basis], margin);
    if (fit.status !== "trained") throw new Error("Learned release needs four paired training years before 2015");
    return [id, { margin, rules: fit.crossFitted, trainingLots: fit.trainingLots }];
  }));
  const regimeTraining = includeRegimes && (() => {
    const rows = market.slice(252).flatMap(({ date }, i) => date < LABEL_CEILING
      ? [{ date, priorCloseDate: market[i + 251].date }] : []);
    const all = checkpointSamples(rows, featureAt, rows.map(({ date }) => index.get(date)), premiumBps);
    const deep = all.filter(({ snapshots }) => snapshots[0].at(-1) >= 15);
    return Object.fromEntries(Object.entries({ all, deep }).map(([name, samples]) => {
      for (const bps of margins) {
        const margin = bps / 100;
        const fit = fitYearHeldCheckpoint(samples, margin);
        if (fit.status === "trained") fits.set(`regime:${name}:${bps}`,
          { margin, rules: fit.crossFitted, trainingLots: fit.trainingLots });
      }
      const dated = samples.filter(({ date, markDate }) => date.slice(0, 4) === markDate.slice(0, 4));
      return [name, { trainingLots: dated.length, years: new Set(dated.map(({ date }) => date.slice(0, 4))).size,
        lastLabel: dated.at(-1)?.markDate ?? null }];
    }));
  })();
  const cache = new Map();
  const features = (row) => {
    if (row.date < FROM) throw new Error("Evaluation must start after learned release training");
    const key = row.date + "/" + row.priorCloseDate;
    if (!cache.has(key)) cache.set(key, featureAt(row));
    return cache.get(key);
  };
  const run = ({ span, receiptIndices }, entries, lot, protocol, id, frozen, forceInitialWait = false) => {
    const { margin, rules } = fits.get(id);
    const delays = receiptIndices.map((at, i) => {
      if (span[at].date < entries[i]) throw new Error("Receipt cannot precede its original opening");
      if (span[at].date !== entries[i]) return 0;
      if (!span[at + DEADLINE]) throw new Error("Learned receipt release needs a covered five-opening window");
      const snapshots = frozen ? Array(DEADLINE).fill(features(span[at])) : span.slice(at, at + DEADLINE).map(features);
      return checkpointRelease(rules, snapshots, margin, forceInitialWait ? 1 : 0);
    });
    return traceReviewAccess(span, receiptIndices.map((index) => ({ index })), lot, protocol, delays, delays.map(() => 50));
  };
  return { status: "trained", ids: [...fits.keys()], coreIds: ids, run, labelCeiling: LABEL_CEILING,
    ...(includeRegimes ? { regimeTraining } : {}), lastLabel: training.nav.at(-1)?.markDate,
    matchedTrainingLots: fits.values().next().value.trainingLots };
}

function auditLearnedRelease(panels, learned, selectedIds = learned.coreIds) {
  const score = (rows, id) => Object.fromEntries([0, 1, 2].map((n) => [n, exactMissBudget(rows, id, n)]));
  return { labelCeiling: learned.labelCeiling, lastLabel: learned.lastLabel, matchedTrainingLots: learned.matchedTrainingLots,
    reports: Object.fromEntries(Object.entries(panels).map(([name, rows]) => [name,
      Object.fromEntries(selectedIds.map((id) => {
        const lanes = rows.flatMap(({ lanes }) => lanes);
        return [id, { paths: lanes.length, waitChangedPaths: lanes.filter((lane) => lane[`changed:${id}`]).length,
          updatesChangedPaths: lanes.filter((lane) => lane[`updates:${id}`]).length,
          updated: score(rows, id), frozenFeatures: score(rows, `frozen:${id}`), incremental: score(rows, `increment:${id}`),
          onceHeld: { updated: score(rows, `held:${id}`), versusOneOpening: score(rows, `heldVsOne:${id}`),
            updatesChangedPaths: lanes.filter((lane) => lane[`heldUpdates:${id}`]).length,
            changedFromOneOpening: lanes.filter((lane) => lane[`heldChanged:${id}`]).length } }];
      })) ])) };
}

module.exports = { prepareLearnedRelease, auditLearnedRelease };
