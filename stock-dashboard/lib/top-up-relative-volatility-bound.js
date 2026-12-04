const { fillTrace } = require("./top-up-burst-study");

const EPS = 1e-8;
const quarter = (date) => date.slice(0, 4) + "-" + Math.floor((Number(date.slice(5, 7)) - 1) / 3);
const add = (values) => values.reduce((sum, n) => sum + n, 0);

function isolateBothLags({ rows, deposits, end, budgetCents, protocol, waitDays = 1 }) {
  const terminalNav = rows[end].nav;
  const lots = [];
  for (const [i, deposit] of deposits.entries()) {
    const next = deposits[i + 1]?.index ?? end + 1;
    const plan = rows.slice(deposit.index, next).map((row, index) => ({ ...row, i: index, deposit: index === 0 }));
    if (!plan.length) throw new Error("Require a nonempty interval before the next deposit");
    const versions = [0, waitDays].map((lag) => fillTrace(plan, budgetCents, protocol, [lag]));
    // When both full-funded paths settle before the next new lot, the shared queue resets.
    if (versions.some(({ invested }) => invested !== budgetCents)) {
      return { status: "cannot_separate_overlapping_lots", firstUnprovenArrival: deposit.date };
    }
    const [early, wait] = versions.map(({ markedFundCents }) => markedFundCents / plan.at(-1).nav * terminalNav);
    lots.push({ date: deposit.date, early, increment: wait - early });
  }
  return { status: "separable", lots };
}

function binomial(n, k) {
  let count = 1n;
  for (let i = 1; i <= Math.min(k, n - k); i++) {
    count = count * BigInt(n - i + 1) / BigInt(i);
  }
  return count;
}

function exactQuarterlyBound(separated, covered, lags, replayEarliest, replaySelected) {
  if (separated.status !== "separable") return separated;
  const { lots } = separated;
  if (covered.length !== lots.length || lags.length !== lots.length || lags.some((n, i) => n !== 0 && (n !== 1 || !covered[i]))) {
    throw new Error("Only covered original deposits may hold a wait");
  }
  const baseline = add(lots.map(({ early }) => early));
  const observed = add(lots.map(({ increment }, i) => lags[i] * increment));
  if (Math.abs(replayEarliest - baseline) > EPS * baseline ||
      Math.abs(replaySelected - baseline - observed) > EPS * baseline) {
    throw new Error("Independent segments must reproduce both shared-queue terminal values");
  }
  const cells = new Map();
  lots.forEach(({ date, increment }, i) => {
    if (!covered[i]) return;
    const key = quarter(date);
    const bucket = cells.get(key) ?? { waits: 0, increments: [] };
    bucket.waits += lags[i];
    bucket.increments.push(increment);
    cells.set(key, bucket);
  });
  let minimum = 0, maximum = 0, uniformMean = 0, freeMaximum = 0, paths = 1n;
  for (const { waits, increments } of cells.values()) {
    const sorted = increments.toSorted((a, b) => a - b);
    minimum += add(sorted.slice(0, waits));
    maximum += waits ? add(sorted.slice(-waits)) : 0;
    uniformMean += add(sorted) * waits / sorted.length;
    freeMaximum += add(sorted.filter((value) => value > 0));
    paths *= binomial(sorted.length, waits);
  }
  if (observed < minimum - EPS * baseline || observed > maximum + EPS * baseline) {
    throw new Error("Observed relative-volatility waits must lie inside their exact quarterly bound");
  }
  const pct = (delta) => 100 * delta / baseline;
  return { status: "exact_conditional_hindsight", countMatchedSchedules: paths.toString(),
    lowerPercent: pct(minimum), expectedUniformPercent: pct(uniformMean), upperPercent: pct(maximum),
    observedPercent: pct(observed), upperWithAnyFrequencyPercent: pct(freeMaximum) };
}

module.exports = { isolateBothLags, exactQuarterlyBound, quarter };
