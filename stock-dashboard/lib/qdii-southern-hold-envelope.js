const EPS = 1e-8;
const MAX_PARTITIONS = 4096;
const PREMIUM_BPS = 10;

function restrict(path, offset, slope, low, high) {
  let { lo, hi } = path;
  if (slope === 0) return offset >= low && offset <= high ? path : null;
  if (slope === 1) { lo = Math.max(lo, low - offset); hi = Math.min(hi, high - offset); }
  else if (slope === -1) { lo = Math.max(lo, offset - high); hi = Math.min(hi, offset - low); }
  else throw new Error("Cash slope exceeded the single funded tranche");
  return lo <= hi ? { ...path, lo, hi } : null;
}

function advance(path, price, fill, slope, baseFill, first) {
  const delta = fill - baseFill, next = { cash: path.cash - fill, cashSlope: path.cashSlope - slope,
    gain: path.gain + delta * price, gainSlope: path.gainSlope + slope * price,
    ...(first ? { firstFill: fill, firstSlope: slope } : {}) };
  const positive = restrict(path, delta, slope, 1, Infinity);
  const nonpositive = restrict(path, delta, slope, -Infinity, 0);
  return [
    ...(nonpositive ? [{ ...nonpositive, ...next }] : []),
    ...(positive ? [{ ...positive, ...next, moved: path.moved + delta * price, movedSlope: path.movedSlope + slope * price }] : [])
  ];
}

function oneDayHoldEnvelope({ plan, anchor, lot, fee, carry, baseFills, baseUnits, verify }) {
  // In each integer interval the available cash, executed units and shifted units are affine in held cents.
  let paths = [{ lo: 0, hi: lot, cash: carry, cashSlope: 0, gain: 0, gainSlope: 0, moved: 0, movedSlope: 0 }];
  for (let i = anchor; i < plan.length; i++) {
    const row = plan[i], price = 1 / (fee * row.nav), first = i === anchor;
    paths = paths.flatMap((state) => {
      const s = { ...state, cash: state.cash + (row.deposit ? lot : 0),
        cashSlope: state.cashSlope + (first ? -1 : i === anchor + 1 ? 1 : 0) };
      if (row.headroom < row.minOrderCents) return advance(s, price, 0, 0, baseFills[i], first);
      const pieces = [
        [restrict(s, s.cash, s.cashSlope, -Infinity, row.minOrderCents - 1), 0, 0],
        [restrict(s, s.cash, s.cashSlope, row.minOrderCents, row.headroom - 1), s.cash, s.cashSlope]
      ];
      if (Number.isFinite(row.headroom)) pieces.push([restrict(s, s.cash, s.cashSlope, row.headroom, Infinity), row.headroom, 0]);
      return pieces.flatMap(([part, fill, slope]) => part ? advance(part, price, fill, slope, baseFills[i], first) : []);
    });
    if (paths.length > MAX_PARTITIONS) throw new Error("One-day hold envelope exceeds its exact partition budget");
  }
  const settled = paths.map((state) => restrict(state, state.cash, state.cashSlope, 0, 0)).filter(Boolean);
  if (!settled.length || !settled.some(({ lo }) => lo === 0)) throw new Error("The earliest fill must settle inside the hold envelope");
  const changed = settled.map((s) => restrict(s, s.firstFill, s.firstSlope, 0, baseFills[anchor] - 1)).filter(Boolean);
  const trueSplit = changed.map((s) => restrict(s, s.firstFill, s.firstSlope, 1, baseFills[anchor] - 1)).filter(Boolean)
    .map((s) => ({ ...s, lo: Math.max(1, s.lo), hi: Math.min(lot - 1, s.hi) })).filter(({ lo, hi }) => lo <= hi);
  const summarize = (states) => {
    const n = states.reduce((total, { lo, hi }) => total + hi - lo + 1, 0);
    if (!n) return { amounts: 0, smallestHeldCents: null, best: null, worst: null };
    let best, worst;
    const report = (h, gain, moved) => {
      const edgePercent = 100 * (gain - moved * PREMIUM_BPS / (10000 + PREMIUM_BPS)) / baseUnits;
      return { heldCents: h, edgePercent: Math.abs(edgePercent) <= EPS ? 0 : edgePercent };
    };
    for (const s of states) for (const h of [s.lo, s.hi]) {
      const a = report(h, s.gain + s.gainSlope * h, s.moved + s.movedSlope * h);
      if (!best || a.edgePercent > best.edgePercent + EPS ||
          (Math.abs(a.edgePercent - best.edgePercent) <= EPS && h < best.heldCents)) best = a;
      if (!worst || a.edgePercent < worst.edgePercent - EPS ||
          (Math.abs(a.edgePercent - worst.edgePercent) <= EPS && h < worst.heldCents)) worst = a;
    }
    for (const result of [best, worst]) {
      const exact = verify(result.heldCents, PREMIUM_BPS);
      if (!Number.isFinite(exact) || Math.abs(exact - result.edgePercent) > EPS) {
        throw new Error("Exact cent-hold envelope does not match whole-queue witness");
      }
    }
    return { amounts: n, smallestHeldCents: states.reduce((min, { lo }) => Math.min(min, lo), lot), best, worst };
  };
  return { premiumBps: PREMIUM_BPS, settled: summarize(settled), changed: summarize(changed), trueSplit: summarize(trueSplit) };
}

module.exports = { oneDayHoldEnvelope };
