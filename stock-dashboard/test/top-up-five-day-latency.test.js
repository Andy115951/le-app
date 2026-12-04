const { test } = require("node:test");
const assert = require("node:assert/strict");
const { latencyRange, possibleOffsets } = require("../lib/top-up-five-day-latency");
const { fillTrace } = require("../lib/top-up-burst-study");

test("reachable releases match enumeration of all checkpoint availability patterns", () => {
  for (let table = 0; table < 256; table++) {
    const states = Array.from({ length: 4 }, (_, i) =>
      [Boolean(table & (1 << (i * 2))), Boolean(table & (1 << (i * 2 + 1)))]);
    const brute = new Set();
    for (let path = 0; path < 16; path++) {
      const firstStop = states.findIndex((pair, i) => !pair[(path >> i) & 1]);
      brute.add(firstStop < 0 ? 5 : firstStop + 1);
    }
    assert.deepEqual(possibleOffsets(states), [...brute].sort((a, b) => a - b));
  }
});

const rows = [1, 2, 1, 0.5, 1, 1, 1, 1].map((nav, index) => ({ nav, index, headroom: 2000 }));
const fixture = {
  rows, deposits: [rows[0]], originalLags: [5], end: 7, budgetCents: 1000,
  protocol: { reservePercent: 50, purchaseFeeBps: 0 },
  known: (_row, _deposit, offset, fast) => [[true, null], [false, true], [false, true], [true, true]][offset - 1][Number(fast)],
  earliestValue: 1000, conservativeValue: 1000
};

test("a mixed-timing path can outperform both uniform paths", () => {
  assert.deepEqual(latencyRange(fixture), {
    status: "exact_per_lane_lag_sensitivity", ambiguousLots: 1, allConservativePercent: 0,
    allFastPercent: -25, lowerPercent: -25, upperPercent: 50
  });
  assert.throws(() => latencyRange({ ...fixture, earliestValue: 1100 }), /reconcile both/);
});

test("check only outcome-changing dates and leave uncovered vintage choices in the range", () => {
  const dated = rows.map((row, index) => ({ ...row, date: `2025-01-${10 + index}` }));
  const input = { ...fixture, rows: dated, deposits: [dated[0]] };
  const unknown = latencyRange({ ...input, vintageDecision: () => null }).vintageConditioning;
  assert.deepEqual([unknown.lowerPercent, unknown.upperPercent], [-25, 50]);
  assert.equal(unknown.totalCheckpoints, 3);
  assert.equal(unknown.constrainedCheckpoints, 0);
  assert.deepEqual(unknown.checkpoints.map(({ date }) => date), ["2025-01-11", "2025-01-12", "2025-01-13"]);
  const one = latencyRange({ ...input, vintageDecision: (_, __, offset) =>
    offset === 1 ? { observedOn: "2025-01-10", keep: true } : null }).vintageConditioning;
  assert.deepEqual([one.lowerPercent, one.upperPercent], [0, 50]);
  assert.equal(one.constrainedCheckpoints, 1);
});

test("do not report a range if checkpoint dates or available quota couple the lots", () => {
  const deposits = [rows[0], rows[2]];
  assert.deepEqual(latencyRange({ ...fixture, deposits, originalLags: [5, 5],
    known: () => false }), { status: "overlapping_checkpoint_dates" });
  assert.deepEqual(latencyRange({ ...fixture, rows: rows.map((row) => ({ ...row, headroom: 100 })) }),
    { status: "cannot_separate_all_release_paths" });
});

test("minima with one or two reversions match exhaustive shared queues with the same principal", () => {
  const months = [
    { nav: [2, 1, 1.25, 1, 1, 1, 1], capacity: [2000, 2000, 2000, 2000, 2000, 2000, 2000], releases: [1, 2] },
    { nav: [1, 1, 1, 1, 1, 2, 1], capacity: [0, 0, 0, 0, 0, 2000, 2000], releases: [1, 5] },
    { nav: [1, 1, 1, 2, 1, 1, 1], capacity: [400, 400, 400, 400, 400, 400, 400], releases: [1, 3] },
    { nav: [2, 1.5, 1.2, 1, 1, 1, 1], capacity: [2000, 2000, 2000, 2000, 2000, 2000, 2000], releases: [2, 1] }
  ];
  const days = months.flatMap(({ nav, capacity }, i) => nav.map((value, j) =>
    ({ i: 7 * i + j, index: 7 * i + j, deposit: j === 0, nav: value, headroom: capacity[j] })));
  const moves = (current, earliest) => current.amounts.reduce((sum, value, i) => sum + Math.max(0, value - earliest.amounts[i]), 0);
  const budgetCents = 1000, protocol = fixture.protocol, principal = months.length * budgetCents;
  const replay = (lags) => fillTrace(days, budgetCents, protocol, lags);
  const earliest = replay([0, 0, 0, 0]), slow = replay(months.map(({ releases }) => releases[0]));
  const audit = latencyRange({ rows: days, deposits: days.filter(({ deposit }) => deposit), originalLags: [5, 5, 5, 5], end: days.length - 1,
    budgetCents, protocol, known: (_row, { index }, offset, fast) => offset < months[index / 7].releases[Number(fast)],
    earliestValue: earliest.markedFundCents, conservativeValue: slow.markedFundCents, includeFillRobustness: true });
  const { fillRobustness: out } = audit;
  const branches = months.reduce((paths, { releases }) =>
    paths.flatMap(({ lags, removed }) => [...releases, 0].map((lag) =>
      ({ lags: [...lags, lag], removed: removed + Number(lag === 0) }))), [{ lags: [], removed: 0 }])
    .map(({ lags, removed }) => {
      const result = replay(lags);
      assert.equal(result.invested, principal);
      return { removed, moved: moves(result, earliest), edge: 100 * (result.markedFundCents / earliest.markedFundCents - 1) };
    });
  const minEdge = (max) => Math.min(...branches.filter(({ removed }) => removed <= max).map(({ edge }) => edge));
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, [a, b].join(" vs "));
  close(audit.lowerPercent, minEdge(0));
  close(out.lowerAfterOneReversionPercent, minEdge(1));
  close(out.lowerAfterTwoReversionsPercent, minEdge(2));
  assert.ok(minEdge(0) > minEdge(1) && minEdge(1) > minEdge(2));
  assert.deepEqual([out.requestedWaits, out.neverMove, out.sometimesMove, out.alwaysMove], [4, 1, 1, 2]);
  const moved = branches.filter(({ removed }) => removed === 0).map(({ moved }) => moved);
  close(out.conservativeMovedPrincipalPercent, 100 * moves(slow, earliest) / principal);
  close(out.leastMovedPrincipalPercent, 100 * Math.min(...moved) / principal);
  close(out.mostMovedPrincipalPercent, 100 * Math.max(...moved) / principal);
});
