const test = require("node:test");
const assert = require("node:assert/strict");
const { labelsFor, createDecisions, evaluateFrequencyAlternatives } = require("../lib/top-up-day28-aligned-fit");

test("training can use a future NAV to price its label but never for current features", () => {
  const market = Array.from({ length: 420 }, (_, i) => ({
    date: new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
  }));
  const navs = [1, 2].map((level) => market.slice(300).map(({ date }, i) => ({
    date, nav: i === 1 ? level * 0.5 : level
  })));
  const panel = { market, calendar: navs[0], navs, indices: [0, 2] };
  const pristine = labelsFor(panel);
  assert.equal(pristine[0].y[1], 50);
  assert.equal(pristine[0].mark, navs[0][27].date);
  const changed = market.map((row, i) => i === 300 ? { ...row, adjustedClose: 999 } : row);
  const after = labelsFor({ ...panel, market: changed });
  assert.deepEqual(after[0].x, pristine[0].x);
  assert.notDeepEqual(after[1].x, pristine[1].x);
  assert.throws(() => labelsFor({ ...panel, indices: [119] }), /settled dates/);
});

test("model agreement waits only when both predicted policies choose the same nonzero lag", () => {
  const mock = (edges) => ({ center: [0], scale: [1], intercepts: edges, coefficients: edges.map(() => [0]) });
  const x = [0], daily = mock([0, 0.09, 0, 0, 0, 0]), monthly = mock([0, 0, 0, 0, 0, 0.25]);
  assert.deepEqual(createDecisions({ daily, monthly }, x, 22),
    { earliest: 0, dynamicOne: 22, dailyZero: 1, monthlyZero: 22, dailyTenBps: 0, monthlyTenBps: 22, agreeZero: 0 });
  assert.equal(createDecisions({ daily, monthly: daily }, x, 0).agreeZero, 1);
  assert.throws(() => evaluateFrequencyAlternatives({ model: { through: "2020-01-01" }, from: "2020-01-01" }),
    /settlements must precede/);
});
