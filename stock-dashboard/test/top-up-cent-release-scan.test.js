const assert = require("node:assert/strict");
const test = require("node:test");
const { traceReviewAccess } = require("../lib/top-up-review-round-access");
const { costExposure, netEdge } = require("../lib/top-up-joint-friction");
const { prepareCentPanels, centLane, scoreCentLane, scanCentReleaseProfiles } = require("../lib/top-up-cent-release-scan");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const build = (caps, minimum) => {
  const rows = caps.map((headroom, i) => ({ date: `2030-08-${String(i + 1).padStart(2, "0")}`,
    headroom, minOrderCents: minimum, nav: i === 0 ? 2 : 1 }));
  return { rows, cases: [{ entries: [rows[0].date], stages: [15], mark: rows.at(-1).date,
    episode: rows[0].date, status: "matched" }] };
};

test("a binding queue can absorb a half-lot wait without changing fills", () => {
  const model = build([50, 50, 50, 50, 50, 50, 50], 1);
  const { sample: [round] } = prepareCentPanels({ sample: model }, 100, protocol);
  const timely = centLane(round.lanes[0], "both", 1);
  assert.equal(scoreCentLane(timely, 50, 10).movedCents, 0);
  assert.equal(scoreCentLane(timely, 51, 10).movedCents, 1);
  assert.equal(scoreCentLane(centLane(round.lanes[1], "both", 1), 100, 10).movedCents, 0);
  const report = scanCentReleaseProfiles({ panels: { earlier: model }, lot: 100, protocol });
  assert.equal(report.candidates, 1500);
  assert.equal(report.firstChangedHeldCents["both:1"].earlier, 51);
});

test("cent replay matches the shared queue and ignores the option to advance unavailable cash", () => {
  const model = build([60, 60, 50, 50, 50, 50, 50], 10);
  const { sample: [round] } = prepareCentPanels({ sample: model }, 100, protocol);
  const lane = centLane(round.lanes[0], "15", 2);
  const actual = traceReviewAccess(model.rows, [{ index: 0 }], 100, protocol, [2], [47]);
  const expected = costExposure(model.rows.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: lane.baseline[i], candidateCents: actual.amounts[i] })));
  const cents = scoreCentLane(lane, 47, 10);
  const edge = netEdge((expected.candidateUnits / expected.earliestUnits - 1) * 100,
    expected.movedUnits / expected.earliestUnits, 0, 10, 0);
  assert.ok(Math.abs(cents.gain / cents.units - edge) < 1e-10);
  assert.equal(scoreCentLane(centLane(round.lanes[0], "20", 2), 47, 10).movedCents, 0);
});

test("the last mark must compare equal principal, even when a small first tranche misses the minimum", () => {
  const model = build([60, 60, 50], 40);
  const { sample: [round] } = prepareCentPanels({ sample: model }, 100, protocol);
  const lane = centLane(round.lanes[0], "both", 2);
  assert.ok(scoreCentLane(lane, 0, 10));
  assert.equal(scoreCentLane(lane, 80, 10), null);
});

test("a missed first receipt can share one opening with the second without doubling its daily cap", () => {
  const model = build(Array(11).fill(80), 5);
  Object.assign(model.cases[0], { entries: model.rows.slice(0, 2).map(({ date }) => date), stages: [15, 20] });
  const { sample: [round] } = prepareCentPanels({ sample: model }, 100, protocol);
  const firstMissed = centLane(round.lanes[2], "both", 2);
  assert.equal(firstMissed.arrivals[0].index, firstMissed.arrivals[1].index);
  const actual = traceReviewAccess(model.rows.slice(1), [{ index: 1 }, { index: 1 }], 100, protocol, [0, 2], [60, 60]);
  const price = costExposure(model.rows.slice(1).map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: firstMissed.baseline[i], candidateCents: actual.amounts[i] })));
  assert.equal(actual.invested, 200);
  assert.ok(actual.amounts.every((amount) => amount <= 80));
  assert.equal(scoreCentLane(firstMissed, 60, 0).gain / firstMissed.baseUnits, 100 * (price.candidateUnits / price.earliestUnits - 1));
});
