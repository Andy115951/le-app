import test from "node:test";
import assert from "node:assert/strict";
import { buildNdxDrawdown, normalizeNdxCloses, reconcileNdxCloses } from "../lib/ndx-drawdown.mjs";
import { getNdxTopUpRound } from "../lib/ndx-top-up.mjs";

function bars(...pairs) {
  return normalizeNdxCloses(pairs.map(([market_date, close]) => ({ market_date, close })));
}

test("NDX accepts real dates and the unadjusted close, ignoring intraday and adjusted prices", () => {
  const normalized = normalizeNdxCloses([
    { market_date: "2030-01-03", high: 140, adjusted_close: 95, close: "105.25" },
    { market_date: "2030-01-02", high: 160, close: 120 },
    { market_date: "2030-01-02", close: "120" },
    { market_date: "2030-02-31", close: 200 },
    { market_date: "2030-01-01", close: null },
    { market_date: "2030-02-01", close: 0 }
  ]);
  assert.deepEqual(normalized.map(({ date, close }) => [date, close]), [
    ["2030-01-02", 120], ["2030-01-03", 105.25]
  ]);
  assert.throws(() => bars(["2030-01-02", 100], ["2030-01-02", 200]), /Conflicting/);
  assert.equal(buildNdxDrawdown([]), null);
});

test("daily changes and drawdowns use different bases and never look ahead", () => {
  const model = buildNdxDrawdown(bars(
    ["2030-01-02", 100], ["2030-01-03", 90], ["2030-01-04", 120], ["2030-01-07", 108]
  ));
  assert.deepEqual(model.drawdown, { points: -12, percent: -10 });
  assert.equal(model.peak.date, "2030-01-04");
  assert.equal(model.daily[2].date, "2030-01-03");
  assert.deepEqual(model.daily[2].drawdown, { points: -10, percent: -10 });
  assert.ok(model.daily[1].change.percent > 0);
  assert.equal(model.daily[1].drawdown.percent, 0);
  assert.equal(model.daily.at(-1).change, null);
});

test("an exact close at the high recovers the episode; an intervening bounce does not", () => {
  const model = buildNdxDrawdown(bars(
    ["2030-01-02", 100], ["2030-01-03", 85], ["2030-01-04", 94], ["2030-01-07", 80],
    ["2030-01-08", 100], ["2030-01-09", 75], ["2030-01-10", 80]
  ));
  assert.equal(model.episodes.length, 2);
  const [open, recovered] = model.episodes;
  assert.equal(open.low.date, "2030-01-09");
  assert.equal(open.percent, -25);
  assert.equal(open.recovery, null);
  assert.equal(open.recoveryDays, null);
  assert.equal(model.drawdown.percent, -20);
  assert.equal(recovered.peak.date, "2030-01-02");
  assert.equal(recovered.low.date, "2030-01-07");
  assert.equal(recovered.recovery.date, "2030-01-08");
  assert.equal(recovered.declineDays, 5);
  assert.equal(recovered.recoveryDays, 1);
});

test("reference lookback does not replace the prior period or session close", () => {
  const data = bars(
    ["2029-12-28", 100], ["2029-12-31", 110], ["2030-01-02", 90], ["2030-01-03", 99]
  );
  const model = buildNdxDrawdown(data, 2);
  assert.equal(model.first.date, "2030-01-02");
  assert.equal(model.peak.date, "2030-01-03");
  assert.equal(model.daily.length, 2);
  assert.equal(model.daily[1].change.points, -20);
  assert.deepEqual(model.period.week, { points: -1, percent: -1 });
  assert.deepEqual(model.period.month, { points: -11, percent: -10 });
  assert.deepEqual(model.period.year, { points: -11, percent: -10 });
  const partial = buildNdxDrawdown(data.slice(-2));
  assert.deepEqual(partial.period, { week: null, month: null, year: null });
});

test("a sliding refresh keeps the visible peak and first reviews for an open round", () => {
  const previous = bars(["2030-01-02", 100], ["2030-01-03", 88], ["2030-01-04", 85]);
  const current = bars(["2030-01-03", 88], ["2030-01-04", 85], ["2030-01-07", 79]);
  const history = reconcileNdxCloses(previous, current);
  assert.deepEqual(history.map(({ date }) => date), ["2030-01-02", "2030-01-03", "2030-01-04", "2030-01-07"]);
  const round = getNdxTopUpRound(buildNdxDrawdown(history));
  assert.equal(round.id, "2030-01-02");
  assert.equal(round.firstHits.get(15), "2030-01-04");
  assert.equal(round.firstHits.get(20), "2030-01-07");
});

test("a refresh cannot silently regress, replace, or erase previously accepted closing data", () => {
  const previous = bars(["2030-01-02", 100], ["2030-01-03", 88], ["2030-01-04", 85]);
  assert.throws(() => reconcileNdxCloses(previous, previous.slice(0, 2)), /does not continue/);
  assert.throws(() => reconcileNdxCloses(previous, bars(["2030-01-07", 80])), /does not continue/);
  assert.throws(() => reconcileNdxCloses(previous, bars(["2030-01-02", 100], ["2030-01-04", 85])), /omitted or changed/);
  assert.throws(() => reconcileNdxCloses(previous, bars(["2030-01-03", 90], ["2030-01-04", 85])), /omitted or changed/);
  assert.deepEqual(reconcileNdxCloses(previous, previous), previous);
});
