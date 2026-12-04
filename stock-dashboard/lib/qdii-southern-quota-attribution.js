const EPS = 1e-9;
const mean = (numbers) => numbers.length ? numbers.reduce((sum, x) => sum + x, 0) / numbers.length : null;
const fillDays = ({ trace, investedCents }) => trace.reduce((sum, amount, i) => sum + amount * i, 0) / investedCents;

function edgeComponents({ announced, uncapped }, policy) {
  const unrestrictedBase = uncapped.outcomes.earliest.valueCents;
  if (!(unrestrictedBase > 0)) throw new Error("Quota attribution needs a positive common baseline value");
  const unrestrictedPolicy = uncapped.outcomes[policy].valueCents;
  const constrainedBase = announced.outcomes.earliest.valueCents;
  const constrainedPolicy = announced.outcomes[policy].valueCents;
  const points = (delta) => 100 * delta / unrestrictedBase;
  const timingWithoutQuotaPoints = points(unrestrictedPolicy - unrestrictedBase);
  const quotaOnCandidatePoints = points(constrainedPolicy - unrestrictedPolicy);
  const quotaOnEarliestPoints = points(constrainedBase - unrestrictedBase);
  const quotaInteractionPoints = quotaOnCandidatePoints - quotaOnEarliestPoints;
  const totalCommonBasePoints = points(constrainedPolicy - constrainedBase);
  if (!Number.isFinite(totalCommonBasePoints) || Math.abs(timingWithoutQuotaPoints + quotaInteractionPoints - totalCommonBasePoints) > EPS) {
    throw new Error("Quota attribution does not reconcile on a common unconstrained baseline");
  }
  return { timingWithoutQuotaPoints, quotaOnCandidatePoints, quotaOnEarliestPoints, quotaInteractionPoints, totalCommonBasePoints };
}

const KEYS = ["timingWithoutQuotaPoints", "quotaOnCandidatePoints", "quotaOnEarliestPoints", "quotaInteractionPoints", "totalCommonBasePoints"];
const summarize = (rows) => ({ lots: rows.length,
  ...Object.fromEntries(KEYS.map((key) => [key, mean(rows.map((row) => row[key]))])) });

function quotaAttribution(matched, policy, lastLimitDate) {
  const windows = matched.map(({ date, scheduled, mark, scores }) => ({
    date, scheduled, mark, ...edgeComponents(scores, policy)
  }));
  const omitted = windows.map(({ scheduled: omittedDate }) => ({
    omittedDate, commonBaseMeanPoints: mean(windows.filter(({ scheduled }) => scheduled !== omittedDate)
      .map(({ totalCommonBasePoints }) => totalCommonBasePoints))
  })).filter(({ commonBaseMeanPoints }) => commonBaseMeanPoints !== null);
  const effects = omitted.map(({ commonBaseMeanPoints }) => commonBaseMeanPoints);
  return { ...summarize(windows), cohorts: {
    beforeEffective: summarize(windows.filter(({ mark }) => mark < lastLimitDate)),
    acrossEffective: summarize(windows.filter(({ date, mark }) => date < lastLimitDate && mark >= lastLimitDate)),
    afterEffective: summarize(windows.filter(({ date }) => date >= lastLimitDate))
  }, leaveOneLotOutRangePoints: effects.length ? [Math.min(...effects), Math.max(...effects)] : null, windows };
}

function rotateObservedLags(matched, policy, replay) {
  if (matched.length < 2) return null;
  const lags = matched.map(({ scores }) => scores.announced.outcomes[policy].lag);
  const reference = (window) => window.scores.announced.outcomes.earliest.valueCents;
  const edge = (window, valueCents) => (valueCents / reference(window) - 1) * 100;
  const actual = mean(matched.map((window) => edge(window, window.scores.announced.outcomes[policy].valueCents)));
  const actualFillDays = mean(matched.map(({ scores }) => fillDays(scores.announced.outcomes[policy])));
  const baseline = lags.join(",");
  const seen = new Set([baseline]);
  const controls = [];
  let unavailableControls = 0;
  for (let shift = 1; shift < lags.length; shift++) {
    const rotated = [...lags.slice(shift), ...lags.slice(0, shift)];
    const key = rotated.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const outcomes = matched.map((window, i) => replay(window, rotated[i]));
    if (outcomes.some((row, i) => row.investedCents !== matched[i].scores.announced.outcomes.earliest.investedCents)) {
      unavailableControls++;
      continue;
    }
    controls.push({ shift, edgePercent: mean(matched.map((window, i) => edge(window, outcomes[i].valueCents))),
      fillDays: mean(outcomes.map(fillDays)) });
  }
  const controlMean = mean(controls.map(({ edgePercent }) => edgePercent));
  return { lots: lags.length, controlCount: controls.length, unavailableControls, observedReleaseSessions: lags,
    observedEdgePercent: actual, meanBlindEdgePercent: controlMean,
    incrementalSignalPoints: controlMean === null ? null : actual - controlMean,
    observedFillDays: actualFillDays, meanBlindFillDays: mean(controls.map((row) => row.fillDays)),
    controlsAboveObserved: controls.filter(({ edgePercent }) => edgePercent > actual + EPS).length, controls };
}

module.exports = { edgeComponents, quotaAttribution, rotateObservedLags };
