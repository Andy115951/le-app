const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpVxnStudy, collectObservations, fitRegression } = require("../lib/drawdown-vxn-top-up-study");

function sessionsOf(n, episodes) {
  const sessions = [];
  for (let time = Date.UTC(2000, 0, 3); sessions.length < n; time += 86_400_000) {
    const day = new Date(time);
    if (day.getUTCDay() % 6 === 0) continue;
    const i = sessions.length;
    const date = day.toISOString().slice(0, 10);
    const adjustedClose = episodes.some(([begin, end]) => i >= begin && i < end) ? 85 : 100;
    sessions.push({ date, adjustedClose, vxn: { value: 10 + (i % 27), observedOn: date, availableOn: date } });
  }
  return sessions;
}

test("weekly observations include continuing drawdowns and do not move to chase available VXN", () => {
  const sessions = sessionsOf(680, [[520, 536], [555, 560], [582, 591]]);
  sessions[520].vxn = null;
  const rows = collectObservations(sessions, sessions.at(-1).date);
  assert.deepEqual(rows.map((row) => row.index), [520, 525, 530, 535, 555, 582, 585, 590]);
  assert.equal(rows[0].vxn, null);
  assert.ok(rows[1].vxn.percentile >= 0);
  assert.deepEqual(rows.slice(0, 5).map((row) => row.age), [0, 5, 10, 15, 35]);
  assert.equal(rows[4].episode, sessions[520].date);
  assert.equal(rows[5].episode, sessions[582].date);
  assert.equal(rows[5].age, 0);
});

test("comparable models can learn a synthetic VXN effect and weight each episode equally", () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    episode: "episode-" + i, age: 0, drawdown: 15, vxn: { percentile: i < 10 ? 20 : 80 },
    returnPercent: i < 10 ? 0 : 20, worstFromEntryPercent: i < 10 ? 0 : -20
  }));
  const baseline = fitRegression(rows, false)(rows[0]);
  assert.ok(Math.abs(baseline.returnPercent - 10) < 1e-8);
  assert.ok(Math.abs(baseline.worstFromEntryPercent + 10) < 1e-8);
  const augmented = fitRegression(rows, true)(rows[0]);
  assert.ok(Math.abs(augmented.returnPercent) < 2);
  assert.ok(Math.abs(augmented.worstFromEntryPercent) < 2);
  const duplicates = fitRegression([...rows, ...Array(90).fill(rows[0])], true)(rows[0]);
  assert.ok(Math.abs(duplicates.returnPercent - augmented.returnPercent) < 1e-8);
});

test("holdout excludes shared episodes and training outcomes reaching the split", () => {
  const earlier = [510, 560, 610, 660, 710, 760, 810, 860, 910, 960, 1010].map((i) => [i, i + 21]);
  const sessions = sessionsOf(2150, [...earlier, [1175, 1225], [1280, 1330], [1400, 1430], [1560, 1610]]);
  const options = {
    sessions, trainingStart: sessions[505].date, holdoutStart: sessions[1200].date,
    holdoutSignalEnd: sessions[1600].date, evaluationEnd: sessions[1780].date
  };
  const report = buildTopUpVxnStudy(options);
  const rows = collectObservations(sessions, options.holdoutSignalEnd);
  assert.equal(report.coverage.crossBoundaryObservationsExcluded, 5);
  for (const result of report.horizons) {
    const eligible = rows.filter((row) => row.date < options.holdoutStart && row.index + 1 + result.holdingSessions < 1200);
    assert.equal(result.sampleCounts.training.observations, eligible.length);
    assert.equal(result.episodeWeighted.observations, result.sampleCounts.holdout.vxnCovered);
    assert.ok(result.nonoverlappingHoldingWindows.observations < result.episodeWeighted.observations);
  }
  assert.ok(report.horizons[1].episodeWeighted.observations < report.horizons[0].episodeWeighted.observations);
  assert.equal(report.assessment, "insufficient_episodes");
  const changed = sessions.map((row, i) => i > 1780 ? { ...row, adjustedClose: 200 } : row);
  assert.deepEqual(buildTopUpVxnStudy({ ...options, sessions: changed }), report);
});

test("validation rejects VXN that would not have been available at signal time", () => {
  const sessions = sessionsOf(900, []);
  const options = {
    sessions, trainingStart: sessions[505].date, holdoutStart: sessions[600].date,
    holdoutSignalEnd: sessions[700].date, evaluationEnd: sessions[850].date
  };
  assert.equal(buildTopUpVxnStudy(options).horizons[0].status, "insufficient_data");
  sessions[650].vxn.availableOn = sessions[651].date;
  assert.throws(() => buildTopUpVxnStudy(options), /known by signal time/);
});
