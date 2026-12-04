const { probabilityVertices, laneProbabilities } = require("./top-up-expected-delay-profile");
const { queueSplit, quotaAwareQueueSplit } = require("./qdii-review-delay-queue-walk");
const { scaleWait, POLICIES } = require("./top-up-depth-speed-quota-frontier");

const sum = (values) => values.reduce((total, value) => total + value, 0);
const EPS = 1e-9;
const MAX_BAND_BPS = 5;

function coherentNavParts(round, lot, weights, route, missCap) {
  const replay = route === "quota-cut" ? quotaAwareQueueSplit : queueSplit;
  const fills = round.lanes.map(({ span, arrivals, baseline, principal }) => {
    const comparison = replay(span, arrivals, lot, weights);
    if (sum(comparison) !== principal || sum(baseline) !== principal) return null;
    return span.map(({ date, nav }, i) => ({ date, nav, delta: comparison[i] - baseline[i] })).filter(({ delta }) => delta);
  });
  if (fills.some((lane) => !lane)) throw new Error("NAV sensitivity requires matching funded principal before valuation");
  return probabilityVertices(missCap).map((rates) => {
    const coefficients = new Map();
    const chances = laneProbabilities(round.stages, rates);
    fills.forEach((lane, i) => lane.forEach(({ date, nav, delta }) => {
      const earlier = coefficients.get(date);
      if (earlier && earlier.nav !== nav) throw new Error("A common NAV date must use the same price in all cutoff lanes");
      coefficients.set(date, { nav, delta: (earlier?.delta ?? 0) + chances[i] * delta });
    }));
    const parts = { gains: 0, losses: 0 };
    for (const { nav, delta } of coefficients.values()) parts[delta >= 0 ? "gains" : "losses"] += Math.abs(delta) / nav;
    return parts;
  });
}

function worstNavUnits(options, bandBps) {
  const width = bandBps / 10000;
  if (!Number.isFinite(width) || width < 0 || width >= 1) throw new Error("Use a finite nonnegative NAV tolerance below 100%");
  return Math.min(...options.map(({ gains, losses }) => gains / (1 + width) - losses / (1 - width)));
}

function worstBandWithOneShock(rounds, bandBps) {
  const weaken = (values) => sum(values) - Math.max(0, ...values);
  const nominal = rounds.map(({ regular }) => worstNavUnits(regular, bandBps));
  let worst = weaken(nominal);
  for (const [i, { shocks }] of rounds.entries()) for (const options of shocks) {
    const stressed = nominal.slice();
    stressed[i] = worstNavUnits(options, bandBps);
    worst = Math.min(worst, weaken(stressed));
  }
  return worst;
}

function breakEvenBand(score, maxBps = MAX_BAND_BPS) {
  if (score(0) <= EPS) return null;
  if (score(maxBps) > EPS) return { belowBps: maxBps, aboveBps: null };
  let lower = 0, upper = maxBps;
  for (let i = 0; i < 32; i++) {
    const midpoint = (lower + upper) / 2;
    if (score(midpoint) > EPS) lower = midpoint;
    else upper = midpoint;
  }
  return { belowBps: lower, aboveBps: upper };
}

function assessNavBands(prepared, lot, missCap) {
  const bandsBps = [0, 0.1, 0.25, 0.5, 1, MAX_BAND_BPS];
  const names = Object.keys(prepared);
  const rows = POLICIES.map(({ id, stage15, stage20, route }) => {
    const scorecards = names.map((name) => ({
      name, rounds: prepared[name].map(({ weights, normal, shocks }, i, roster) => {
        if (roster[i + 1] && normal.lanes[0].span.at(-1).date >= roster[i + 1].normal.lanes[0].span[0].date) {
          throw new Error("Price stresses must not independently reprice overlapping review episodes");
        }
        const scaled = [scaleWait(weights[0], stage15), scaleWait(weights[1], stage20)];
        const parts = (round) => coherentNavParts(round, lot, scaled, route, missCap);
        return { regular: parts(normal), shocks: shocks.map(({ cut }) => parts(cut)) };
      })
    }));
    // Compare signs, not magnitudes: raw units are not comparable across fund panels.
    const margin = (width) => Math.min(...scorecards.map(({ rounds }) => worstBandWithOneShock(rounds, width)));
    return { id, positiveByBand: bandsBps.map((width) => margin(width) > EPS),
      breakEvenBandBps: breakEvenBand(margin) };
  });
  return { bandsBps, rows, positivePoliciesByBand: bandsBps.map((_, i) => rows.filter(({ positiveByBand }) => positiveByBand[i]).length) };
}

module.exports = { coherentNavParts, worstNavUnits, worstBandWithOneShock, breakEvenBand, assessNavBands };
