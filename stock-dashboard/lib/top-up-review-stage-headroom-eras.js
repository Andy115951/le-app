const { HEADROOM_TRANSFER_MENU } = require("./top-up-review-stage-headroom-transfer");

const EPS = 1e-8;
const HEADROOM_ERA_CAPS = [10000, 20000, 40000, 100000];
const HEADROOM_ERA_MENU = HEADROOM_TRANSFER_MENU.filter(({ id }) => id === "earliest" || id.endsWith(":strict"))
  .map(({ keepTrace, ...rule }) => rule);
const eraOf = ({ firstTrigger }) => {
  if (firstTrigger < "2000-01-01") return "1987-1999";
  if (firstTrigger < "2010-01-01") return "2000-2009";
  if (firstTrigger < "2020-01-01") return "2010-2019";
  return "2020-onward";
};

function stats(values) {
  if (!values.length) return null;
  const total = values.reduce((sum, v) => sum + v, 0);
  return { meanPercent: total / values.length,
    wins: values.filter((v) => v > EPS).length, losses: values.filter((v) => v < -EPS).length,
    meanWithBestRevertedPercent: (total - Math.max(0, ...values)) / values.length };
}

const keyOf = ({ episode, reviewIdentity }) => episode + ":" + reviewIdentity;

function auditHeadroomEras(rowsByCap) {
  const sets = Object.entries(rowsByCap).map(([cap, rows]) => [cap, rows, new Map(rows.map((r) => [keyOf(r), r]))]);
  const baseline = sets[0]?.[2];
  if (!baseline || sets.some(([, list, rows]) => rows.size !== list.length || rows.size !== baseline.size ||
      [...baseline.keys()].some((key) => !rows.has(key)))) {
    throw new Error("Capacity stress requires the same unique review sets in every cap");
  }
  const reports = Object.fromEntries(HEADROOM_ERA_MENU.filter(({ id }) => id !== "earliest").map(({ id }) => {
    const rounds = [], excluded = [];
    for (const [key, anchor] of baseline) {
      if (!anchor.firstTrigger) throw new Error("Capacity stress needs the first trigger date");
      const paired = sets.map(([cap, , rows]) => [cap, rows.get(key)]);
      if (paired.some(([, row]) => row.mark !== anchor.mark || row.firstTrigger !== anchor.firstTrigger)) {
        throw new Error("Capacity stress cannot move the trigger or valuation date");
      }
      const rejected = paired.find(([, { fillSignalPaths }]) =>
        !fillSignalPaths?.length || fillSignalPaths.some((path) => !path || path[id].unsettledCents > 0));
      if (rejected) {
        excluded.push({ episode: anchor.episode, capCents: +rejected[0],
          status: anchor.status === "awaiting_mark" ? "awaiting_mark" : "unmatched_principal" });
        continue;
      }
      const caps = Object.fromEntries(paired.map(([cap, { fillSignalPaths }]) => {
        const paths = fillSignalPaths.map((path) => path[id]);
        if (paths.some((r) => !Number.isFinite(r.edgePercent))) throw new Error("Need fully settled finite edges");
        return [cap, { weakest: Math.min(...paths.map((r) => r.edgePercent)),
          overdue: paths.some((r) => r.overdueDays > 0) }];
      }));
      rounds.push({ episode: anchor.episode, firstTrigger: anchor.firstTrigger, era: eraOf(anchor), caps,
        weakest: Math.min(...Object.values(caps).map((r) => r.weakest)) });
    }
    const eras = ["1987-1999", "2000-2009", "2010-2019", "2020-onward"];
    const cohort = (rows) => ({ rounds: rows.length, weakestAcrossCaps: stats(rows.map((row) => row.weakest)),
      byCap: Object.fromEntries(sets.map(([cap]) => [cap, { weakestAccess: stats(rows.map((row) => row.caps[cap].weakest)),
        overdueRounds: rows.filter((row) => row.caps[cap].overdue).length }])) });
    return [id, { ...cohort(rounds), eras: Object.fromEntries(eras.map((era) => [era,
      cohort(rounds.filter((row) => row.era === era))])), excluded, events: rounds }];
  }));
  return { scope: "fixed_guarded_rules_historical_index_and_hypothetical_caps_not_fund_returns",
    capCents: sets.map(([cap]) => +cap), reports };
}

module.exports = { HEADROOM_ERA_CAPS, HEADROOM_ERA_MENU, auditHeadroomEras };
