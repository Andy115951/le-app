const test = require("node:test");
const assert = require("node:assert/strict");
const { maximizeWeakestActions } = require("../lib/top-up-shared-action-bound");
const { sharedFundedDepthBound } = require("../lib/qdii-funded-depth-shared-bound");

const paths = (length) => length === 0 ? [[]] : paths(length - 1)
  .flatMap((prefix) => [0, 1, 2].map((choice) => [...prefix, choice]));
const allocations = (base, ...gains) => [0, ...gains].map((gain) => ({ base, gain }));
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("Optimistic suffix search agrees with exhaustive action schedules on conflicting scenarios", () => {
  const actions = [[[0, 0, 0], [2, -3, 3], [1, 0, 1]], [[0, 0, 0], [-1, 4, 1], [0, 1, 2]],
    [[0, 0, 0], [-1, 1, 1], [-3, 4, 4]]];
  const brute = Math.max(...paths(actions.length).map((choice) => Math.min(...[0, 1, 2].map((scenario) =>
    choice.reduce((sum, action, i) => sum + actions[i][action][scenario], 0)))));
  assert.equal(maximizeWeakestActions(actions, 3).edgePercent, brute);
  assert.throws(() => maximizeWeakestActions([[[1]]], 1), /earliest action/);
});

test("A common schedule and compressed ordinary misses reproduce the exhaustive uncompressed worst case", () => {
  const roundA = "2030-01-09", roundB = "2031-03-08";
  const make = (variant) => [
    { nominal: "2030-01-28", episode: roundA, timely: allocations(10, 4 - variant, 8), late: allocations(13, 0, 1 + variant) },
    { nominal: "2030-02-28", episode: null, timely: allocations(10, 0, 0), late: allocations(15, 0, 0) },
    { nominal: "2031-03-28", episode: roundB, timely: allocations(7, 5 + variant, 3), late: allocations(8, 1, 2) },
    { nominal: "2031-04-28", episode: null, timely: allocations(12, 0, 0), late: allocations(9, 0, 0) }
  ];
  const panel = (menus) => ({ menus, replay: ({ selected, missed, omitted }) => {
    const fills = menus.map(({ nominal, episode, timely, late }) =>
      (nominal === missed ? late : timely)[episode === omitted ? 0 : selected.get(nominal) ?? 0]);
    return 100 * fills.reduce((sum, row) => sum + row.gain, 0) / fills.reduce((sum, row) => sum + row.base, 0);
  } });
  const lanes = { x: panel(make(0)), y: panel(make(2)) };
  const out = sharedFundedDepthBound(lanes, { includeFixed: true });
  assert.equal(out.possiblePlans, 9);
  for (const [key, misses, omissions] of [["onTime", [null], [null]],
    ["upToOneMiss", [null, ...lanes.x.menus.map(({ nominal }) => nominal)], [null]],
    ["upToOneMissAndOneRoundRevert", [null, ...lanes.x.menus.map(({ nominal }) => nominal)], [null, roundA, roundB]]]) {
    const exact = ([a, b]) => {
      const selected = new Map([["2030-01-28", a], ["2031-03-28", b]]);
      return Math.min(...Object.values(lanes).flatMap(({ replay }) =>
        misses.flatMap((missed) => omissions.map((omitted) => replay({ selected, missed, omitted })))));
    };
    closeTo(out[key].edgePercent, Math.max(...paths(2).map(exact)));
    for (const { lag, edgePercent } of out[key].fixedWaits) closeTo(edgePercent, exact([lag, lag]));
  }
  assert.equal(sharedFundedDepthBound({ ...lanes, y: panel(make(2).slice(1)) }).status, "incompatible_funding_or_eligibility");
});

test("Different action menus cannot be pooled into one exact action bound", () => {
  const lanes = { a: { menus: [], lags: [0, 1, 2] }, b: { menus: [], lags: [0, 1, 2, 3] } };
  assert.equal(sharedFundedDepthBound(lanes).status, "incompatible_action_menus");
});
