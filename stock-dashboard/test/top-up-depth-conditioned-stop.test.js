const assert = require("node:assert/strict");
const test = require("node:test");
const { depthRelease, fitDepthStop, replayDepthStop } = require("../lib/top-up-depth-conditioned-stop");
const { replayStoppingRule } = require("../lib/top-up-sequential-stop");

const parents = Array.from({ length: 5 }, () => ({ down: { wait: false }, notDown: { wait: true } }));
const lots = (count, band, episode, step, direction = "down") => Array.from({ length: count }, (_, i) => ({
  active: Array.from({ length: 5 }, () => ({ direction, band, episode: episode(i) })),
  values: Array.from({ length: 6 }, (_, j) => 100 + step * j)
}));
const shallow = lots(12, "under10", () => null, -2);
const deep = lots(12, "10to15", (i) => `episode-${i % 3}`, 1);

test("an eligible depth split can override the parent, but never hold past checkpoint five", () => {
  const rules = fitDepthStop([...shallow, ...deep], parents);
  assert.ok(rules.every((day) => day.down.split && day.down.deepEpisodes === 3));
  assert.equal(depthRelease(shallow[0].active, rules), 0);
  assert.equal(depthRelease(deep[0].active, rules), 5);
  assert.equal(depthRelease([deep[0].active[0], ...shallow[0].active.slice(1)], rules), 1);
});

test("the split requires 12 lots on each side and at least three distinct deep episodes", () => {
  const repeated = lots(12, "atLeast20", (i) => `episode-${i % 2}`, 1);
  for (const sample of [[...shallow, ...repeated], [...shallow.slice(1), ...deep], [...shallow, ...deep.slice(1)]]) {
    const rules = fitDepthStop(sample, parents);
    assert.equal(rules[0].down.split, false);
    assert.equal(depthRelease(deep[0].active, rules), 0);
    assert.equal(depthRelease(lots(1, "15to20", () => "episode-0", 0, "notDown")[0].active, rules), 5);
  }
});

test("holdouts pay the same principal, reproduce the parent, and cannot overlap training", () => {
  const protocol = { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 };
  const build = (year) => Array.from({ length: 144 }, (_, i) => ({
    i, date: new Date(Date.UTC(year, 0, i + 1)).toISOString().slice(0, 10),
    deposit: i % 6 === 0, nav: 100 + (i < 72 ? 2 : -2) * (i % 6), headroom: 400
  }));
  const train = build(2030), holds = { next: build(2031) }, direction = () => "down";
  const depth = ({ i }) => i < 72 ? { band: "under10", episode: null } :
    { band: "atLeast20", episode: `episode-${Math.floor(i / 24)}` };
  const parent = replayStoppingRule(train, holds, direction, protocol);
  const report = replayDepthStop(train, holds, direction, depth, protocol, parent);
  const result = report.evaluation.next;
  assert.equal(report.activeSplits, 5);
  assert.equal(result.mark, parent.evaluations.next.mark);
  assert.equal(result.principalCents, parent.evaluations.next.principalCents);
  assert.equal(result.parent.edgeVsEarliestPercent, parent.evaluations.next.policies.sequential.edgeVsEarliestPercent);
  assert.ok(result.incrementPoints > 0);
  assert.ok(result.changes > 1);
  assert.ok(result.worstOmissionVsEarliestPercent < result.augmented.edgeVsEarliestPercent);
  assert.throws(() => replayDepthStop(train, { next: train }, direction, depth, protocol, parent), /completed training mark/);
  assert.throws(() => replayDepthStop(train, { next: build(2032) }, direction, depth, protocol, parent), /must match/);
});
