const { netEdge } = require("./top-up-joint-friction");

const SHIFT_PERCENTS = [50, 100], MISS = 0.25, PREMIUM_BPS = 10, EPS = 1e-8;

function priceVariableReceipts(plan, principalByReceipt, protocol, lags, { tails = null, fills = false } = {}) {
  if (principalByReceipt.length !== lags.length ||
      (tails && tails.length !== lags.length) ||
      principalByReceipt.some((amount) => !Number.isSafeInteger(amount) || amount < 0)) {
    throw new Error("Need nonnegative integer cents and one lag per receipt");
  }
  const principal = principalByReceipt.reduce((sum, amount) => sum + amount, 0);
  if (!(principal > 0) || !Number.isSafeInteger(principal)) throw new Error("Need a positive bounded principal");
  let earliestReady = 0, candidateReady = 0, earliestSpent = 0, candidateSpent = 0;
  let earliestUnits = 0, candidateUnits = 0, movedUnits = 0, receipt = 0;
  let changedAmountDates = 0, newDates = 0, lostDates = 0;
  const due = new Float64Array(plan.length);
  for (const [i, { deposit, headroom, nav, minOrderCents = 100 }] of plan.entries()) {
    candidateReady += due[i];
    if (deposit) {
      const lag = lags[receipt], amount = principalByReceipt[receipt], fixedTail = tails?.[receipt];
      receipt++;
      if (!Number.isInteger(lag) || lag < 0) throw new Error("Need an eligible dealing-day lag for each receipt");
      if (tails && (!Number.isSafeInteger(fixedTail) || fixedTail < 0 || fixedTail > amount || (lag === 0 && fixedTail > 0))) {
        throw new Error("A dated tail must be bounded by that receipt");
      }
      const tail = lag > 0 ? fixedTail ?? Math.floor(amount * protocol.reservePercent / 100) : 0;
      earliestReady += amount;
      candidateReady += amount - tail;
      if (tail > 0 && i + lag < due.length) due[i + lag] += tail;
    }
    let earliest = Math.min(earliestReady, headroom);
    let candidate = Math.min(candidateReady, headroom);
    if (earliest < minOrderCents) earliest = 0;
    if (candidate < minOrderCents) candidate = 0;
    earliestReady -= earliest;
    candidateReady -= candidate;
    earliestSpent += earliest;
    candidateSpent += candidate;
    // The common purchase fee and terminal NAV cancel in the share ratio.
    earliestUnits += earliest / nav;
    candidateUnits += candidate / nav;
    if (candidate > earliest) movedUnits += (candidate - earliest) / nav;
    if (fills && candidate !== earliest) {
      changedAmountDates++;
      if (earliest === 0) newDates++;
      if (candidate === 0) lostDates++;
    }
  }
  if (receipt !== principalByReceipt.length) throw new Error("Need exactly the same modeled receipts as the cash profile");
  if (earliestSpent !== principal || candidateSpent !== principal) return null;
  return { baselineUnits: earliestUnits,
    netPercent: netEdge(100 * (candidateUnits / earliestUnits - 1), movedUnits / earliestUnits, 0, PREMIUM_BPS, 0),
    ...(fills ? { changedAmountDates, newDates, lostDates } : {}) };
}

function worstOneLateRelease(plan, amounts, protocol, lags, planned = priceVariableReceipts(plan, amounts, protocol, lags)) {
  if (!planned) return null;
  let worst = planned;
  for (const [i, lag] of lags.entries()) {
    if (lag === 0 || Math.floor(amounts[i] * protocol.reservePercent / 100) === 0) continue;
    const late = lags.slice();
    late[i]++;
    const price = priceVariableReceipts(plan, amounts, protocol, late);
    if (!price) return null;
    if (price.netPercent < worst.netPercent - EPS) worst = { ...price, lateReceipt: i };
  }
  return worst;
}

const accumulator = () => ({ matched: 0, negative: 0, lowest: null, excess: 0, benchmark: 0 });

function variableReceiptProfiles(monthCount, lot, includeLateRelease) {
  const flat = Array(monthCount).fill(lot);
  return Object.fromEntries(SHIFT_PERCENTS.map((percent) => {
    const cents = Math.floor(lot * percent / 100);
    return [percent, flat.flatMap((_, less) => flat.flatMap((_, more) => more === less ? [] : [{
      less, more, amounts: flat.map((amount, i) => i === less ? amount - cents : i === more ? amount + cents : amount),
      base: accumulator(), ...(includeLateRelease ? { late: accumulator() } : {})
    }]))];
  }));
}

