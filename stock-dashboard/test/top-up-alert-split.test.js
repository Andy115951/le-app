const test = require("node:test");
const assert = require("node:assert/strict");
const { studyAlertSplit, studyShallowAlerts } = require("../lib/top-up-alert-split");

function bars(prices, start = "2020-01-01") {
  const day = new Date(start);
  return prices.map((adjustedClose) => {
    while ([0, 6].includes(day.getUTCDay())) day.setUTCDate(day.getUTCDate() + 1);
    const date = day.toISOString().slice(0, 10);
    day.setUTCDate(day.getUTCDate() + 1);
    return { date, adjustedClose };
  });
}

const flat = (n, value) => Array(n).fill(value);

test("use the first alert per round and only fill after the threshold close", () => {
  const market = bars([100, 89, 86, 84, 81, 79, 77, 87, 88, ...flat(18, 85)]);
  const { events, all } = studyAlertSplit({ market });
  assert.equal(all.rounds, 1);
  const [event] = events;
  assert.equal(event.alert, market[1].date);
  assert.equal(event.firstFill, market[2].date);
  assert.equal(event.mark, market[24].date);
  assert.equal(event.policies.wait15.release, market[4].date);
  assert.equal(event.policies.wait20.release, market[6].date);
  assert.equal(event.policies.wait15.reason, "depth");
  const halfWaitEdge = 50 * (86 / 81 - 1);
  assert.ok(Math.abs(event.policies.wait15.endValueEdgePercent - halfWaitEdge) < 1e-10);
  assert.equal(all.policies.wait15.edgeVsBlindSameDelayMixPoints, 0);
});

test("a gap through every level releases on the earliest fill with no timing gain", () => {
  const market = bars([100, 79, ...flat(25, 81)]);
  const [event] = studyAlertSplit({ market }).events;
  assert.equal(event.policies.wait15.release, event.firstFill);
  assert.equal(event.policies.wait20.release, event.firstFill);
  assert.equal(event.policies.wait20.endValueEdgePercent, 0);
  assert.equal(event.policies.wait20.lowFromPrincipalImprovementPoints, 0);
});

test("full recovery releases a funded tail without resetting its clock", () => {
  const market = bars([100, 89, 91, 100, 101, 80, ...flat(26, 82)]);
  const { events, all } = studyAlertSplit({ market });
  assert.equal(all.rounds, 2);
  assert.equal(events[0].policies.wait20.release, market[4].date);
  assert.equal(events[0].policies.wait20.reason, "recovered");
  assert.equal(events[1].policies.wait20.reason, "depth");
  const blind = (50 * (91 / 101 - 1) + 50 * (82 / 82 - 1)) / 4;
  assert.ok(Math.abs(all.policies.wait20.meanBlindSameDelayMixEdgePercent - blind) < 1e-10);
  assert.equal(all.policies.wait20.worstLeaveOneRoundOutEdgePercent, events[0].policies.wait20.endValueEdgePercent);
});

test("go to the deadline if neither depth nor recovery happens before its last eligible signal", () => {
  const market = bars([100, 89, ...flat(22, 86), 75, 80]);
  const [event] = studyAlertSplit({ market }).events;
  assert.equal(event.policies.wait15.reason, "deadline");
  assert.equal(event.policies.wait15.delaySessions, 22);
  assert.equal(event.policies.wait15.release, event.mark);
});

test("exclude unfinished and boundary-crossing rounds from the corresponding comparisons", () => {
  const market = bars([100, 89, 101, ...flat(24, 101), 85, 84], "2014-12-10");
  const report = studyAlertSplit({ market });
  assert.equal(report.all.rounds, 1);
  assert.equal(report.early.rounds, 0);
  assert.equal(report.later.rounds, 0);
  assert.equal(report.splitBoundaryCrossing, 1);
  assert.deepEqual(report.pending, [market[27].date]);
  assert.equal(report.later.policies.wait15.meanEndValueEdgePercent, null);
  assert.throws(() => studyAlertSplit({ market: [market[1], market[0]] }), /chronological/);
});

test("Shallow thresholds share a locked peak and wait trades only use the following close", () => {
  const market = bars([100, 95, 93, 92.5, 91, 90, 88, ...flat(24, 88)]);
  const [five, seven, ten] = studyShallowAlerts({ market }).later;
  assert.equal(five.fills.depth, 1);
  assert.equal(seven.signals, 1);
  assert.equal(ten.fills.deadline, 1);
  assert.ok(Math.abs(five.meanWaitForNextByBlockPercent - 50 * (93 / 91 / 1.001 - 1)) < 1e-8);
  assert.ok(Math.abs(seven.meanWaitForNextByBlockPercent - 50 * (91 / 88 / 1.001 - 1)) < 1e-8);
});

test("New peaks reset alerts, but overlapping outcomes do not become separate blocks", () => {
  const market = bars([100, 92, 100, 92, 100, 77, ...flat(27, 80)]);
  const [five, seven, ten] = studyShallowAlerts({ market }).later;
  assert.equal(five.signals, 3);
  assert.equal(five.sameCloseAsNextThreshold, 3);
  assert.equal(five.distinctBlocks, 1);
  assert.equal(five.meanWaitForNextByBlockPercent, 0);
  assert.equal(five.worstDropOneBlockPercent, null);
  assert.equal(seven.reachedNextThresholdDuringHistoricalEpisode, 1);
  assert.equal(ten.sameCloseAsNextThreshold, 1);
});
