const test = require("node:test");
const assert = require("node:assert/strict");
const { minFavorable, quoteBudget } = require("../lib/nq-southern-quote-budget");

test("The minimum favorable proof counts a joint funding date once and matches exhaustive subsets", () => {
  const sample = [{ date: "a", schedules: [1], width: 6 }, { date: "b", schedules: [14], width: 6 },
    { date: "c", schedules: [28], width: 5 }, { date: "d", schedules: [1, 14], width: 4 },
    { date: "e", schedules: [14, 28], width: 2 }, { date: "f", schedules: [1, 28], width: 1 }];
  for (const x of [0, 2, 4, 6, 9]) for (const y of [0, 2, 4, 6, 9]) {
    const targets = [[1, x], [14, y], [28, 3]].map(([phase, hurdle]) => ({ phase, hurdle, lower: 0 }));
    let required = Infinity;
    for (let mask = 0; mask < 1 << sample.length; mask++) {
      const chosen = sample.filter((_, i) => mask & (1 << i));
      if (targets.every(({ phase, hurdle }) => chosen.reduce((total, row) =>
        total + (row.schedules.includes(phase) ? row.width : 0), 0) > hurdle)) required = Math.min(required, chosen.length);
    }
    assert.equal(minFavorable(sample, targets)?.length ?? Infinity, required);
  }
});

test("The quote budget excludes zero-effect dates, uses the strongest benchmark, and shows remaining windows", () => {
  const row = (i, schedules, edge, details = {}) => ({
    date: "2030-01-0" + i, schedules, fixedEdgePercent: edge, priorCloseDropEdgePercent: 0, missing: "both", ...details
  });
  const plans = [row(1, [1, 14, 28], 0.7, { missing: "snapshot" }), row(2, [1], -0.35), row(3, [14], -0.4),
    row(4, [28], -0.6), row(5, [1, 14, 28], 0)];
  const run = (rows) => quoteBudget(rows, { buildRequests: (list) => list.flatMap(({ date }) =>
    ["reference", "snapshot"].map((role) => ({ date, role }))) });
  const out = run(plans);
  assert.equal(out.unquotedSameUnitsDates, 1);
  assert.equal(out.quoteSensitiveDates, 4);
  const [zero, ten, fifty] = out.hurdles;
  assert.deepEqual(zero.favorableCertificate,
    { dates: ["2030-01-01", "2030-01-02", "2030-01-03", "2030-01-04"], dateCount: 4, missingRequestWindows: 7 });
  assert.deepEqual(zero.adverseCertificate, { phase: 1, dates: ["2030-01-01"], dateCount: 1, missingRequestWindows: 1 });
  assert.equal(ten.status, "undetermined_without_quotes");
  assert.equal(fifty.status, "impossible_even_with_best_quotes");
  assert.equal(fifty.adverseCertificate.dateCount, 0);
  const revealed = run(plans.map((p, i) => ({ ...p, scored: true, policyEdgePercent: i === 0 ? 0.7 : 0 })));
  assert.equal(revealed.hurdles[0].status, "already_certified");
  assert.equal(revealed.hurdles[0].favorableCertificate.dateCount, 0);
  assert.throws(() => run([{ ...plans[0], scored: true, policyEdgePercent: 0.3 }, ...plans.slice(1)]), /exact action payoffs/);
});