function startVariableReceiptAudit(months, lot, protocol, { includeLateRelease = false } = {}) {
  const count = months.length, paths = 2 ** count, seen = new Set();
  if (!count || count > 12 || !Number.isSafeInteger(lot) || lot < 2 || !Number.isSafeInteger(count * lot)) {
    throw new Error("Variable receipt diagnostics require at most 12 months and a valid base lot");
  }
  const profiles = variableReceiptProfiles(count, lot, includeLateRelease);
  const allProfiles = Object.values(profiles).flat();
  const flat = Array(count).fill(lot);
  const check = (actual, expected) => {
    if ((actual === null) !== (expected === null) || (actual !== null && Math.abs(actual - expected) > EPS)) {
      throw new Error("Uniform receipts must reproduce the existing shared queue");
    }
  };
  const accumulate = (result, scored, p, mask) => {
    if (!scored) return;
    const { baselineUnits, netPercent, lateReceipt } = scored;
    result.matched++;
    if (netPercent < -EPS) result.negative++;
    result.benchmark += p * baselineUnits;
    result.excess += p * baselineUnits * netPercent;
    if (!result.lowest || netPercent < result.lowest.netPercent) result.lowest = { netPercent, mask, lateReceipt };
  };
  const summarize = (key) => Object.fromEntries(Object.entries(profiles).map(([percent, rows]) => {
    const scenarios = rows.map(({ less, more, [key]: result }) => ({ less, more, ...result }));
    const complete = scenarios.filter(({ matched }) => matched === paths).map((profile) =>
      ({ ...profile, expected: profile.excess / profile.benchmark }));
    const weakest = complete.reduce((current, item) => !current || item.expected < current.expected ? item : current, null);
    const worst = complete.reduce((current, item) =>
      !current || item.lowest.netPercent < current.lowest.netPercent ? item : current, null);
    const witness = ({ less, more }) => ({ smallerReceipt: months[less], largerReceipt: months[more] });
    return [percent, { profiles: scenarios.length, fullyCoveredProfiles: complete.length,
      incompletePaths: scenarios.reduce((sum, { matched }) => sum + paths - matched, 0),
      positiveWeightedProfiles: complete.filter(({ expected }) => expected > EPS).length,
      profilesWithLosingPath: complete.filter(({ negative }) => negative > 0).length,
      weakestCoveredWeighted: weakest ? { ...witness(weakest), netPercent: weakest.expected } : null,
      worstCoveredPath: worst ? { ...witness(worst), netPercent: worst.lowest.netPercent,
        firstCutoffMisses: months.filter((_, i) => (worst.lowest.mask >> i) & 1),
        ...(key === "late" ? { lateReleaseReceipt: months[worst.lowest.lateReceipt] ?? null } : {}) } : null }];
  }));
  return {
    checkUniform(plan, lags, expected, expectedWithOneLate) {
      const actual = priceVariableReceipts(plan, flat, protocol, lags);
      check(actual?.netPercent ?? null, expected);
      if (expectedWithOneLate !== undefined) {
        check(worstOneLateRelease(plan, flat, protocol, lags, actual)?.netPercent ?? null, expectedWithOneLate);
      }
    },
    add(mask, plan, lags) {
      if (!Number.isInteger(mask) || mask < 0 || mask >= paths || seen.has(mask) || lags.length !== count ||
          plan.some(({ i }, index) => i !== index)) {
        throw new Error("Each initial cutoff path must be replayed once with all original months");
      }
      seen.add(mask);
      const misses = mask.toString(2).replace(/0/g, "").length;
      const p = MISS ** misses * (1 - MISS) ** (count - misses);
      for (const profile of allProfiles) {
        const scored = priceVariableReceipts(plan, profile.amounts, protocol, lags);
        accumulate(profile.base, scored, p, mask);
        if (includeLateRelease) accumulate(profile.late,
          worstOneLateRelease(plan, profile.amounts, protocol, lags, scored), p, mask);
      }
    },
    report() {
      if (seen.size !== paths) throw new Error("Cannot report a subset of initial cutoff paths");
      return { paths, modeledPremiumBps: PREMIUM_BPS, hypotheticalInitialMissProbability: MISS,
        byShiftPercent: summarize("base"),
        ...(includeLateRelease ? { withOneLateRelease: { extraDealingDays: 1, byShiftPercent: summarize("late") } } : {}) };
    }
  };
}

module.exports = { priceVariableReceipts, worstOneLateRelease, startVariableReceiptAudit };
