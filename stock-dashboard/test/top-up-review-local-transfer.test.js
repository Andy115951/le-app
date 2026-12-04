const assert = require("node:assert/strict");
const { test } = require("node:test");
const { selectLocalOnlyRounds } = require("../lib/top-up-review-local-transfer");

const round = (episode, firstTrigger, mark, status = "matched") => ({ episode, firstTrigger, mark, status });

test("coincident and touching windows are not counted as separate evidence", () => {
  const original = [round("original", "2029-01-01", "2029-01-10"), round("open", "2029-02-01", null, "awaiting_mark")];
  const result = selectLocalOnlyRounds(original, [
    round("duplicate", "2029-01-10", "2029-01-13"),
    round("independent", "2029-01-11", "2029-01-22"),
    round("overlap", "2029-01-22", "2029-01-27"),
    round("open overlap", "2029-02-02", "2029-02-25"),
    round("after cutoff", "2029-02-27", "2029-03-07"),
    round("unmatched", "2029-02-28", null, "unmatched_principal")
  ].reverse(), "2029-03-01");
  assert.deepEqual(result.matched.map(({ episode }) => episode), ["independent"]);
  assert.deepEqual(result.excluded, [
    { episode: "duplicate", status: "overlaps_original_review", against: "original" },
    { episode: "overlap", status: "overlaps_earlier_local_review", against: "independent" },
    { episode: "open overlap", status: "overlaps_original_review", against: "open" },
    { episode: "after cutoff", status: "unsettled_at_boundary", against: null },
    { episode: "unmatched", status: "unmatched_principal", against: null }
  ]);
});
