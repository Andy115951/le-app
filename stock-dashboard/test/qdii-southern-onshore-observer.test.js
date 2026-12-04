const test = require("node:test");
const assert = require("node:assert/strict");
const { chooseQuote, evaluateOnshoreLane, buildSouthernOnshoreObserver } = require("../lib/qdii-southern-onshore-observer");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const { buildSzseOnshoreArchive } = require("../lib/szse-onshore-cutoff-receipt");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const quote = { status: "within_research_window", receivedAt: "2030-03-01T05:29:30.000Z",
  cutoffAt: "2030-03-01T05:30:00.000Z", signalLogPercent: -1.2 };
const model = { budgetCents: 1000, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
const fundedRows = (capacity = 1000) => {
  const days = Array.from({ length: 28 }, (_, i) => ({ date: `2030-03-${String(i + 1).padStart(2, "0")}`, i,
    headroom: capacity, nav: i === 1 ? 9 : 10, minOrderCents: 100 }));
  return { days, first: { ...days[0], index: 0, scheduledDate: days[0].date, bucket: "neither", quote },
    provisional: { ...days[13], index: 13, scheduledDate: days[13].date, bucket: "drop" } };
};

test("Southern observer requires both sources before the researched and earlier dealing cutoffs", () => {
  const entry = { date: "2030-03-01", cutoffLocal: "15:00" };
  assert.equal(chooseQuote([quote], entry, "2030-03-01T05:30:00.000Z"), quote);
  assert.equal(chooseQuote([quote], entry, "2030-03-01T05:30:00.001Z"), undefined);
  assert.equal(chooseQuote([quote], { ...entry, cutoffLocal: "13:29" }, "2030-03-01T05:28:00.000Z"), undefined);
  assert.equal(chooseQuote([{ ...quote, status: "outside_research_window" }], entry, "2030-03-01T05:29:00.000Z"), undefined);
});

test("Southern observer compares a settled equal-principal lot and omits still-provisional lots", () => {
  const { days, first, provisional } = fundedRows();
  const result = evaluateOnshoreLane(days, [first, provisional], model);
  assert.equal(result.status, "diagnostic_only");
  assert.equal(result.mature, 1);
  assert.equal(result.matureQuoted, 1);
  assert.equal(result.funding[1].mark, null);
  assert.equal(result.principalCents, model.budgetCents);
  assert.equal(result.markDate, "2030-03-23");
  assert.equal(result.results.onshoreCutoffDrop.investedCents, model.budgetCents);
  assert.equal(result.results.onshoreCutoffDrop.differentDailyFills, true);
  assert.ok(Math.abs(result.results.onshoreCutoffDrop.edgeVsEarliestPercent - 100 / 18) < 1e-8);
  assert.equal(result.incrementalVsLastUsDropPercent, result.results.onshoreCutoffDrop.edgeVsEarliestPercent);
  assert.equal(result.worstCancelOneWaitPercent, 0);
});

test("Missing quotes are not reported as zero edge and binding quota can make a wait identical", () => {
  const { days, first } = fundedRows(500);
  const missing = evaluateOnshoreLane(days, [{ ...first, quote: undefined }], model);
  assert.equal(missing.status, "no_mature_timely_quotes");
  assert.equal(missing.results.onshoreCutoffDrop.edgeVsEarliestPercent, null);
  const bound = evaluateOnshoreLane(days, [first], model);
  assert.equal(bound.results.onshoreCutoffDrop.waits, 1);
  assert.equal(bound.results.onshoreCutoffDrop.differentDailyFills, false);
  assert.equal(bound.results.onshoreCutoffDrop.edgeVsEarliestPercent, 0);
  const unmatched = evaluateOnshoreLane(days.map((row, i) => ({ ...row, headroom: i === 0 ? 1000 : 0 })), [first], model);
  assert.equal(unmatched.status, "unmatched_principal");
  assert.equal(unmatched.results.onshoreCutoffDrop.edgeVsEarliestPercent, null);
});

test("Observer joins the first timely ETF receipt to Southern's verified date and keeps ordinary DCA first", () => {
  const dates = Array.from({ length: 45 }, (_, i) => new Date(Date.UTC(2026, 11, i - 7)))
    .filter((d) => d.getUTCDay() > 0 && d.getUTCDay() < 6).map((d) => d.toISOString().slice(0, 10));
  const market = dates.map((date) => ({ date, adjustedClose: 100 }));
  const priced = dates.filter((date) => date >= southern.start).slice(0, 23);
  const receipts = [];
  const record = (entry, recordedAt) => receipts.push(makeReceipt({ protocol: southern, receipts,
    entry: { ...entry, shareCode: southern.shareCode }, recordedAt }));
  for (const date of priced) {
    const priorCloseDate = dates.findLast((other) => other < date);
    record({ kind: "open", date, cutoffLocal: "14:30", limitCents: 20_000,
      minOrderCents: 100, priorCloseDate, priorClose: 100 }, date + "T05:00:00.000Z");
    const tomorrow = new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
    record({ kind: "nav", date, reinvestedNav: date === priced[1] ? 9 : 10 }, tomorrow + "T03:00:00.000Z");
  }
  const raw = (time, now) => buildSzseOnshoreArchive({ requestStartedAt: priced[0] + `T05:${time}:47.000Z`,
    receivedAt: priced[0] + `T05:${time}:50.000Z`, body: JSON.stringify({ code: "0", data: { code: "159941", groupId: 8,
      marketTime: priced[0] + ` 13:${time}:45`, close: "10", now, picupdata: [[`13:${time}`, now, "", "", "", 1]] } }) });
  const result = buildSouthernOnshoreObserver({ southern, archive: { receipts, archivedReceipts: receipts.length },
    market, checkedMarket: { calendarVerifiedThrough: dates.at(-1), waitingForConfirmedCloses: [] },
    rawQuotes: [raw("29", "10"), raw("23", "9"), raw("31", "10")], asOf: "2027-01-05T06:00:00.000Z" });
  assert.deepEqual(result.sourceReceiptCounts, { within_research_window: 2, outside_research_window: 1 });
  assert.equal(result.matchedDealingDates, 1);
  assert.equal(result.regularDca.queuedCents, 0);
  assert.equal(result.regularDca.investedCents, southern.ordinaryCents);
  assert.equal(result.byFundingDay[1].results.onshoreCutoffDrop.waits, 1);
  assert.equal(result.byFundingDay[14].results, null);
});
