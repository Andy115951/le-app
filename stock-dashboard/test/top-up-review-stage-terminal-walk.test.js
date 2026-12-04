const test = require("node:test");
const assert = require("node:assert/strict");
const { walkTerminalFrontier } = require("../lib/top-up-review-stage-terminal-walk");

const base = "fixed:0:0", keys = [base, "wait"];
const round = (episode, firstTrigger, mark, edges, reviewIdentity = "15:synthetic") => ({
  episode, firstTrigger, mark, reviewIdentity, initialStage: 15, lanes: edges.map((edge) => ({ [base]: 0, wait: edge }))
});

test("chronological training excludes same-day and later marks, and the current episode", () => {
  const early = ["01", "02", "03", "04"].map((d) => round(`prior-${d}`, "2000-01-01", `2000-02-${d}`, [1, 1]));
  const live = round("current", "2000-06-18", "2000-07-13", [0.3, -0.2]);
  const bad = [round("same-day", "2000-05-01", live.firstTrigger, [-10, -10]),
    round("future", "2000-05-01", "2000-06-19", [-10, -10]),
    round(live.episode, "2000-04-01", "2000-05-15", [-10, -10])];
  const view = walkTerminalFrontier([...early, ...bad], { ndxCapped: [live], cathayCapped: [live] }, keys).holdouts.cathayCapped;
  const fold = view.indexOnly.shared.rounds[0];
  assert.equal(fold.indexRounds, 4);
  assert.equal(fold.latestIndexMark, "2000-02-04");
  assert.equal(fold.points[0].selected, "wait");
  assert.equal(view.indexOnly.shared.budgets[0].respectsRestoredLossBudget, false);
  assert.equal(view.indexAndNav.shared.rounds[0].points[0].selected, base);
});

test("fund confirmation only counts past cases with the same funded review identity", () => {
  const early = ["01", "02", "03", "04"].map((d) => round(`prior-${d}`, "2000-01-01", `2000-02-${d}`, [1, 1]));
  const today = round("today", "2000-06-18", "2000-07-13", [0.3, -0.2]);
  const valid = early.slice(0, 2);
  const mismatch = { ...early[2], reviewIdentity: "20:other" };
  const result = (fund) => walkTerminalFrontier(early, { ndxCapped: [today], cathayCapped: fund }, keys)
    .holdouts.ndxCapped.indexAndNav.shared.rounds[0];
  assert.equal(result([...valid, mismatch]).pairedFundRounds, 2);
  assert.equal(result([...valid, mismatch]).points[0].selected, base);
  const matched = result([...valid, early[2]]);
  assert.equal(matched.pairedFundRounds, 3);
  assert.equal(matched.points[0].selected, "wait");
});
