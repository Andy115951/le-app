const { HEADROOM_MENU } = require("./top-up-review-stage-headroom");

const EPS = 1e-8;
const WAIT_RULES = ["all:rise1:50:strict", "all:drop2:25:strict"];
const RULES = WAIT_RULES.flatMap((id) => [id.replace(/:strict$/, ""), id]);
const navMenu = ["earliest", ...RULES].map((id) => {
  const rule = HEADROOM_MENU.find((entry) => entry.id === id);
  if (!rule) throw new Error("Missing locked headroom transfer rule");
  return { ...rule, keepTrace: true };
});
const roundId = ({ episode, reviewIdentity }) => `${episode}:${reviewIdentity}`;

function distribution(values) {
  if (!values.length) return null;
  const total = values.reduce((sum, n) => sum + n, 0);
  return { meanPercent: total / values.length, weakestPercent: Math.min(...values),
    wins: values.filter((n) => n > EPS).length, losses: values.filter((n) => n < -EPS).length,
    meanWithBestRevertedPercent: (total - Math.max(0, ...values)) / values.length };
}

function commonHeadroomTransfer(index, funds) {
  const panels = Object.entries({ index, ...funds });
  const maps = panels.map(([, rows]) => new Map(rows.map((row) => [roundId(row), row])));
  if (maps.some((m, i) => m.size !== panels[i][1].length || m.size !== maps[0].size ||
      [...maps[0].keys()].some((key) => !m.has(key)))) {
    throw new Error("Common-calendar headroom pricing must keep the same unique review sets");
  }
  const details = [], excluded = [];
  for (const [key, base] of maps[0]) {
    const rounds = maps.map((panel) => panel.get(key));
    if (rounds.some(({ status, mark, entries }) => status !== base.status || mark !== base.mark ||
        entries.join() !== base.entries.join())) {
      throw new Error("Repricing must preserve entry dates and settlement marks");
    }
    if (!base.fillSignalPaths?.length || base.fillSignalPaths.some((path) => !path)) {
      if (rounds.some(({ fillSignalPaths }) => (fillSignalPaths ?? []).map(Boolean).join() !==
          (base.fillSignalPaths ?? []).map(Boolean).join())) throw new Error("Earliest settlement must not depend on NAV");
      excluded.push({ episode: base.episode, status: base.status });
      continue;
    }
    if (rounds.some(({ fillSignalPaths: paths }) => paths?.length !== base.fillSignalPaths.length ||
        paths.some((path, i) => !path || navMenu.some(({ id }) => {
          const a = base.fillSignalPaths[i][id], b = path[id];
          return !a || !b || a.overdueDays !== b.overdueDays || a.unsettledCents !== b.unsettledCents ||
            a.amounts.join() !== b.amounts.join();
        })))) throw new Error("NAV-only repricing must preserve every dated purchase and its execution status");

    const policies = Object.fromEntries(RULES.map((id) => {
      const paths = rounds.map((entry) => entry.fillSignalPaths.map((path) => path[id]));
      if (paths[0].some(({ unsettledCents }) => unsettledCents)) return [id, null];
      if (paths.some((lanes) => lanes.some(({ edgePercent }) => !Number.isFinite(edgePercent)))) {
        throw new Error("Matched terminal edges must be finite");
      }
      const outcomes = Object.fromEntries(paths.map((lanes, i) => [
        panels[i][0], { timely: lanes[0].edgePercent, weakest: Math.min(...lanes.map(({ edgePercent }) => edgePercent)),
          weakestSamePathVsIndex: Math.min(...lanes.map(({ edgePercent }, j) => edgePercent - paths[0][j].edgePercent)) }
      ]));
      return [id, { outcomes, overdue: paths[0].some(({ overdueDays }) => overdueDays > 0) }];
    }));
    details.push({ episode: base.episode, reviews: base.reviewIdentity, mark: base.mark, policies });
  }
  return { scope: "locked_daily_headroom_rules_common_dealing_and_cash_paths_not_independent",
    matchedBaselineRounds: details.length, excluded,
    policies: Object.fromEntries(RULES.map((id) => {
      const scores = details.flatMap(({ policies }) => policies[id] ? [policies[id]] : []);
      const fundNames = Object.keys(funds);
      return [id, { matchedRounds: scores.length, unsettledRounds: details.length - scores.length,
        overdueRounds: scores.filter(({ overdue }) => overdue).length,
        valuations: Object.fromEntries(panels.map(([name]) => [name, {
          timely: distribution(scores.map(({ outcomes }) => outcomes[name].timely)),
          weakest: distribution(scores.map(({ outcomes }) => outcomes[name].weakest)),
          weakestSamePathVsIndex: distribution(scores.map(({ outcomes }) => outcomes[name].weakestSamePathVsIndex))
        }])),
        weakestAcrossFunds: fundNames.length ? distribution(scores.map(({ outcomes }) =>
          Math.min(...fundNames.map((name) => outcomes[name].weakest)))) : null }];
    })), rounds: details };
}

module.exports = { commonHeadroomTransfer, HEADROOM_TRANSFER_MENU: navMenu };
