const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const LAGS = [1, 2, 3, 5];
const EPS = 1e-8;

function scoreMistakes(matrix, choices, hurdlePercent) {
  const { lots, score } = matrix;
  const oracle = lots.map(({ values }) => choices.reduce((best, lag) => values[lag] > values[best] ? lag : best, 0));
  const worst = lots.map(({ values }) => choices.reduce((low, lag) => values[lag] < values[low] ? lag : low, 0));
  const damage = lots.map(({ values }, i) => ({ i, loss: values[oracle[i]] - values[worst[i]] }))
    .sort((a, b) => b.loss - a.loss || a.i - b.i);
  const errors = damage.filter(({ loss }) => loss > EPS);
  const perfect = score(oracle);
  const baseline = lots.reduce((sum, { values }) => sum + values[0], 0);
  const fixed = Object.fromEntries(choices.map((lag) => [lag, score(lots.map(() => lag))]));
  const bestFixedPercent = Math.max(...Object.values(fixed).map(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent));
  const survives = (edge) => edge + EPS >= hurdlePercent && edge > bestFixedPercent + EPS;
  const bounds = [0, 1, 2, 3].map((allowed) => {
    const edited = [...oracle];
    for (const { i } of errors.slice(0, allowed)) edited[i] = worst[i];
    return { allowedMistakes: allowed, ...score(edited) };
  });
  let maxMistakesClearing = null, difference = 0;
  for (let n = 0; n <= errors.length; n++) {
    if (n) difference += errors[n - 1].loss / baseline * 100;
    if (survives(perfect.edgeVsEarliestPercent - difference)) maxMistakesClearing = n;
    else break;
  }
  return { oracle: perfect, fixed, bestFixedPercent, maxMistakesClearing, bounds,
    varyingActions: errors.length };
}

function auditWaitSpanBound(plan, active, protocol) {
  const matrix = releaseMatrix(plan, active, protocol, LAGS.at(-1));
  if (matrix.failure) return { ...matrix.failure, firstUnsettledLag: matrix.firstUnsettledLag };
  const { lots, principalCents, mark } = matrix;
  const evaluate = (choices) => scoreMistakes(matrix, choices, protocol.minRelativeEdgePercent);
  return { status: "priced", scope: "perfect_hindsight_actions_no_nq_prediction",
    lots: lots.length, principalCents, mark,
    fixedBinary: Object.fromEntries(LAGS.map((lag) => [lag, evaluate([0, lag])])),
    flexible: evaluate([0, 1, 2, 3, 4, 5]) };
}

module.exports = { scoreMistakes, auditWaitSpanBound };
