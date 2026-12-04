const EPS = 1e-8;
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
const rounded = (value) => value === null ? null : Number(value.toFixed(6)) + 0;
const SHORT_WAIT = 5;

function replaySingleRelease(days, releaseIndex, protocol) {
  const funded = protocol.budgetCents;
  const hold = Math.floor(funded * protocol.reservePercent / 100);
  let ready = funded - hold, units = 0, investedCents = 0;
  for (const [i, { netCapacityCents, minOrderCents, nav }] of days.entries()) {
    if (i === releaseIndex) ready += hold;
    const order = Math.min(ready, netCapacityCents);
    if (order < minOrderCents) continue;
    ready -= order;
    investedCents += order;
    units += order / (1 + protocol.purchaseFeeBps / 10000) / nav;
  }
  return { investedCents, valueCents: units * days.at(-1).nav + funded - investedCents };
}

function pairedTimingEffects(earliest, candidate, terminalNav, purchaseFeeBps = 0) {
  const unitCost = (outcome) => outcome.investedCents ?
    (outcome.valueCents - outcome.unspentCashCents) / outcome.investedCents : null;
  const base = unitCost(earliest), local = unitCost(candidate);
  const common = Math.min(earliest.investedCents, candidate.investedCents);
  const timingCents = common ? common * (local - base) : 0;
  const deploymentCents = (candidate.investedCents - common) * ((local ?? 1) - 1) -
    (earliest.investedCents - common) * ((base ?? 1) - 1);
  const delta = candidate.valueCents - earliest.valueCents;
  if (!Number.isFinite(delta) || Math.abs(timingCents + deploymentCents - delta) > EPS * Math.max(1, earliest.valueCents)) {
    throw new Error("Timing and deployment effects must reconcile to matched terminal wealth");
  }
  const fee = 1 + purchaseFeeBps / 10000;
  return { matchedInvestedCents: common,
    earliestEffectiveNav: base > 0 ? terminalNav / (base * fee) : null,
    candidateEffectiveNav: local > 0 ? terminalNav / (local * fee) : null,
    timingEdgePercent: timingCents / earliest.valueCents * 100,
    deploymentEdgePercent: deploymentCents / earliest.valueCents * 100 };
}

function annotateLocalEntry(days, outcomes, protocol) {
  const initial = days[0];
  const early = days.slice(1, -1).find((day) => day.priorClose <= initial.priorClose * (1 - protocol.dipPercent / 100));
  const release = early ?? days.at(-1);
  const { earliest, localDip3, fixedSplit22 } = outcomes;
  const compare = replaySingleRelease(days, release.index, protocol);
  if (compare.investedCents !== localDip3.investedCents ||
      Math.abs(compare.valueCents - localDip3.valueCents) > EPS * Math.max(1, localDip3.valueCents)) {
    throw new Error("Single-lot release attribution must reproduce the frozen replay");
  }
  const shorter = Math.min(SHORT_WAIT, days.length - 1);
  const shortFixed = replaySingleRelease(days, shorter, protocol);
  const shortSignal = replaySingleRelease(days, Math.min(shorter, release.index), protocol);
  const edge = (a, b) => (a.valueCents / b.valueCents - 1) * 100;
  const matched = earliest.investedCents > 0 && earliest.investedCents === localDip3.investedCents;
  const effects = pairedTimingEffects(earliest, localDip3, days.at(-1).nav, protocol.purchaseFeeBps);
  return { releaseReason: early ? "early_signal" : "deadline", releaseDate: release.date,
    releaseNavBelowFundingNav: release.nav < initial.nav, equalPositiveDeployment: matched,
    lowerEffectiveEntryNav: matched ? effects.candidateEffectiveNav < effects.earliestEffectiveNav - EPS : null,
    localEdgeVsFixedPercent: edge(localDip3, fixedSplit22), ...effects,
    shorterWait: { maxDealingSessions: SHORT_WAIT, releasedEarly: release.index < shorter,
      fixedVsEarliestPercent: edge(shortFixed, earliest), signalVsEarliestPercent: edge(shortSignal, earliest),
      signalVsFixedPercent: edge(shortSignal, shortFixed),
      equalDeployment: shortFixed.investedCents === earliest.investedCents && shortSignal.investedCents === earliest.investedCents } };
}

function summarizeEntryAttribution(windows) {
  const values = windows.map((r) => r.localEdgePercent);
  const gains = values.filter((n) => n > EPS), losses = values.filter((n) => n < -EPS);
  const win = mean(gains), loss = mean(losses);
  const groups = ["early_signal", "deadline"].map((key) => {
    const rows = windows.filter(({ attribution }) => attribution.releaseReason === key);
    return [key, {
      windows: rows.length,
      releaseNavLowerWindows: rows.filter(({ attribution }) => attribution.releaseNavBelowFundingNav).length,
      sameDeploymentWindows: rows.filter(({ attribution }) => attribution.equalPositiveDeployment).length,
      lowerEffectiveEntryWindows: rows.filter(({ attribution }) => attribution.lowerEffectiveEntryNav).length,
      meanRelativeValueEdgePercent: rounded(mean(rows.map(({ localEdgePercent }) => localEdgePercent))),
      contributionToAllMeanPoints: windows.length ?
        rounded(rows.reduce((sum, { localEdgePercent }) => sum + localEdgePercent, 0) / windows.length) : null
    }];
  });
  return {
    byRelease: Object.fromEntries(groups),
    wins: gains.length, losses: losses.length, ties: windows.length - gains.length - losses.length,
    meanWinPercent: rounded(win), meanLossPercent: rounded(loss),
    observedNonTieWinPercent: gains.length + losses.length ? rounded(100 * gains.length / (gains.length + losses.length)) : null,
    breakEvenNonTieWinPercent: win !== null && loss !== null ? rounded(100 * -loss / (win - loss)) : null,
    meanRemovingWorstPercent: values.length > 1 ?
      rounded((values.reduce((a, b) => a + b, 0) - Math.min(...values)) / (values.length - 1)) : null,
    meanRelativeEdgeVsFixedPercent: rounded(mean(windows.map(({ attribution }) => attribution.localEdgeVsFixedPercent))),
    meanTimingEffectPoints: rounded(mean(windows.map(({ attribution }) => attribution.timingEdgePercent))),
    meanDeploymentEffectPoints: rounded(mean(windows.map(({ attribution }) => attribution.deploymentEdgePercent))),
    shorterWait: {
      maxDealingSessions: SHORT_WAIT,
      earlySignalWindows: windows.filter(({ attribution }) => attribution.shorterWait.releasedEarly).length,
      equalDeploymentWindows: windows.filter(({ attribution }) => attribution.shorterWait.equalDeployment).length,
      meanFixedVsEarliestPercent: rounded(mean(windows.map(({ attribution }) => attribution.shorterWait.fixedVsEarliestPercent))),
      meanSignalVsEarliestPercent: rounded(mean(windows.map(({ attribution }) => attribution.shorterWait.signalVsEarliestPercent))),
      meanSignalVsFixedPercent: rounded(mean(windows.map(({ attribution }) => attribution.shorterWait.signalVsFixedPercent)))
    }
  };
}

module.exports = { pairedTimingEffects, annotateLocalEntry, summarizeEntryAttribution, replaySingleRelease };
