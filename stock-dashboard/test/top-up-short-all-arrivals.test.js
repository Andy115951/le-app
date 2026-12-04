const assert = require("node:assert/strict");
const test = require("node:test");
const { scoreAllArrivals, voteForRelease } = require("../lib/top-up-short-all-arrivals");
const { releaseLag } = require("../lib/top-up-sequential-stop");

const model = (lag) => ({ rules: Array.from({ length: 5 }, (_, i) =>
  ({ down: { wait: i < lag }, notDown: { wait: false } })) });

test("the predetermined majority does not imply that all training schedules agree", () => {
  const models = [model(2), model(5), model(3), model(0), model(0)];
  const path = Array(5).fill("down");
  assert.equal(releaseLag(path, voteForRelease(models, 3)), 2);
  assert.equal(releaseLag(path, voteForRelease(models, 5)), 0);
  assert.throws(() => voteForRelease(models.slice(1), 3), /all five/);
});

function setup(n) {
  const fits = [2, 5, 3, 0, 0].map((lag) => ({ model: model(lag), trainMark: "2029-12-31", status: "trained" }));
  const rows = Array.from({ length: n }, (_, i) => ({ date: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10),
    netCapacityCents: 400, minOrderCents: 100, nav: 100 + i }));
  return { rows, fits, releaseLag, direction: () => "down", depthAt: ({ date }) =>
    ({ band: "atLeast20", episode: date < "2030-01-24" ? "one" : "two" }),
    protocol: { waitSessions: 22, reservePercent: 50, budgetCents: 400, purchaseFeeBps: 0 } };
}

test("alternative lots mature separately, and phases preserve the original dealing indices", () => {
  const report = scoreAllArrivals(setup(68));
  assert.equal(report.all.lots, 46);
  assert.equal(report.all.nonoverlappingPhases, 23);
  assert.deepEqual(report.atLeast20.episodes, ["one", "two"]);
  assert.ok(report.atLeast20.policies.majority.worstLeaveOneEpisodeOutPercent < 0);
  assert.deepEqual(report.all.policies.majority.lagCounts, [0, 0, 46, 0, 0, 0]);
  assert.equal(report.all.policies.unanimous.meanEdgePercent, 0);
  assert.ok(report.all.policies.majority.meanEdgePercent < 0);
  assert.throws(() => scoreAllArrivals({ ...setup(23), fits: setup(23).fits.map((fit) => ({ ...fit, trainMark: "2030-01-01" })) }),
    /fixed earlier fits/);
});

test("a candidate that cannot deploy the full lot excludes that date for every policy", () => {
  const options = setup(23);
  options.rows = options.rows.map((r, i) => ({ ...r, netCapacityCents: i === 0 ? 400 : 0 }));
  const report = scoreAllArrivals(options);
  assert.equal(report.unsettled, 1);
  assert.equal(report.all.lots, 0);
  assert.equal(report.all.policies.majority.meanEdgePercent, null);
});

test("risk is an optional overlay and never changes the set of terminal matches", () => {
  const options = setup(68);
  const original = scoreAllArrivals(options);
  const compared = scoreAllArrivals({ ...options, includePathRisk: true });
  for (const key of ["all", "atLeast10", "atLeast15", "atLeast20"]) {
    const { pathRisk, ...unchanged } = compared[key];
    assert.deepEqual(unchanged, original[key]);
    assert.equal(pathRisk.policies.majority.meanTerminalEdgePercent, original[key].policies.majority.meanEdgePercent);
    assert.equal(pathRisk.policies.unanimous.meanFullLowImprovementPoints, 0);
  }
});
