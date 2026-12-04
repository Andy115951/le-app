const { cutoffWeights, expectedAccess } = require("./top-up-review-stage-cutoff-reliability");

const RATES = [0, 5, 10, 25, 50, 75, 100];
const EPS = 1e-10;

function gainPolynomial({ lanes, laneBaselineUnits }, rule, sync) {
  const slots = lanes.length === 4 && !sync ? [0, 1, 2, 3] : [0, lanes.length - 1];
  const gains = slots.map((i) => laneBaselineUnits[i] * lanes[i][rule]);
  if (slots.some((i, j) => !Number.isFinite(lanes[i][rule]) || !Number.isFinite(gains[j]))) return null;
  const [a, b, c, d] = gains;
  return slots.length === 2 ? [a, b - a, 0] : [a, b + c - 2 * a, a - b - c + d];
}

function roots(raw) {
  const scale = Math.max(...raw.map(Math.abs));
  if (!scale) return [];
  const [a, b, c] = raw.map((value) => value / scale);
  if (Math.abs(c) <= EPS) return Math.abs(b) <= EPS ? [] : [-a / b];
  const discriminant = b * b - 4 * c * a;
  if (discriminant < -EPS) return [];
  if (discriminant <= EPS) return [-b / (2 * c)];
  const q = -(b + (b >= 0 ? 1 : -1) * Math.sqrt(discriminant)) / 2;
  return [q / c, a / q];
}

function positiveAccessRanges(rows, rule, synchronized, restore) {
  if (!rows.length) return { status: "no_rounds", intervals: [] };
  const terms = rows.map((row) => gainPolynomial(row, rule, synchronized));
  if (terms.some((term) => !term)) return { status: "unsettled_interior", intervals: [] };
  const total = [0, 1, 2].map((i) => terms.reduce((sum, term) => sum + term[i], 0));
  // With positive reference units, only the expected gain's numerator can change its sign.
  const constraints = [total, ...(restore ? terms.map((term) => total.map((value, i) => value - term[i])) : [])];
  const points = [0, ...constraints.flatMap(roots).filter((x) => x > EPS && x < 1 - EPS).sort((a, b) => a - b), 1]
    .filter((x, i, spans) => !i || x - spans[i - 1] > EPS);
  const positive = (x) => constraints.every(([a, b, c]) => a + x * (b + x * c) > EPS * (Math.abs(a) + Math.abs(b) + Math.abs(c)));
  const intervals = points.slice(0, -1).flatMap((from, i) => {
    const through = points[i + 1];
    if (!positive((from + through) / 2)) return [];
    return [{ fromPercent: 100 * from, throughPercent: 100 * through,
      includesFrom: positive(from), includesThrough: positive(through) }];
  });
  return { status: "matched", intervals };
}

function auditSplitReliability(rows, rule) {
  for (const { lanes, laneBaselineUnits } of rows) {
    cutoffWeights(lanes.length, 0, false);
    if (lanes.length !== laneBaselineUnits.length || laneBaselineUnits.some((units) => !(Number.isFinite(units) && units > 0))) {
      throw new Error("Split reliability needs each cutoff's positive reference units");
    }
  }
  return Object.fromEntries([false, true].map((sameRound) => [
    sameRound ? "synchronizedWithinRound" : "independent",
    { scenarios: Object.fromEntries(RATES.map((percent) => [percent, expectedAccess(rows, rule, percent / 100, sameRound)])),
      positive: positiveAccessRanges(rows, rule, sameRound, false),
      positiveAfterOneRoundRestored: positiveAccessRanges(rows, rule, sameRound, true) }
  ]));
}

module.exports = { auditSplitReliability };
