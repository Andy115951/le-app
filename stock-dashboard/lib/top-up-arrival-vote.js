const { cutoffCostBasis } = require("./top-up-cutoff-friction");

const VOTERS = ["gross:arrival", "net:arrival", "units:arrival", "direction:directionZero"];
const MIN_VOTES = [2, 3, 4], EPS = 1e-8, PREMIUM = 10;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const mean = (xs) => xs.length ? sum(xs) / xs.length : null;
const net = ({ grossPayoff, movedPayoff }) => grossPayoff - movedPayoff * PREMIUM / (10000 + PREMIUM);

function agreedLag(lags, required) {
  const byLag = new Map();
  for (const lag of lags) {
    if (!Number.isSafeInteger(lag) || lag < 0) throw new Error("Each arrival vote needs a nonnegative integer lag");
    if (lag) byLag.set(lag, (byLag.get(lag) ?? 0) + 1);
  }
  const ranked = [...byLag].sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  return first && first[1] >= required && first[1] > (second?.[1] ?? 0) ? first[0] : 0;
}

function buildVotePanel(panel, lot, required) {
  const { capacity, delays, costs, receipts } = panel.execution;
  const protocol = costs("earliest");
  if (VOTERS.some((name) => costs(name).reservePercent !== protocol.reservePercent ||
      delays.some((byRule) => byRule[name]?.length !== receipts.length))) {
    throw new Error("Vote only with matched arrival-only rules and the same held fraction");
  }
  const lags = delays.map((byRule) => receipts.map((_, i) => agreedLag(VOTERS.map((name) => byRule[name][i]), required)));
  const observation = receipts.map(({ index }, i) => [0, 1].map((access) => {
    const slice = capacity.slice(index + access, receipts[i + 1]?.index)
      .map((row, j) => ({ ...row, i: j, deposit: j === 0 }));
    const lag = lags[access][i];
    const basis = cutoffCostBasis(slice, lot, protocol, [lag]);
    const candidate = net(basis);
    const proposer = VOTERS.find((name) => delays[access][name][i] === lag) ?? "earliest";
    if (Math.abs(candidate - panel.lanes[i][access].payoff[proposer]) / basis.weight > EPS) {
      throw new Error("An agreed arrival lag does not reproduce the original matched vote pricing");
    }
    return { lag, moved: basis.movedPayoff > 0, weight: basis.weight, candidate };
  }));
  const cohorts = [0, 1].map((access) => {
    const actual = observation.map((pair) => pair[access]);
    const edges = actual.filter(({ moved }) => moved).map(({ candidate, weight }) => candidate / weight);
    const wins = edges.filter((x) => x > EPS), losses = edges.filter((x) => x < -EPS);
    const win = mean(wins), loss = mean(losses.map(Math.abs));
    return { access, nominated: actual.filter(({ lag }) => lag > 0).length,
      nominations: actual.flatMap(({ lag, moved, candidate, weight }, i) => lag ?
        [{ month: panel.months[i], lag, moved, edgePercent: candidate / weight }] : []),
      changed: edges.length, wins: wins.length,
      losses: losses.length, ties: edges.length - wins.length - losses.length,
      meanWinPercent: win, meanLossPercent: loss, observedNonTieWinRate: wins.length + losses.length > 0 ?
        wins.length / (wins.length + losses.length) : null,
      breakEvenWinRateAtObservedMagnitudes: wins.length && losses.length ? loss / (win + loss) : null };
  });
  const derived = { id: panel.id, months: panel.months, lanes: observation.map((pair) => pair.map(({ weight, candidate }) =>
    ({ weight, payoff: { earliest: 0, vote: candidate } }))),
    reprice(witness, weights) {
      const late = new Set(witness.missed);
      const starts = new Set(receipts.map(({ index }, i) => index + Number(late.has(i))));
      const plan = capacity.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
      const basis = cutoffCostBasis(plan, lot, protocol,
        receipts.map((_, i) => i === witness.cancelled ? 0 : lags[Number(late.has(i))][i]));
      return (weights.vote ?? 0) * net(basis) / basis.weight;
    }
  };
  return { derived, cohorts };
}

function auditArrivalVote(panels, lot, { worstWitness, checkWitnessPrice }) {
  const price = (runs, group, cancelOne) => {
    const positions = runs.filter(({ derived }) => derived.id.startsWith(group + ":")).map(({ derived }) => derived);
    const weights = { vote: 1 };
    const worst = worstWitness(positions, weights, cancelOne);
    checkWitnessPrice(worst, weights);
    return { edgePercent: worst.edgePercent, cohort: worst.panel.id,
      missed: worst.missed.map((i) => worst.panel.months[i]),
      cancelled: worst.cancelled === null ? null : worst.panel.months[worst.cancelled] };
  };
  const score = (required) => {
    const runs = panels.map((panel) => buildVotePanel(panel, lot, required));
    return { required,
      earlier: { allCutoffs: price(runs, "transfer", false), oneSharedSkip: price(runs, "transfer", true) },
      southern: { allCutoffs: price(runs, "southern", false), oneSharedSkip: price(runs, "southern", true) },
      agreementEvidence: runs.map(({ derived, cohorts }) => ({ cohort: derived.id, byAccess: cohorts })) };
  };
  const candidates = MIN_VOTES.map(score);
  const choice = candidates.reduce((best, candidate) =>
    candidate.earlier.oneSharedSkip.edgePercent > (best?.earlier.oneSharedSkip.edgePercent ?? 0) + EPS ? candidate : best, null);
  return { scope: "arrival_only_exact_lag_votes_no_assumption_of_independent_models", voters: VOTERS,
    candidates, singleVoteDiagnostic: score(1), frozenEarlierChoice: choice ? { required: choice.required, southern: choice.southern } :
      { required: null, southern: "earliest" } };
}

module.exports = { agreedLag, auditArrivalVote };
