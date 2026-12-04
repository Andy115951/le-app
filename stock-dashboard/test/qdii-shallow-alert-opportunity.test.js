const test = require("node:test");
const assert = require("node:assert/strict");
const { analyze, joinCases } = require("../lib/qdii-shallow-alert-opportunity");

const day = (i) => new Date(Date.UTC(2030, 0, i + 1)).toISOString().slice(0, 10);
const surface = (rules) => Array.from({ length: 101 }, (_, n) => Array.from({ length: 6 }, (_, i) => rules(n, i)));
const only = (reserve, strength) => surface((n) => n === reserve ? strength : 0);
const alert = (i, a, b, features = { rapid: true, highVxn: true }) => ({ alert: day(i), markDate: day(i + 4), features,
  lanes: { cathay: { constant200: a, uncapped: a }, guangfa: { constant200: b, uncapped: b } } });

test("One reserve must survive every fund and offset; separate best fills cannot be combined", () => {
  const mismatch = alert(1, only(25, 3), only(75, 4));
  const lateLoss = alert(10, only(75, 3), surface((n, i) => n === 75 ? i < 5 ? 3 : -1 : 0));
  const result = analyze([mismatch, lateLoss], false);
  assert.equal(result.oracleMeanPercent, 0);
  assert.equal(result.observableBucketOraclePercent, 0);
});

test("An overlapping block is weighted once, and resetting its best contribution retains the denominator", () => {
  const first = alert(1, only(25, 4), only(25, 4));
  const overlap = alert(3, only(25, 2), only(25, 2));
  const second = alert(10, only(25, 0), only(25, 0));
  const result = analyze([first, overlap, second], true);
  assert.equal(result.blocks, 2);
  assert.equal(result.oracleMeanPercent, 1.5);
  assert.equal(result.largestBlockShare, 1);
  assert.equal(result.oracleResetBestBlockPercent, 0);
  assert.deepEqual(result.bestFixed, { reserve: 25, edge: 1.5 });

  first.lanes.guangfa.uncapped = only(75, 10);
  assert.equal(analyze([first], true).oracleMeanPercent, 0);
  first.lanes.guangfa.uncapped[25][5] = null;
  assert.throws(() => analyze([first], true), /common matched ledgers/);
});

test("Fund matching uses the same alert date and waits for the last lane to settle", () => {
  const collection = (mode, rows) => ({ lots: { 4000: { guardedCases: rows.map(([signal, mark, available]) => ({
    alert: day(signal), markDate: day(mark), availableDate: available ? day(available) : null,
    edges: { [mode]: only(25, 2) }
  })) } } });
  const book = { cathay: collection("constant200", [[1, 5, 7], [12, 16, 18]]),
    guangfa: collection("constant200", [[1, 6, 8], [12, 17, 19], [30, 34, 36]]),
    southern: collection("announced", [[1, 9, 11], [12, 20, null]]) };
  const rows = joinCases(book, "4000", ["cathay", "guangfa", "southern"], () => null);
  assert.deepEqual(rows.map(({ alert, markDate, availableDate }) => [alert, markDate, availableDate]),
    [[day(1), day(9), day(11)], [day(12), day(20), null]]);
  assert.equal(analyze(rows, false).observableBucketOraclePercent, null);
});
