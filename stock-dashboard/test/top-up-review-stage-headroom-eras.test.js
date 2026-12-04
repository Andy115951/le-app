const test = require("node:test");
const assert = require("node:assert/strict");
const { auditHeadroomEras, HEADROOM_ERA_MENU } = require("../lib/top-up-review-stage-headroom-eras");

const rise = "all:rise1:50:strict";
const make = (episode, firstTrigger, mark, edges, unsettledCents = 0) => ({
  episode, firstTrigger, reviewIdentity: `15:${firstTrigger}`, mark, status: "matched",
  fillSignalPaths: edges.map((edgePercent) => Object.fromEntries(HEADROOM_ERA_MENU.map(({ id }) =>
    [id, { edgePercent: id === rise ? edgePercent : 0, overdueDays: 0, unsettledCents: id === rise ? unsettledCents : 0 }])))
});

test("cap stress computes the weakest result within each round before averaging separate eras", () => {
  const a = [make("left", "1999-12-31", "2000-02-18", [2, 3]), make("right", "2001-01-03", "2001-03-02", [-1, 0])];
  const b = [make("left", "1999-12-31", "2000-02-18", [-3, 4]), make("right", "2001-01-03", "2001-03-02", [4, 5])];
  const result = auditHeadroomEras({ 10000: a, 20000: b }).reports[rise];
  assert.equal(result.rounds, 2);
  assert.equal(result.byCap[10000].weakestAccess.meanPercent, 0.5);
  assert.equal(result.byCap[20000].weakestAccess.meanPercent, 0.5);
  assert.equal(result.weakestAcrossCaps.meanPercent, -2);
  assert.equal(result.eras["1987-1999"].rounds, 1);
  assert.equal(result.eras["2000-2009"].byCap[20000].weakestAccess.meanPercent, 4);
  assert.equal(result.eras["2020-onward"].weakestAcrossCaps, null);
});

test("exclude a round for all caps if it fails to settle in one and reject changed marks", () => {
  const a = [make("left", "2000-01-03", "2000-02-17", [1, 2])];
  const b = [make("left", "2000-01-03", "2000-02-17", [null, null], 1)];
  const result = auditHeadroomEras({ 10000: a, 20000: b }).reports[rise];
  assert.equal(result.rounds, 0);
  assert.equal(result.excluded[0].capCents, 20000);
  assert.throws(() => auditHeadroomEras({ 10000: a, 20000: [{ ...b[0], mark: "2000-02-18" }] }),
    /cannot move the trigger or valuation date/);
});
