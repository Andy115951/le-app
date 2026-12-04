const { DELAY_HORIZONS } = require("./top-up-review-stage-delay-horizon");
const { ADAPTIVE_RELEASES } = require("./top-up-review-stage-adaptive-release");

const RULES = [...DELAY_HORIZONS.map((days) => `wait:${days}`), ...ADAPTIVE_RELEASES];
const COMMON_FUNDS = ["common/cathay", "common/guangfa", "common/dacheng"];
const EPS = 1e-8, ALPHA = 0.05;

function nonoverlapping(rows) {
  let last = "";
  return rows.slice().sort((a, b) => a.mark.localeCompare(b.mark) || a.from.localeCompare(b.from))
    .filter(({ from, mark }) => {
      if (from <= last) return false;
      last = mark;
      return true;
    });
}

function summarize(rounds, rule, maxMisses, directionalResolution) {
  const result = { rounds: rounds.length, unmatched: 0, unchanged: 0, changed: 0, wins: 0, losses: 0, tiesAfterChange: 0 };
  const directional = [];
  for (const round of rounds) {
    const lanes = round.panels.flatMap(({ lanes }) => {
      // A two-receipt round orders paths as TT, TM, MT, MM.
      const through = maxMisses ? Math.min(lanes.length, 3) : 1;
      return lanes.slice(0, through);
    });
    if (lanes.some((lane) => !Number.isFinite(lane[rule]) || typeof lane[`moved:${rule}`] !== "boolean")) {
      result.unmatched++;
      continue;
    }
    if (!lanes.some((lane) => lane[`moved:${rule}`])) {
      if (lanes.some((lane) => Math.abs(lane[rule]) > EPS)) throw new Error("An unchanged fill cannot produce a timing edge");
      result.unchanged++;
      continue;
    }
    result.changed++;
    const weakest = Math.min(...lanes.map((lane) => lane[rule]));
    if (weakest > EPS) result.wins++;
    else if (weakest < -EPS) result.losses++;
    else result.tiesAfterChange++;
    if (Math.abs(weakest) > EPS) directional.push(round);
  }
  if (!directionalResolution) return result;
  const disjoint = nonoverlapping(directional).length;
  // This is the most favorable possible tail under independent fair signs, not an observed p-value.
  return { ...result, directionalNonoverlappingRounds: disjoint, optimisticOneSidedTailFloor: disjoint ? 2 ** -disjoint : null };
}

function auditExecutionEvidence(panels) {
  const key = ({ episode, entries, mark }) => JSON.stringify([episode, entries, mark]);
  const make = (rows, same) => rows.map((row) => {
    if (![1, 2].includes(row.entries.length) || row.lanes.length !== 2 ** row.entries.length || !(row.mark >= row.entries.at(-1))) {
      throw new Error("Execution evidence requires dated settlement windows and all cutoff lanes");
    }
    return { from: row.entries[0], mark: row.mark, panels: same(row) };
  });
  const cohort = (rounds, singlePanel) => Object.fromEntries(RULES.map((rule) => [rule, {
    timely: summarize(rounds, rule, 0, singlePanel), atMostOneMiss: summarize(rounds, rule, 1, false)
  }]));
  const align = COMMON_FUNDS.every((id) => Object.hasOwn(panels, id)) && COMMON_FUNDS.slice(1).map((id) =>
    new Map(panels[id].map((row) => [key(row), row])));
  const joined = align && make(panels[COMMON_FUNDS[0]].filter((row) => align.every((map) => map.has(key(row)))),
    (row) => [row, ...align.map((map) => map.get(key(row)))]);
  return { scope: "historical_fill_activity_and_optimistic_sample_resolution_not_inference",
    alpha: ALPHA,
    minimumAllWinRounds: Object.fromEntries([1, RULES.length].map((count) => [count, Math.ceil(Math.log2(count / ALPHA))])),
    panels: Object.fromEntries(Object.entries(panels).map(([id, rows]) => [id, cohort(make(rows, (row) => [row]), true)])),
    fundAgreement: joined ? { funds: COMMON_FUNDS, rounds: joined.length, rules: cohort(joined, false) } : null };
}

module.exports = { auditExecutionEvidence };
