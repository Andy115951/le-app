const assert = require("node:assert/strict");
const test = require("node:test");
const { createEpisodeAge, depthGroups, routeSpeedPanel } = require("../lib/top-up-depth-speed-profiles");

test("episode speed counts preceding sessions, not calendar days or the dealing session", () => {
  const age = createEpisodeAge(["2030-01-04", "2030-01-07", "2030-01-08", "2030-01-09"].map((date) => ({ date })));
  assert.equal(age("2030-01-04", "2030-01-07"), 0);
  assert.equal(age("2030-01-04", "2030-01-09"), 2);
  assert.throws(() => age("2030-01-07", "2030-01-07"), /known before dealing/);
});

test("each stage routes its shares into a single bucket without changing baseline units", () => {
  const entries = ["2030-01-07", "2030-01-09"];
  const episode = "2030-01-04";
  const age = (from, date) => date === entries[0] ? 1 : 10;
  const stage = (value) => ({ earliest: 0, 1: value, 2: 0, 3: 0, 4: 0, 5: 0 });
  const round = { episode, entries, stages: [15, 20], lanes: [[], [entries[1]], [entries[0]], entries].map((missedDates) =>
    ({ units: 5, missedDates, tenBps: [stage(10), stage(20)] })) };
  assert.deepEqual(depthGroups(round, age, 5), ["15fast", "20slow"]);
  const first = routeSpeedPanel("example", [round], age, 5, ["15fast", "20slow"], false).items[0].options[0];
  assert.equal(first.units, 5);
  assert.deepEqual(first.gain.map((group) => group["1"]), [10, 0, 0, 20]);
  const limited = routeSpeedPanel("example", [round], age, 5, ["20slow"], false).items[0].options[0];
  assert.deepEqual(limited.gain.map((group) => group["1"]), [0, 0, 0, 20]);
});
