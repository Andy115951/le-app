const test = require("node:test");
const assert = require("node:assert/strict");
const { gapEvents, scoreEvents, auditCalendarGap } = require("../lib/top-up-calendar-gap");

test("a reopening signal uses only the US closes known before the simulated cutoff", () => {
  const day = (n) => "2020-01-" + String(n).padStart(2, "0");
  const market = [[1, 100], [2, 110], [3, 120], [6, 80], [7, 79]]
    .map(([n, adjustedClose]) => ({ date: day(n), adjustedClose }));
  const calendar = [2, 6, 7].map(day);
  assert.deepEqual(gapEvents(market, calendar, calendar), [
    { i: 1, date: day(6), next: day(7), usCloses: 2, direction: 1, latestClose: day(3) }
  ]);
  assert.deepEqual(gapEvents(market, calendar, [2, 3, 6, 7].map(day)), []);
});

test("the matched control preserves wait frequency by year and gap length", () => {
  const event = (date, usCloses, direction, edge) => ({ date, usCloses, direction, edge: [edge, edge * 2] });
  const events = [event("2020-01-01", 2, 1, 0.5), event("2020-02-01", 2, -1, -1.5),
    event("2020-03-01", 3, -1, -20), event("2021-01-01", 2, -1, -10)];
  const scored = scoreEvents(events, "waitAfterUpGap");
  assert.equal(scored.waits, 1);
  assert.equal(scored.fundScores[0].meanWaitEdgePercent, 0.5);
  assert.equal(scored.fundScores[0].versusMatchedWaitPercent, 1);
  assert.equal(scored.fundScores[1].versusMatchedWaitPercent, 2);
  assert.equal(scoreEvents(events, "waitAfterAnyGap").fundScores[0].versusMatchedWaitPercent, 0);
});

test("holdout NAV changes cannot alter the chosen rule or funding dates", () => {
  const dates = [];
  for (const date = new Date("2019-12-01"); date.toISOString().slice(0, 10) <= "2022-02-01";
    date.setUTCDate(date.getUTCDate() + 1)) {
    dates.push(date.toISOString().slice(0, 10));
  }
  const options = { from: "2020-01-01", holdoutFrom: "2021-01-01", throughYear: 2021, through: "2022-02-01",
    market: dates.map((date, i) => ({ date, adjustedClose: 100 + i })) };
  const rows = dates.filter((date) => !date.endsWith("-15")).map((date) =>
    ({ date, nav: date.endsWith("-17") ? 0.9 : 1 }));
  const a = auditCalendarGap({ ...options, reference: rows, other: rows });
  const modified = rows.map((row) => row.date >= options.holdoutFrom && row.date.endsWith("-17") ?
    { ...row, nav: 1.2 } : row);
  const b = auditCalendarGap({ ...options, reference: rows, other: modified });
  assert.deepEqual(a.train, b.train);
  assert.deepEqual(a.trainedChoice, b.trainedChoice);
  const aFunding = a.holdout.rules.waitAfterUpGap.funding, bFunding = b.holdout.rules.waitAfterUpGap.funding;
  assert.equal(aFunding.months, 12);
  assert.deepEqual(aFunding.phases.map(({ mark, waits }) => [mark, waits]),
    bFunding.phases.map(({ mark, waits }) => [mark, waits]));
  assert.notEqual(aFunding.meanPercent, bFunding.meanPercent);
});
