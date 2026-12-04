const HURDLES_BPS = [0, 5, 10];
const EPS = 1e-8;

function worstShareExcess(items, hurdlePercent, restore) {
  const states = items.map(({ options }) => ({
    gain: Math.min(...options.map(({ gain, units }) => gain[0].ready - hurdlePercent * units)),
    reverted: Math.min(...options.map(({ units }) => -hurdlePercent * units))
  }));
  const total = states.reduce((sum, { gain }) => sum + gain, 0);
  // Reverting one round keeps its earliest shares in the denominator.
  return restore ? total - Math.max(0, ...states.map(({ gain, reverted }) => gain - reverted)) : total;
}

function maximumStressWeight(nominal, stressed, requirePositiveNominal = false) {
  if (!Number.isFinite(nominal) || !Number.isFinite(stressed)) return null;
  if (nominal < -EPS || requirePositiveNominal && nominal <= EPS) return null;
  return stressed >= -EPS ? 1 : Math.max(0, nominal) / (Math.max(0, nominal) - stressed);
}

function assessQuotaReliability(rounds) {
  if (!rounds.length || rounds.some(({ regular, shocks }) => !regular || shocks.some(({ paths }) => !paths))) return null;
  const nominal = rounds.map(({ regular }) => regular);
  const cutStates = rounds.flatMap(({ shocks }, i) => shocks.map(({ paths }) => nominal.map((row, j) => j === i ? paths : row)));
  if (!cutStates.length) throw new Error("A quota reliability envelope needs tested lower-capacity paths");
  const result = (restore) => Object.fromEntries(HURDLES_BPS.map((bps) => {
    const a = worstShareExcess(nominal, bps / 100, restore);
    const b = Math.min(...cutStates.map((rows) => worstShareExcess(rows, bps / 100, restore)));
    return [bps, maximumStressWeight(a, b, bps === 0)];
  }));
  return { noRestoration: result(false), oneRestoration: result(true) };
}

function combineQuotaReliability(groups) {
  if (!groups.length || groups.some((rows) => rows.length !== groups[0].length ||
      rows.some(({ id }, i) => id !== groups[0][i].id))) throw new Error("Quota reliability needs the same ordered policy menu");
  const summarize = (metric, bps) => {
    const eligible = groups[0].flatMap(({ id, stage15, stage20 }, i) => {
      if (stage15 + stage20 === 0) return [];
      const values = groups.map((rows) => rows[i].quotaReliability?.[metric][bps]);
      return values.every(Number.isFinite) ? [{ id, maxStressWeight: Math.min(...values), totalWaitPercent: stage15 + stage20 }] : [];
    }).sort((a, b) => b.maxStressWeight - a.maxStressWeight || a.totalWaitPercent - b.totalWaitPercent);
    const { id, maxStressWeight } = eligible[0] ?? {};
    return { eligibleWaitPolicies: eligible.length, best: id ?? null, maxStressWeight: maxStressWeight ?? null };
  };
  return Object.fromEntries(["noRestoration", "oneRestoration"].map((key) =>
    [key, Object.fromEntries(HURDLES_BPS.map((bps) => [bps, summarize(key, bps)]))]));
}

module.exports = { HURDLES_BPS, worstShareExcess, maximumStressWeight, assessQuotaReliability, combineQuotaReliability };
