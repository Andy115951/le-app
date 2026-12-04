const { buildDatabentoRequests } = require("./nq-databento-import");

const EPS = 1e-9, PHASES = [1, 14, 28], HURDLES = [0, 10, 50];
const sum = (list) => list.reduce((total, n) => total + n, 0);
const byWidth = (a, b) => b.width - a.width || a.date.localeCompare(b.date);

function smaller(a, b) {
  if (!b) return a;
  if (!a) return b;
  if (a.length !== b.length) return a.length < b.length ? a : b;
  return a.join() <= b.join() ? a : b;
}

function orderedPrefix(rows, already, meets) {
  const dates = [];
  let total = already;
  if (meets(total)) return dates;
  for (const { date, width } of rows) {
    total += width;
    dates.push(date);
    if (meets(total)) return dates;
  }
  return null;
}

function minFavorable(unknown, targets) {
  const exclusive = new Map(PHASES.map((phase) => [phase, []]));
  const shared = [];
  for (const row of unknown) {
    if (row.schedules.length === 1) exclusive.get(row.schedules[0]).push(row);
    else shared.push(row);
  }
  if (shared.length > 12) throw new Error("Too many overlapping dates for the exact acquisition bound");
  for (const rows of exclusive.values()) rows.sort(byWidth);
  let smallest = null;
  // Enumerate only overlapping dates; for any overlap choice each remaining requirement is independent.
  for (let mask = 0; mask < (1 << shared.length); mask++) {
    const common = shared.filter((_, i) => (mask & (1 << i)) !== 0);
    const rest = targets.map(({ phase, lower, hurdle }) => orderedPrefix(exclusive.get(phase),
      sum(common.filter((r) => r.schedules.includes(phase)).map(({ width }) => width)),
      (gain) => lower + gain > hurdle + EPS));
    if (rest.every(Boolean)) smallest = smaller(smallest, [...common.map(({ date }) => date), ...rest.flat()].sort());
  }
  return smallest;
}

function quoteBudget(plans, options = {}) {
  const buildRequests = options.buildRequests ?? buildDatabentoRequests;
  const seen = new Set(), priced = plans.filter(({ fixedEdgePercent }) => Number.isFinite(fixedEdgePercent)).map((p) => {
    const { date, schedules, fixedEdgePercent: edge, priorCloseDropEdgePercent: prior, policyEdgePercent: observed } = p;
    if (seen.has(date) || !Array.isArray(schedules) || !schedules.length || new Set(schedules).size !== schedules.length ||
        schedules.some((d) => !PHASES.includes(d)) || !Number.isFinite(prior) ||
        (p.scored && (!Number.isFinite(observed) || Math.min(Math.abs(observed), Math.abs(observed - edge)) > EPS)) ||
        (!p.scored && !["reference", "snapshot", "both"].includes(p.missing))) {
      throw new Error("Require one date per quoted or unknown funded decision and its exact action payoffs");
    }
    seen.add(date);
    return { ...p, edge, prior, lo: p.scored ? observed : Math.min(0, edge),
      hi: p.scored ? observed : Math.max(0, edge), width: p.scored ? 0 : Math.abs(edge) };
  });
  const unknown = priced.filter(({ width }) => width > EPS);
  const byDate = new Map(unknown.map((r) => [r.date, r]));
  const describe = (dates) => {
    if (dates === null) return null;
    const requests = buildRequests(dates.map((date) => byDate.get(date))).filter(({ date, role }) => {
      const { missing } = byDate.get(date);
      return missing === "both" || missing === role;
    });
    return { dates, dateCount: dates.length, missingRequestWindows: requests.length };
  };
  const phases = PHASES.map((phase) => {
    const group = priced.filter(({ schedules }) => schedules.includes(phase));
    if (!group.length) throw new Error("Each funding phase needs comparable matured lots");
    return { phase, count: group.length, lower: sum(group.map(({ lo }) => lo)), upper: sum(group.map(({ hi }) => hi)),
      baseline: Math.max(0, sum(group.map(({ edge }) => edge)), sum(group.map(({ prior }) => prior))) };
  });
  return { scope: "retrospective_quote_value_bounds_not_sampling_for_scoring_or_permission", eligibleDates: priced.length,
    unpricedDates: plans.length - priced.length, quoteSensitiveDates: unknown.length,
    unquotedSameUnitsDates: priced.filter((p) => !p.scored && p.width <= EPS).length,
    hurdles: HURDLES.map((bp) => {
      const targets = phases.map((p) => ({ ...p, hurdle: p.baseline + p.count * bp / 100 }));
      const good = minFavorable(unknown, targets);
      const failing = targets.map(({ phase, upper, hurdle }) => ({ phase, dates: orderedPrefix(
        unknown.filter(({ schedules }) => schedules.includes(phase)).sort(byWidth), 0, (cost) => upper - cost <= hurdle + EPS
      ) })).filter(({ dates }) => dates !== null).sort((a, b) => a.dates.length - b.dates.length || a.phase - b.phase)[0];
      if (good && !targets.every(({ phase, lower, hurdle }) =>
        lower + sum(good.map((day) => byDate.get(day)).filter((r) => r.schedules.includes(phase)).map(({ width }) => width)) > hurdle + EPS)) {
        throw new Error("The favorable manifest does not prove the threshold on every phase");
      }
      return { minExcessBp: bp, phases: targets.map(({ phase, count, lower, upper, baseline }) => ({
        phase, count, lowerExcessPoints: (lower - baseline) / count, upperExcessPoints: (upper - baseline) / count
      })), status: good === null ? "impossible_even_with_best_quotes" : good.length === 0 ? "already_certified" : "undetermined_without_quotes",
      favorableCertificate: describe(good), adverseCertificate: failing ? { phase: failing.phase, ...describe(failing.dates) } : null };
    }),
    authorizesChange: false };
}

module.exports = { quoteBudget, minFavorable };
