const { isDate } = require("./drawdown-vxn-study");

const EPS = 1e-8;
const mean = (rows, key) => rows.length ? rows.reduce((sum, row) => sum + row[key], 0) / rows.length : null;

function buildReviewConfirmation(observations, marketOnly = []) {
  const batches = new Map();
  for (const row of observations.filter(({ scoreStatus }) => scoreStatus === "matched")) {
    const { episode, date, markDate, edgeVsEarliestPercent, edgeVsFixedOnePoints, changedFills } = row;
    if (!episode || !isDate(date) || !isDate(markDate) || markDate <= date ||
        ![edgeVsEarliestPercent, edgeVsFixedOnePoints].every(Number.isFinite) || typeof changedFills !== "boolean" ||
        (!changedFills && Math.abs(edgeVsEarliestPercent) > EPS)) {
      throw new Error("Review comparison needs paired scored dates and original fill evidence");
    }
    const group = batches.get(episode) ?? { episode, from: date, through: markDate, rows: [] };
    group.rows.push(row);
    if (date < group.from) group.from = date;
    if (markDate > group.through) group.through = markDate;
    batches.set(episode, group);
  }
  const blocks = [];
  for (const group of [...batches.values()].sort((a, b) => a.from.localeCompare(b.from))) {
    const last = blocks.at(-1);
    if (!last || group.from > last.through) blocks.push({ from: group.from, through: group.through, groups: [group] });
    else {
      if (group.through > last.through) last.through = group.through;
      last.groups.push(group);
    }
  }
  const metrics = ["edgeVsEarliestPercent", "edgeVsFixedOnePoints"];
  const edges = (rows) => Object.fromEntries(metrics.map((key) => [key, mean(rows, key)]));
  const pending = [...observations.filter(({ scoreStatus }) => scoreStatus !== "matched"), ...marketOnly]
    .map(({ scoreStatus, episode, date, earliestFundDate, markDate, triggerDate, level }) => {
      const earliest = date ?? earliestFundDate;
      if (!episode || !isDate(earliest) || (markDate && (!isDate(markDate) || markDate <= earliest))) {
        throw new Error("Open review evidence needs an episode and dated lower bound");
      }
      return { scoreStatus, episode, date: date ?? null, earliestFundDate: earliest, markDate: markDate ?? null,
        triggerDate: triggerDate ?? null, level: level ?? null };
    });
  const details = blocks.map(({ from, through, groups }) => ({
    from, through, episodes: groups.map(({ episode }) => episode),
    changedFills: groups.flatMap(({ rows }) => rows).filter(({ changedFills }) => changedFills).length,
    pending: pending.filter((row) => groups.some(({ episode }) => episode === row.episode) ||
      (row.earliestFundDate <= through && (!row.markDate || row.markDate >= from))),
    ...edges(groups.map(({ rows }) => edges(rows)))
  }));
  const without = details.length > 1 ? details.map((row, i) =>
    ({ excludedFrom: row.from, excludedEpisodes: row.episodes, ...edges(details.filter((_, j) => i !== j)) })) : [];
  const beatsBoth = (row) => metrics.every((key) => row[key] > EPS);
  const averages = edges(details);
  const changedBlocks = details.filter(({ changedFills }) => changedFills > 0).length;
  const incompleteBlocks = details.filter(({ pending }) => pending.length).length;
  const state = !details.length ? "no_mature_reviews" : incompleteBlocks ? "incomplete_review_blocks" :
    changedBlocks === 0 ? "no_changed_fill_blocks" :
    changedBlocks === 1 ? "one_changed_fill_block" : !beatsBoth(averages) ? "does_not_beat_both_controls" :
    !without.every(beatsBoth) ? "depends_on_one_block" : "directionally_consistent_needs_independent_validation";
  return { scope: "read_only_overlap_block_diagnostic_no_adoption", state, changedBlocks, incompleteBlocks, pending, blocks: details,
    blocksBeatingBoth: details.filter(beatsBoth).length, averagedByBlock: averages, leaveOneBlockOut: without };
}

module.exports = { buildReviewConfirmation };
