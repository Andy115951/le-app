const EPS = 1e-8;
const DAY = 86_400_000;
const MAX_VISITS = 100_000;

function compareTailDates({ observations, menu, matchCalendar }) {
  const groupKey = ({ date, amount, lag, release }) => [date.slice(0, 4), amount, lag,
    ...(matchCalendar ? [(Date.parse(release) - Date.parse(date)) / DAY] : [])].join("/");
  const groups = new Map();
  for (const item of observations) {
    const key = groupKey(item);
    if (!groups.has(key)) groups.set(key, { count: 0, options: [] });
    groups.get(key).count++;
  }
  for (const item of menu) groups.get(groupKey(item))?.options.push(item);
  const ordered = [...groups.values()].sort((a, b) => a.options.length - b.options.length);
  const keyOf = ({ date, lag }) => date + "/" + lag;
  const observed = new Set(observations.map(keyOf));
  const observedEdge = observations.reduce((sum, item) => sum + item.edge, 0);
  const selected = new Set();
  let count = 0, better = 0, ties = 0, original = 0, visits = 0, total = 0, min = Infinity, max = -Infinity;
  function visit(group, left, from, edge, stillOriginal) {
    if (++visits > MAX_VISITS) return;
    if (group === ordered.length) {
      if (stillOriginal) { original++; return; }
      count++;
      better += Number(edge > observedEdge + EPS);
      ties += Number(Math.abs(edge - observedEdge) <= EPS);
      total += edge;
      min = Math.min(min, edge);
      max = Math.max(max, edge);
      return;
    }
    const { options } = ordered[group];
    if (!left) {
      visit(group + 1, ordered[group + 1]?.count, 0, edge, stillOriginal);
      return;
    }
    for (let i = from; i <= options.length - left && visits <= MAX_VISITS; i++) {
      const item = options[i];
      if (selected.has(item.date)) continue;
      selected.add(item.date);
      visit(group, left - 1, i + 1, edge + item.edge, stillOriginal && observed.has(keyOf(item)));
      selected.delete(item.date);
    }
  }
  if (!observed.size) return { status: "no_model_waits" };
  visit(0, ordered[0].count, 0, 0, true);
  if (visits > MAX_VISITS) return { status: "exact_enumeration_limit" };
  if (original !== 1) throw new Error("The original tail actions must appear exactly once in the matched menu");
  return { status: count ? "matched_date_alternatives" : "no_other_matched_dates",
    alternatives: count, strictlyBetter: better, tied: ties, strictlyWorse: count - better - ties,
    meanAlternativeEdgePercent: count ? total / count : null,
    observedMinusMeanPoints: count ? observedEdge - total / count : null, minEdgePercent: count ? min : null,
    maxEdgePercent: count ? max : null };
}

module.exports = { compareTailDates };
