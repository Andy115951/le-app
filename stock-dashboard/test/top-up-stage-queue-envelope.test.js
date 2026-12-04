const assert = require("node:assert/strict");
const test = require("node:test");
const { prepareCentPanels, centLane, scoreCentLane } = require("../lib/top-up-cent-release-scan");
const { searchStageQueues, compileLane, laneBounds, evaluatePoint, constraintsFor } = require("../lib/top-up-stage-queue-envelope");

const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
const navs = [1.5, 1.8, 1, 2.1, 1.4, 0.9, 1.7, 0.8, 1.2, 0.7];
const rows = navs.map((nav, i) => ({ date: `2031-02-${String(i + 1).padStart(2, "0")}`, nav,
  headroom: [7, 8, 8, 10][i % 4], minOrderCents: i % 3 + 2 }));
const lot = 12;
const cases = [{ episode: rows[0].date, entries: [rows[0].date, rows[2].date], stages: [15, 20], mark: rows.at(-1).date, status: "matched" }];
const { sample } = prepareCentPanels({ sample: { rows, cases } }, lot, protocol);

test("interval bounds dominate every cent split, including missed and overlapping arrivals", () => {
  for (const input of sample[0].lanes) {
    const lane = compileLane(input, [2, 1], 10);
    const setup = { lanes: [lane], constraints: [{ ids: [0], units: lane.baseUnits }] };
    for (const box of [[[0, 12], [0, 12]], [[4, 8], [7, 11]], [[8, 9], [0, 1]]]) {
      const high = laneBounds(lane, box) / lane.baseUnits;
      for (let x = box[0][0]; x <= box[0][1]; x++) for (let y = box[1][0]; y <= box[1][1]; y++) {
        const exact = evaluatePoint(setup, [x, y]);
        assert.ok(exact <= high + 1e-8);
        assert.ok(exact === -Infinity || Math.abs(exact - laneBounds(lane, [[x, x], [y, y]]) / lane.baseUnits) < 1e-8);
      }
    }
  }
});

test("independent day replay reduces to the same one-tail queue when both stages use the same decision", () => {
  const lane = sample[0].lanes[0];
  const legacy = scoreCentLane(centLane(lane, "both", 2), 9, 10);
  const isolated = { lanes: [compileLane(lane, [2, 2], 10)], constraints: [{ ids: [0], units: lane.baseUnits }] };
  assert.ok(Math.abs(evaluatePoint(isolated, [9, 9]) - legacy.gain / legacy.units) < 1e-9);
});

test("a completed tiny search matches exhaustive runs, while a bounded search reports its remaining upper", () => {
  const panels = { real: { rounds: sample, stress: true } };
  for (const restore of [false, true]) {
    const base = constraintsFor(panels, { restore });
    let exhaustive = 0;
    for (let a = 0; a <= 2; a++) for (let b = 0; b <= 2; b++) {
      const entry = { ...base, lanes: base.lanes.map((lane) => compileLane(lane, [a, b], 10)) };
      for (let x = 0; x <= lot; x++) for (let y = 0; y <= lot; y++) exhaustive = Math.max(exhaustive, evaluatePoint(entry, [x, y]));
    }
    const full = searchStageQueues({ panels, lot, restore, maxDays: 2, maxBoxes: 10000 });
    assert.equal(full.status, "certified_to_tolerance");
    assert.ok(Math.abs(full.best.percent - exhaustive) < 1e-7);
    const thin = searchStageQueues({ panels, lot, restore, maxDays: 2, maxBoxes: 9 });
    assert.ok(thin.best.percent <= exhaustive + 1e-7 && thin.upperPercent >= exhaustive - 1e-7);
  }
});
