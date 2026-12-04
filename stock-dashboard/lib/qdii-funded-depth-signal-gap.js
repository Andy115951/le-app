const EPS = 1e-8;

function scoreFundingSignalGaps(lanes, rule) {
  const names = Object.keys(lanes);
  const base = { authorizesChange: false, rule: rule.name };
  if (!names.length || names.some((name) => !lanes[name])) return { ...base, status: "unverified_lanes" };
  const rows = lanes[names[0]].menus;
  if (names.some((name) => !lanes[name].lags.includes(rule.whenTrue) || !lanes[name].lags.includes(rule.whenFalse))) {
    return { ...base, status: "rule_outside_verified_menu" };
  }
  const dates = rows.map(({ nominal }) => nominal);
  const aligned = names.every((name) => lanes[name].menus.length === rows.length && lanes[name].menus.every((row, i) =>
    row.nominal === rows[i].nominal && row.episode === rows[i].episode));
  if (!aligned || !dates.length || new Set(dates).size !== dates.length) return { ...base, status: "unmatched_funding_dates" };
  const choose = (state) => !state ? 0 : (!rule.gate || state[rule.gate] ? rule.whenTrue : rule.whenFalse);
  const compare = (missing) => {
    const gaps = new Set(missing);
    const by = (defer) => Object.fromEntries(names.map((name) => [name, lanes[name].replaySignalGaps({ gaps, defer, choose })]));
    const fallback = by(false), defer = by(true);
    if ([...Object.values(fallback), ...Object.values(defer)].some((v) => !v || !Number.isFinite(v.edgePercent))) return null;
    const deferMinusFallbackPoints = Object.fromEntries(names.map((name) => [name, defer[name].edgePercent - fallback[name].edgePercent]));
    return { missing, fallback, defer, deferMinusFallbackPoints };
  };
  const nominal = compare([]), single = rows.map(({ nominal, episode }) => ({ nominal, episode, outcome: compare([nominal]) }));
  if (!nominal || single.some(({ outcome }) => !outcome)) return { ...base, status: "unmatched_settled_principal" };
  for (const name of names) {
    const exact = lanes[name].replay({ choose });
    if (!Number.isFinite(exact) || Math.abs(exact - nominal.fallback[name].edgePercent) > EPS ||
        Math.abs(nominal.deferMinusFallbackPoints[name]) > EPS) throw new Error("No-gap signal replay must match the original queue");
  }
  const summary = (entries) => ({ cases: entries.length,
    deferAheadInAll: entries.filter(({ outcome }) => Object.values(outcome.deferMinusFallbackPoints).every((v) => v > EPS)).length,
    deferBehindInAll: entries.filter(({ outcome }) => Object.values(outcome.deferMinusFallbackPoints).every((v) => v < -EPS)).length,
    byValuation: Object.fromEntries(names.map((name) => {
      const candidates = entries.map(({ nominal, outcome }) => ({ nominal, points: outcome.deferMinusFallbackPoints[name] }));
      return [name, { worst: candidates.reduce((a, b) => !a || b.points < a.points ? b : a, null),
        best: candidates.reduce((a, b) => !a || b.points > a.points ? b : a, null),
        fallbackBelowEarliest: entries.filter(({ outcome }) => outcome.fallback[name].edgePercent < -EPS).length,
        deferBelowEarliest: entries.filter(({ outcome }) => outcome.defer[name].edgePercent < -EPS).length }];
    })) });
  const qualified = single.filter(({ episode }) => episode);
  const byRound = Object.fromEntries([...Map.groupBy(qualified, ({ episode }) => episode)].map(([episode, entries]) =>
    [episode, compare(entries.map(({ nominal }) => nominal))]));
  if (Object.values(byRound).some((outcome) => !outcome)) return { ...base, status: "unmatched_settled_principal" };
  return { ...base, status: "historical_signal_gap_stress_not_source_reliability", nominal,
    singleGap: { all: summary(single), qualifying: summary(qualified), ordinary: summary(single.filter(({ episode }) => !episode)) },
    byRound };
}

module.exports = { scoreFundingSignalGaps };
