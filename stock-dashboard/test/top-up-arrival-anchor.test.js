const assert = require("node:assert/strict");
const test = require("node:test");
const { anchorLag, auditAnchorCeiling, compareWindows, latestPriorCloses, priceAnchorMenu } = require("../lib/top-up-arrival-anchor");

test("the anchor and each checkpoint use strictly earlier closes across calendar gaps", () => {
  const days = ["2030-01-03", "2030-01-04", "2030-01-07", "2030-01-08"];
  const market = ["2030-01-02", ...days].map((date, i) => ({ date, adjustedClose: [100, 101, 99, 90, 95][i] }));
  const closes = latestPriorCloses(days.map((date) => ({ date })), market);
  assert.deepEqual(closes, [100, 101, 99, 90]);
  assert.equal(anchorLag(closes, 0, { lag: 3, dropBps: 100 }), 2);
  assert.equal(anchorLag(closes, 0, { lag: 3, dropBps: 200 }), 3);
  assert.equal(anchorLag(closes, 0, { lag: 3, dropBps: null }), 3);
  assert.throws(() => anchorLag([null, 99], 0, { lag: 3, dropBps: 100 }), /known prior close/);
});

const window = ({ from, mark, months, payoff }) => ({ closes: [100, 99.4, 99, 98, 97, ...Array(19).fill(97)],
  block: { from, mark, months, price: () => null, scoreArrivalPolicy: (lagAt) => {
    const edge = payoff(lagAt(0));
    return edge === null ? null : { meanEdgePercent: edge, phaseEdges: { 1: edge, 14: edge, 28: edge } };
  } } });

test("only the training block chooses the anchor; a worse test does not replace it", () => {
  const training = window({ from: "2030-01-01", mark: "2034-12-30", months: 59, payoff: (lag) => lag === 2 ? 1 : 0 });
  const evaluation = window({ from: "2035-01-01", mark: "2039-12-30", months: 59, payoff: (lag) => lag === 2 ? -1 : 0 });
  const result = compareWindows(training, evaluation).selected.meanEdgePercent;
  assert.deepEqual(result.train.anchorChoice.rule, { lag: 3, dropBps: 100 });
  assert.deepEqual(result.train.fixedChoice.rule, { lag: 0, dropBps: null });
  assert.equal(result.activatedGuardedAnchor, true);
  assert.equal(result.tested.guarded.meanEdgePercent, -1);
  assert.equal(result.anchorBeatsFixedEveryPhase, false);
  assert.throws(() => compareWindows(training, { ...evaluation, block: { ...evaluation.block, from: training.block.mark } }), /settle before/);
});

test("a training tie does not activate the guard, and an underfunded anchored arm stays unscored", () => {
  const training = window({ from: "2030-01-01", mark: "2034-12-30", months: 59, payoff: (lag) => lag === 2 || lag === 3 ? 1 : 0 });
  const evaluation = window({ from: "2035-01-01", mark: "2039-12-30", months: 59, payoff: (lag) => lag === 2 ? null : 0 });
  // The two-day threshold release ties the fixed three-day winner in training.
  const result = compareWindows(training, evaluation).selected.meanEdgePercent;
  assert.equal(result.train.anchorChoice.rule.dropBps, 100);
  assert.equal(result.tested.anchor, null);
  assert.equal(result.activatedGuardedAnchor, false);
  assert.equal(result.tested.guarded.meanEdgePercent, 0);
});

test("one shared hindsight rule cannot combine each phase's best rule", () => {
  const { closes } = window({});
  const resultFor = (lag) => {
    const edges = ({ 2: [1, 0.2, 0.4], 4: [0.3, 0.9, 0.8], 3: [0.25, 0.25, 0.25] })[lag] ?? [0, 0, 0];
    return { phaseEdges: { 1: edges[0], 14: edges[1], 28: edges[2] }, meanEdgePercent: (edges[0] + edges[1] + edges[2]) / 3 };
  };
  const result = priceAnchorMenu({ scoreArrivalPolicy: (lagAt) => resultFor(lagAt(0)) }, closes);
  assert.equal(result.sharedAnchor.worstPhaseEdgePercent, 0.3);
  assert.equal(result.sharedFixed.worstPhaseEdgePercent, 0.25);
  assert.equal(result.phaseSpecificWorstPercent, 0.8);
  assert.equal(priceAnchorMenu({ scoreArrivalPolicy: (lagAt) => lagAt(0) === 4 ? null : resultFor(lagAt(0)) }, closes), null);
});

test("the ceiling retains only complete funded horizons and separates windows through settlement", () => {
  const market = Array.from({ length: 900 }, (_, i) => ({ date: new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10),
    adjustedClose: 100 + (i % 9) }));
  const rows = market.slice(1).map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, headroom: Infinity, minOrderCents: 100 }));
  const { horizons: [year, five] } = auditAnchorCeiling({ rows, market, from: "2030-02-01", hurdle: 0.5, horizons: [12, 60] });
  assert.ok(year.rolling.priced > year.disjoint.priced);
  assert.equal(year.disjoint.priced, 2);
  assert.equal(five.rolling.priced, 0);
  assert.equal(five.rolling.sharedAnchor.best, null);
  assert.ok(year.windows.every(({ from, mark, ceiling }) => mark > `${Number(from.slice(0, 4)) + 1}${from.slice(4)}` &&
    ceiling.phaseSpecificWorstPercent >= ceiling.sharedAnchor.worstPhaseEdgePercent));
});
