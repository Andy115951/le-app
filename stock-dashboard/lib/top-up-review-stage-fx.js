const { fxDirection, PUBLICATION_LAGS } = require("./top-up-five-day-fx");
const { scorePolicy, FILL_MENU } = require("./top-up-review-stage-fill-signal");

const EPS = 1e-8;
const PARENTS = FILL_MENU.filter(({ id, scope, signal }) =>
  id === "earliest" || (scope === "all" && ["blind", "drop2", "rise2"].includes(signal)));
const CANDIDATES = PARENTS.filter(({ percent }) => percent > 0).flatMap((rule) =>
  ["usdUp", "usdNotUp"].map((fxState) => ({ ...rule, parent: rule.id, id: `${rule.id}:${fxState}`, fxState })));
const FX_MENU = [...PARENTS, ...CANDIDATES.flatMap((rule) =>
  PUBLICATION_LAGS.map((fxBuffer) => ({ ...rule, id: `${rule.id}:${fxBuffer}`, fxBuffer })))];

function withStageFxStates(rows, rates) {
  // H.10 weekly publications stopped on 2006-05-22 and resumed in January 2009.
  const published = rates.filter(({ date }) => date < "2006-05-15" || date > "2009-01-31");
  const read = PUBLICATION_LAGS.map((buffer) => [buffer, fxDirection(published, buffer)]);
  return rows.map((row) => ({ ...row, fxStates: Object.fromEntries(read.map(([buffer, at]) => [buffer, at(row)])) }));
}

const pricedRounds = (rows) => rows.filter(({ fillSignalPaths }) => fillSignalPaths?.length && fillSignalPaths.every(Boolean));
const pairedRounds = (rows) => pricedRounds(rows).filter(({ fillSignalPaths }) => fillSignalPaths.every((path) =>
  FX_MENU.every(({ id }) => !path[id].missingFxDays)));

function panel(rows) {
  const priced = pricedRounds(rows);
  const paired = pairedRounds(priced);
  return { pairedRounds: paired.length, excludedMissingFx: priced.length - paired.length,
    incompleteBaseline: rows.length - priced.length,
    parents: Object.fromEntries(PARENTS.map(({ id }) => [id, scorePolicy(paired, id)])),
    gates: Object.fromEntries(CANDIDATES.map(({ id, parent }) => [id, { parent,
      buffers: Object.fromEntries(PUBLICATION_LAGS.map((buffer) => [buffer, scorePolicy(paired, `${id}:${buffer}`)])) }])) };
}

function fitChoices(fit, guard) {
  const choose = (choices) => {
    if (fit.pairedRounds < 4) return { id: "earliest", percent: 0 };
    return Object.entries(choices).reduce((best, [id, scores]) => {
      if (scores.some((s) => s.incompleteRounds || (guard && s.overdueRounds))) return best;
      const metric = guard ? "weakestWithOneRestoredPercent" : "weakestPercent";
      const percent = Math.min(...scores.map((s) => s[metric]));
      return percent > best.percent + EPS ? { id, percent } : best;
    }, { id: "earliest", percent: 0 });
  };
  return {
    frozenPriceOnly: choose(Object.fromEntries(Object.entries(fit.parents).map(([id, score]) => [id, [score]]))),
    frozenFx: choose(Object.fromEntries(Object.entries(fit.gates).map(([id, { buffers }]) => [id, Object.values(buffers)])))
  };
}

function auditStageFx(training, holdouts, includeWalk = false) {
  const fit = panel(training), later = Object.fromEntries(Object.entries(holdouts).map(([key, rows]) => [key, panel(rows)]));
  return { scope: "buffered_cny_per_usd_gate_same_baseline_and_receipts", publicationBufferDays: PUBLICATION_LAGS,
    ...fitChoices(fit, true), training: fit, holdouts: later,
    ...(includeWalk ? { walkForward: walkStageFx(training, holdouts) } : {}) };
}

function walkStageFx(training, holdouts) {
  if (!holdouts.ndxCapped) throw new Error("FX walk-forward needs the capped index training vintages");
  const history = pairedRounds([...training, ...holdouts.ndxCapped]);
  const evaluate = (round, priceId, fxId) => {
    const score = (id) => scorePolicy([round], id);
    const contrast = (id) => {
      const paths = round.fillSignalPaths.map((path) => [path[id], path[priceId]]);
      if (paths.some((pair) => pair.some(({ unsettledCents }) => unsettledCents))) return null;
      return Math.min(...paths.map(([candidate, price]) => candidate.edgePercent - price.edgePercent));
    };
    return { price: score(priceId), fx: Object.fromEntries(PUBLICATION_LAGS.map((buffer) => {
      const id = fxId === "earliest" ? fxId : `${fxId}:${buffer}`;
      return [buffer, { ...score(id), weakestPairedVsPricePercent: contrast(id) }];
    })) };
  };
  const mean = (values) => values.length && values.every(Number.isFinite) ?
    values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const summarize = (folds, variant) => {
    const chosen = folds.map((fold) => fold[variant]);
    return { priceNonEarliestSelections: chosen.filter(({ priceRule }) => priceRule !== "earliest").length,
      fxNonEarliestSelections: chosen.filter(({ fxRule }) => fxRule !== "earliest").length,
      meanPriceWeakestPercent: mean(chosen.map(({ price }) => price.weakestPercent)),
      fx: Object.fromEntries(PUBLICATION_LAGS.map((buffer) => {
        const x = chosen.map(({ fx }) => fx[buffer]);
        return [buffer, { meanWeakestPercent: mean(x.map((s) => s.weakestPercent)),
          meanWeakestPairedVsPricePercent: mean(x.map((s) => s.weakestPairedVsPricePercent)),
          overdueRounds: x.reduce((n, s) => n + s.overdueRounds, 0),
          incompleteRounds: x.reduce((n, s) => n + s.incompleteRounds, 0) }];
      })) };
  };
  return Object.fromEntries(Object.entries(holdouts).map(([name, rows]) => {
    const paired = pairedRounds(rows);
    const folds = paired.map((round) => {
      const { episode, firstTrigger } = round;
      if (!firstTrigger) throw new Error("An FX forecast needs the date of its first review trigger");
      const eligible = history.filter((past) => past.mark && past.mark < firstTrigger && past.episode !== episode);
      const fit = panel(eligible);
      const pick = (guard) => {
        const { frozenPriceOnly, frozenFx } = fitChoices(fit, guard);
        return { priceRule: frozenPriceOnly.id, fxRule: frozenFx.id, ...evaluate(round, frozenPriceOnly.id, frozenFx.id) };
      };
      return { episode, firstTrigger, trainingRounds: fit.pairedRounds,
        latestTrainingMark: eligible.map(({ mark }) => mark).sort().at(-1) ?? null,
        guarded: pick(true), meanOnlyDiagnostic: pick(false) };
    });
    return [name, { evaluatedRounds: folds.length, foldsWithEnoughTraining: folds.filter((r) => r.trainingRounds >= 4).length,
      guarded: summarize(folds, "guarded"), meanOnlyDiagnostic: summarize(folds, "meanOnlyDiagnostic"), folds }];
  }));
}

module.exports = { withStageFxStates, auditStageFx, walkStageFx, FX_MENU };
