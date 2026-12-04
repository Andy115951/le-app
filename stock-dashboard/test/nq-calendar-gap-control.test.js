const assert = require("node:assert/strict");
const test = require("node:test");
const { calendarGapFeatures, replayCalendarGapControls } = require("../lib/nq-calendar-gap-control");

test("gap counts and extra return are known before that dealing date and do not count today's close", () => {
  const market = Array.from({ length: 270 }, (_, i) => ({
    date: new Date(Date.UTC(2040, 0, i + 1)).toISOString().slice(0, 10), adjustedClose: 100 + i
  }));
  const rows = [255, 256, 260].map((i) => ({ date: market[i].date, priorCloseDate: market[i - 1].date }));
  const [first, normal, gap] = calendarGapFeatures(rows, market);
  assert.equal(first.gapFeature, null);
  assert.equal(normal.skippedExtraUsCloses, 0);
  assert.equal(normal.gapFeature[6], 0);
  assert.equal(gap.skippedExtraUsCloses, 3);
  assert.equal(gap.gapFeature[6], 100 * Math.log(market[258].adjustedClose / market[255].adjustedClose));
  const past = calendarGapFeatures(rows, market.slice(0, 260));
  assert.deepEqual(past, [first, normal, gap]);
  const falseInput = [rows[0], rows[1], { ...rows[2], priorCloseDate: rows[2].date }];
  assert.throws(() => calendarGapFeatures(falseInput, market), /last known close/);
});

test("gap-only changes only a deposit with extra completed closes", () => {
  const plan = Array.from({ length: 14 }, (_, i) => ({ i, date: `2040-01-${String(i + 1).padStart(2, "0")}`,
    deposit: i === 0 || i === 7, headroom: 1000, minOrderCents: 1, nav: i % 7 === 1 ? 0.8 : 1,
    gapFeature: Array(7).fill(0), skippedExtraUsCloses: i === 7 ? 1 : 0 }));
  const model = (width, wait) => ({ center: Array(width).fill(0), scale: Array(width).fill(1),
    intercepts: [0, wait ? 0.25 : 0, 0, 0, 0, 0], coefficients: Array.from({ length: 6 }, () => Array(width).fill(0)) });
  const protocol = { budgetCents: 100, reservePercent: 50, purchaseFeeBps: 0 };
  const study = { vintages: [{ from: "2038-01-01", through: "2039-12-31", lots: 10, gapLots: 2,
    models: { basePrice: model(4, false), withLastSession: model(5, false), withCalendarGap: model(7, true) } }] };
  const result = Object.values(replayCalendarGapControls(plan, protocol, study).vintages)[0].zeroMargin;
  assert.equal(result.calendarChangedDecisions, 2);
  assert.equal(result.calendarChangedDecisionsOnGap, 1);
  assert.equal(result.results.gapOnly.waits, 1);
});
