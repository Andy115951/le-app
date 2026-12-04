const { fillTrace } = require("./top-up-burst-study");
const { netEdge } = require("./top-up-joint-friction");

const MISS = 0.25, PREMIUM_BPS = 10, CENTS = [0, 10, 50, 100], EPS = 1e-8;
const PROXIES = ["newExtraFillDates", "newDatesWithoutOrdinaryFill"];

function priceTouchPaths(plan, lot, protocol, lags, includeLateRelease) {
  const principal = lags.length * lot;
  const earliest = fillTrace(plan, lot, protocol);
  const baseline = earliest.markedFundCents / plan.at(-1).nav;
  if (plan.some(({ grossCents, headroom }) => !Number.isSafeInteger(grossCents) || headroom < 0 || headroom > grossCents ||
      !Number.isSafeInteger(headroom))) throw new Error("Touch audit needs bounded announced and residual quotas");
  const price = (schedule) => {
    const actual = fillTrace(plan, lot, protocol, schedule);
    if (actual.invested !== principal || earliest.invested !== principal) return null;
    const dates = Object.fromEntries(PROXIES.map((key) => [key, { count: 0, unitsPerCent: 0 }]));
    let movedUnits = 0, extraFillDayChange = 0;
    for (const [i, { nav, grossCents, headroom }] of plan.entries()) {
      const before = earliest.amounts[i], after = actual.amounts[i];
      extraFillDayChange += Number(after > 0) - Number(before > 0);
      if (after > before) movedUnits += (after - before) / nav;
      if (after <= 0 || before > 0) continue;
      const record = (key) => {
        dates[key].count++;
        dates[key].unitsPerCent += 1 / nav;
      };
      record(PROXIES[0]);
      if (grossCents === headroom) record(PROXIES[1]);
    }
    const withoutPurchaseFee = baseline * (1 + protocol.purchaseFeeBps / 10000);
    const netPercent = netEdge(100 * (actual.markedFundCents / earliest.markedFundCents - 1),
      movedUnits / withoutPurchaseFee, 0, PREMIUM_BPS, 0);
    return { netPercent, extraFillDayChange, dates: Object.fromEntries(PROXIES.map((key) =>
      [key, { count: dates[key].count, costSlopePointsPerCent: 100 * dates[key].unitsPerCent / withoutPurchaseFee }])) };
  };
  const planned = price(lags);
  const slips = includeLateRelease ? [planned, ...lags.flatMap((lag, i) =>
    lag > 0 ? [price(lags.map((value, j) => value + Number(i === j)))] : [])] : null;
  return { baseline, planned, slips };
}

function summarizeTouchPaths(paths, monthCount) {
  if (!Number.isInteger(monthCount) || monthCount < 1 || monthCount > 12 || paths.length !== 2 ** monthCount ||
      new Set(paths.map(({ mask }) => mask)).size !== paths.length ||
      paths.some(({ mask }) => !Number.isInteger(mask) || mask < 0 || mask >= paths.length)) {
    throw new Error("Need complete mixed-cutoff touch coverage");
  }
  const probabilities = paths.map(({ mask }) => {
    const missed = mask.toString(2).replace(/0/g, "").length;
    return MISS ** missed * (1 - MISS) ** (monthCount - missed);
  });
  const priceAt = (row, key, cents) => row.netPercent - row.dates[key].costSlopePointsPerCent * cents;
  const range = (xs) => xs.length ? [Math.min(...xs), Math.max(...xs)] : null;
  const summarize = (get) => {
    const lanes = paths.map((path, i) => ({ weight: probabilities[i], baseline: path.baseline, rows: get(path) }));
    const covered = lanes.filter(({ baseline, rows }) => baseline > 0 && rows.every(Boolean));
    const matched = covered.length === lanes.length;
    const cases = covered.flatMap(({ rows }) => rows);
    return { fullyCoveredPaths: covered.length, netExtraFillDateChange: range(cases.map(({ extraFillDayChange }) => extraFillDayChange)),
      byTouchProxy: Object.fromEntries(PROXIES.map((key) => {
        const weight = (row) => row.weight * row.baseline;
        const denominator = covered.reduce((sum, row) => sum + weight(row), 0);
        const worst = ({ rows }, cents) => Math.min(...rows.map((row) => priceAt(row, key, cents)));
        const expected = (cents) => covered.reduce((sum, row) => sum + weight(row) * worst(row, cents), 0) / denominator;
        const noExpectedBreak = covered.every(({ rows }) => rows.every((row) => row.dates[key].costSlopePointsPerCent === 0));
        const expectedBreakEven = () => {
          if (!matched || expected(0) <= EPS || noExpectedBreak) return null;
          const steepest = covered.map((lane) => ({ lane, row: lane.rows.reduce((a, b) =>
            b.dates[key].costSlopePointsPerCent > a.dates[key].costSlopePointsPerCent ? b : a) }));
          const slope = steepest.reduce((sum, { lane, row }) => sum + weight(lane) * row.dates[key].costSlopePointsPerCent, 0);
          const intercept = steepest.reduce((sum, { lane, row }) => sum + weight(lane) * row.netPercent, 0);
          let lo = 0, hi = intercept / slope;
          if (!Number.isFinite(hi) || hi <= 0) throw new Error("Need a bounded positive break-even bracket");
          for (let i = 0; i < 45; i++) {
            const mid = (lo + hi) / 2;
            if (expected(mid) > EPS) lo = mid;
            else hi = mid;
          }
          return (lo + hi) / 2;
        };
        const breakPoints = cases.flatMap((row) => row.netPercent <= EPS ? [0] :
          row.dates[key].costSlopePointsPerCent > 0 ? [row.netPercent / row.dates[key].costSlopePointsPerCent] : []);
        return [key, { addedDates: range(cases.map(({ dates }) => dates[key].count)),
          expectedBreakEvenCents: expectedBreakEven(),
          allPathsBreakEvenCents: matched && breakPoints.length ? Math.min(...breakPoints) : null,
          byCents: Object.fromEntries(CENTS.map((cents) => [cents, !matched ? null : {
            weightedNetPercent: expected(cents), worstNetPercent: Math.min(...covered.map((row) => worst(row, cents))),
            negativePaths: covered.filter((row) => worst(row, cents) < -EPS).length
          }])) }];
      })) };
  };
  return { initialCutoffPaths: paths.length, hypotheticalInitialMissProbability: MISS, modeledMovedFillPremiumBps: PREMIUM_BPS,
    planned: summarize(({ planned }) => [planned]),
    ...(paths[0].slips ? { upToOneLateRelease: summarize(({ slips }) => slips) } : {}) };
}

module.exports = { priceTouchPaths, summarizeTouchPaths };
