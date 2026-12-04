const assert = require("node:assert/strict");
const { test } = require("node:test");
const { CANDIDATE, PRICE, auditNextInteractionEpisodes } = require("../lib/top-up-review-stage-next-episodes");

function simulated(episode, firstTrigger, mark, weight, edges, unsettled = false) {
  return { episode, firstTrigger, mark, reviewIdentity: `15:${firstTrigger}`, entries: [firstTrigger], stages: [15],
    status: "matched", fundedPrincipalCents: 100, laneBaselineUnits: edges.flatMap(() => [weight, weight]),
    lanes: edges.flatMap(() => [{ "fixed:0:0:0:0": 0 }, { "fixed:0:0:0:0": 0 }]),
    fillSignalPaths: edges.map(([candidate, control]) => ({
      earliest: { edgePercent: 0 }, [CANDIDATE]: { edgePercent: candidate, unsettledCents: unsettled ? 1 : 0 },
      [PRICE]: { edgePercent: control }
    })) };
}

const audit = (rows) => auditNextInteractionEpisodes({ common: { example: rows } }).calendars.common.example;

test("overlapping rounds are removed together and the same cutoff is used for both policies", () => {
  const a = simulated("2030-01-01", "2030-01-02", "2030-01-10", 3, [[9, 10], [8, 10]]);
  const b = simulated("2030-01-09", "2030-01-10", "2030-01-20", 1, [[-2, -3], [-1, -3]]);
  const c = simulated("2030-01-22", "2030-01-23", "2030-02-10", 1, [[-3, -3], [-1, -1]]);
  const { blocks, versusEarliest, versusPrice } = audit([b, c, a]);
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { from: a.firstTrigger, through: b.mark, episodes: [a.episode, b.episode] });
  assert.deepEqual(versusEarliest.signs, { win: 1, loss: 2, tie: 0, unsettled: 0 });
  assert.equal(versusEarliest.full.weakestPercent, 3.8);
  assert.equal(versusEarliest.equalEpisode.weakestPercent, 1);
  assert.equal(versusEarliest.worstOmission.weakestPercent, -3);
  assert.deepEqual(versusEarliest.worstOmission.omittedEpisodes, [a.episode, b.episode]);
  assert.equal(versusPrice.full.weakestPercent, -1);
  assert.deepEqual(versusPrice.signs, { win: 1, loss: 1, tie: 1, unsettled: 0 });
});

test("an unsettled policy is not a tie and cannot be salvaged by omitting it", () => {
  const a = simulated("2030-01-01", "2030-01-02", "2030-01-10", 2, [[0, 0]], true);
  const b = simulated("2030-01-19", "2030-01-20", "2030-02-10", 2, [[1, 0]]);
  const missing = { ...b, episode: "2031-01-01", status: "unavailable" };
  const result = audit([a, b, missing]);
  assert.deepEqual(result.excluded, [{ episode: missing.episode, unavailableIn: ["example"] }]);
  assert.deepEqual(result.versusEarliest.full, { status: "unsettled_rule" });
  assert.equal(result.versusEarliest.signs.unsettled, 1);
  assert.equal(result.versusPrice.equalEpisode, null);
  assert.equal(result.versusPrice.worstOmission, null);
  assert.deepEqual(result.versusPrice.omissions, []);
  assert.equal(audit([]).versusEarliest.full, null);
  assert.equal(audit([b]).versusEarliest.worstOmission, null);
});
