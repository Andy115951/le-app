const { alignTerms, measureFrozen } = require("./top-up-review-stage-quota-grid");
const { preparePanel, panelScore } = require("./top-up-review-stage-unit-weight");

const CANDIDATE = "interactionNext:rollingVxn1:0:90";
const PRICE = "interactionNext:rollingPrice:0:90";
const BASE = "fixed:0:0", EDGE = "paired", EPS = 1e-8;
const pick = { rule15: EDGE, rule20: EDGE };

function groupBlocks(rows) {
  const blocks = [];
  for (const row of [...rows].sort((a, b) => a.firstTrigger.localeCompare(b.firstTrigger))) {
    const last = blocks.at(-1);
    if (!last || row.firstTrigger > last.through) {
      blocks.push({ from: row.firstTrigger, through: row.mark, episodes: [row.episode] });
    } else {
      if (row.mark > last.through) last.through = row.mark;
      last.episodes.push(row.episode);
    }
  }
  return blocks;
}

function compare(rows, blocks, candidate, reference) {
  const paired = rows.map((row) => ({ ...row, lanes: row.lanes.map((lane) => ({
    [BASE]: 0, [EDGE]: Number.isFinite(lane[candidate]) && Number.isFinite(lane[reference])
      ? lane[candidate] - lane[reference] : null
  })) }));
  const score = (sample) => measureFrozen(sample, pick, false);
  const full = score(paired);
  const rounds = paired.map((row) => ({ episode: row.episode, outcome: score([row]) }));
  const signs = rounds.reduce((counts, { outcome }) => {
    if (outcome.status !== "matched") counts.unsettled++;
    else if (outcome.weakestPercent > EPS) counts.win++;
    else if (outcome.weakestPercent < -EPS) counts.loss++;
    else counts.tie++;
    return counts;
  }, { win: 0, loss: 0, tie: 0, unsettled: 0 });
  const omissions = full?.status === "matched" && blocks.length > 1 ? blocks.map(({ episodes }) => ({
    omittedEpisodes: episodes, ...score(paired.filter(({ episode }) => !episodes.includes(episode)))
  })) : [];
  return { full, signs, rounds, omissions,
    equalEpisode: full?.status === "matched" ? panelScore(
      preparePanel(paired, "equalEpisode", [EDGE]), [EDGE, EDGE], false) : null,
    worstOmission: omissions.reduce((worst, row) =>
      !worst || row.weakestPercent < worst.weakestPercent ? row : worst, null) };
}

function auditNextInteractionEpisodes(panels) {
  return {
    scope: "historical_locked_candidate_leave_one_overlapping_review_block_out",
    candidate: CANDIDATE,
    priceControl: PRICE,
    calendars: Object.fromEntries(Object.entries(panels).map(([mode, funds]) => [mode,
      Object.fromEntries(Object.entries(funds).map(([name, cases]) => {
        const { panels: aligned, excluded } = alignTerms({ [name]: cases }, [], [CANDIDATE, PRICE]);
        const rows = aligned[name];
        if (new Set(rows.map(({ episode }) => episode)).size !== rows.length ||
            rows.some(({ firstTrigger, mark }) => !firstTrigger || !mark || firstTrigger >= mark)) {
          throw new Error("Episode attribution needs unique reviews with a trigger before the settlement mark");
        }
        const blocks = groupBlocks(rows);
        return [name, { excluded, blocks, rounds: rows.map(({ episode, firstTrigger, mark, stages }) =>
          ({ episode, firstTrigger, mark, stages })),
        versusEarliest: compare(rows, blocks, CANDIDATE, BASE),
        versusPrice: compare(rows, blocks, CANDIDATE, PRICE) }];
      })) ]))
  };
}

module.exports = { CANDIDATE, PRICE, auditNextInteractionEpisodes };
