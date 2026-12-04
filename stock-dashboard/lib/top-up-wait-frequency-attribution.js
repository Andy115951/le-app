const { exactQuarterlyBound, quarter } = require("./top-up-relative-volatility-bound");

const EPS = 1e-8;
const waited = (lag) => Number(lag > 0);

function attributeWaitChoice({ separated, covered, control, candidate, waitDays, baseline, controlValue, candidateValue }) {
  if (separated.status !== "separable") return separated;
  if (!Number.isSafeInteger(waitDays) || waitDays <= 0 || [baseline, controlValue, candidateValue].some((v) => !Number.isFinite(v) || v <= 0) ||
      control.length !== separated.lots.length || candidate.length !== separated.lots.length ||
      [...control, ...candidate].some((lag) => lag !== 0 && lag !== waitDays)) {
    throw new Error("Wait-frequency attribution needs comparable fully funded ledgers with one fixed delay");
  }
  const reference = exactQuarterlyBound(separated, covered, control.map(waited), baseline, controlValue);
  const selected = exactQuarterlyBound(separated, covered, candidate.map(waited), baseline, candidateValue);
  const groups = new Map();
  for (const [i, { date, increment }] of separated.lots.entries()) {
    if (!covered[i]) continue;
    const key = quarter(date);
    const state = groups.get(key) ?? { lots: 0, countChange: 0, waitValue: 0, observedChange: 0 };
    const move = waited(candidate[i]) - waited(control[i]);
    state.lots++;
    state.countChange += move;
    state.waitValue += increment;
    state.observedChange += move * increment;
    groups.set(key, state);
  }
  const points = (cents) => cents / baseline * 100;
  const quarters = [...groups.values()].map(({ lots, countChange, waitValue, observedChange }) =>
    points(observedChange - countChange * waitValue / lots));
  const actualIncrementPoints = points(candidateValue - controlValue);
  const frequencyIncrementPoints = selected.expectedUniformPercent - reference.expectedUniformPercent;
  const selectionIncrementPoints = actualIncrementPoints - frequencyIncrementPoints;
  if (Math.abs(selectionIncrementPoints - quarters.reduce((sum, q) => sum + q, 0)) > EPS) {
    throw new Error("Quarterly wait-count and timing effects must sum to the shared-queue increment");
  }
  return { status: "exact_count_and_selection_attribution", actualIncrementPoints, frequencyIncrementPoints, selectionIncrementPoints,
    quarterCount: quarters.length, selectionWithoutBestQuarterPoints: quarters.length > 1 ?
      selectionIncrementPoints - Math.max(...quarters) : null };
}

module.exports = { attributeWaitChoice };
