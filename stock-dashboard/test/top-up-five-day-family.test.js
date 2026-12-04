const assert = require("node:assert/strict");
const test = require("node:test");
const { POLICIES, scoreShortFamily, selectShortFamily } = require("../lib/top-up-five-day-family");

const scored = (edges) => ({ status: "priced", policies: Object.fromEntries(POLICIES.map((key) =>
  [key, { edgeVsEarliestPercent: edges[key] ?? 0 }])) });

test("requiring both ranking periods rejects isolated wins and falls back without looking at holdout", () => {
  const full = scored({ vxn1: 0.25, fixed5: 0.15, regime: 0.1 });
  const early = scored({ vxn1: 0.5, fixed5: 0.2, regime: 0.15 });
  const late = scored({ vxn1: -0.2, fixed5: 0, regime: 0.05 });
  assert.deepEqual(selectShortFamily(full, early, late), { status: "selected", bestPositive: "vxn1", positiveInBoth: "regime" });
  assert.deepEqual(selectShortFamily(full, early, scored({})), { status: "selected", bestPositive: "vxn1", positiveInBoth: "earliest" });
  assert.equal(selectShortFamily(full, early, { status: "missing_block" }).status, "unpriced_selection_blocks");
});

test("the family shares funded principal and missing VXN never releases a speculative wait", () => {
  const plan = [10, 7, 8, 8, 9, 6, 10, 9, 8, 7, 6, 5].map((nav, i) => ({ i, nav,
    date: `2030-01-${String(i + 1).padStart(2, "0")}`, deposit: i === 0 || i === 6, headroom: 400 }));
  const first = plan[0].date, second = plan[6].date;
  const options = { plan, direction: () => "down", fx: () => null, fxFit: { status: "trained",
    parent: { trainMark: "2029-01-01", fit: { down: { lag: 0 } } }, splits: { down: { active: false } } },
  normalized: new Map([[first, true], [second, false]]), vxn: new Map([[first, [90, 99]], [second, [95, null]]]),
  protocol: { budgetCents: 400, reservePercent: 50, purchaseFeeBps: 0 } };
  const result = scoreShortFamily(options);
  assert.equal(result.principalCents, 800);
  assert.deepEqual(Object.keys(result.policies), POLICIES);
  assert.deepEqual(result.policies.normalized1, result.policies.vxn1);
  assert.equal(result.policies.vxn5.waits, 1);
  assert.equal(result.policies.fixed5.waits, 2);
  assert.deepEqual(result.policies.regimeFx14, result.policies.earliest);
  assert.throws(() => scoreShortFamily({ ...options, fxFit: { ...options.fxFit, parent: {
    ...options.fxFit.parent, trainMark: first
  } } }), /Training|training/);
});
