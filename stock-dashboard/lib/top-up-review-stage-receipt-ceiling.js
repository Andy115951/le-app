const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");

const CANDIDATES = ["0:0", "50:0", "0:50", "50:50"];
const BASE = CANDIDATES[0], REPLAY = "selected", EPS = 1e-8;

function receiptSignalCeiling(panels) {
  const groups = Object.values(panels);
  const anchor = groups[0];
  if (!anchor?.length) return null;
  if (groups.some((rows) => rows.length !== anchor.length || rows.some((row, i) =>
    row.episode !== anchor[i].episode || row.entries.join() !== anchor[i].entries.join() ||
    row.lanes.length !== anchor[i].lanes.length || row.lanes.some((lane) => lane[BASE] !== 0)))) {
    throw new Error("Joint receipt ceiling needs identical review dates and access lane order");
  }
  // A chosen pair is reused across every lane, including lanes that differ only in a later missed cutoff.
  const menu = anchor.map((_, i) => {
    const signatures = new Set();
    return CANDIDATES.filter((id) => {
      const sig = JSON.stringify(groups.flatMap((rows) => rows[i].lanes.map((lane) => lane[id] ?? null)));
      if (signatures.has(sig)) return false;
      signatures.add(sig);
      return true;
    });
  });
  const options = [0, 1, 2].flatMap((misses) => [false, true].map((restored) => ({
    misses, restored, percent: 0, roundsWithWait: []
  })));
  let assignments = 0;
  const visit = (ids) => {
    if (ids.length !== anchor.length) {
      for (const id of menu[ids.length]) visit([...ids, id]);
      return;
    }
    assignments++;
    const replay = groups.map((rows) => rows.map((row, i) => ({ ...row,
      lanes: row.lanes.map((lane) => ({ [REPLAY]: lane[ids[i]] })) })));
    for (const misses of [0, 1, 2]) {
      const results = replay.map((rows) => exactMissBudget(rows, REPLAY, misses));
      if (results.some((row) => row.status !== "matched")) continue;
      for (const restored of [false, true]) {
        const score = Math.min(...results.map((row) => row[restored ? "oneRoundRestoredPercent" : "percent"]));
        const best = options[misses * 2 + Number(restored)];
        if (score <= best.percent + EPS) continue;
        best.percent = score;
        best.roundsWithWait = ids.flatMap((id, i) => id === BASE ? [] : [{ episode: anchor[i].episode, rule: id }]);
      }
    }
  };
  visit([]);
  return { rounds: anchor.length, valuations: Object.keys(panels), assignments, options };
}

module.exports = { receiptSignalCeiling };
