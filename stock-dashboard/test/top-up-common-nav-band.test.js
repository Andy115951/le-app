const test = require("node:test");
const assert = require("node:assert/strict");
const { worstCommonNavEdge, navBandBreakEvenBps } = require("../lib/top-up-common-nav-band");

const closeTo = (left, right) => assert.ok(Math.abs(left - right) < 1e-10);
const days = [[10, 20], [20, 15], [30, 29], [0, 4]].map(([earliestUnits, candidateUnits]) =>
  ({ earliestUnits, candidateUnits }));

test("The analytic shared-NAV worst edge matches every vertex of an asymmetric fill ledger", () => {
  const band = 273;
  const exhaustive = Math.min(...Array.from({ length: 2 ** days.length }, (_, mask) => {
    const units = days.reduce(([earliest, candidate], { earliestUnits, candidateUnits }, i) => {
      const factor = 1 + band / 10000 * (mask & (1 << i) ? 1 : -1);
      return [earliest + earliestUnits / factor, candidate + candidateUnits / factor];
    }, [0, 0]);
    return 100 * (units[1] / units[0] - 1);
  }));
  closeTo(worstCommonNavEdge(days, band), exhaustive);
  const breakEven = navBandBreakEvenBps(days);
  closeTo(breakEven, 4000);
  closeTo(worstCommonNavEdge(days, breakEven), 0);
  assert.ok(worstCommonNavEdge(days, breakEven - 1) > 0);
  assert.ok(worstCommonNavEdge(days, breakEven + 1) < 0);
});

test("With identical fills, no shared NAV adjustment creates a policy advantage", () => {
  const tie = [{ earliestUnits: 10, candidateUnits: 10 }, { earliestUnits: 20, candidateUnits: 20 }];
  assert.equal(worstCommonNavEdge(tie, 500), 0);
  assert.equal(navBandBreakEvenBps(tie), 0);
});
