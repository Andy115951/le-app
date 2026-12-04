const assert = require("node:assert/strict");
const test = require("node:test");
const { buildSouthernNavSignalStudy, observableNav, releaseAfterDip, snapshotLookup } = require("../lib/qdii-southern-nav-signal");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const notice = "https://www.nffund.com/fixture";
const terms = { shareCode: "021000", from: "2030-01-01", through: "2030-04-30",
  limits: [{ effective: "2030-01-01", published: "2029-12-31", limitCents: 20000, source: notice }],
  nasdaqCalendar: { source: "https://www.nasdaq.com/fixture", closedDates: [] },
  mainlandCalendars: { sources: ["https://www.sse.com.cn/fixture", "https://www.szse.cn/fixture"], closedRanges: [] },
  fundCalendar: { source: notice, closedDates: [] } };
const market = Array.from({ length: 154 }, (_, i) => ({
  date: new Date(Date.UTC(2029, 11, i + 1)).toISOString().slice(0, 10), adjustedClose: 100
})).filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
const nav = market.map(({ date }) => ({ date, nav: date === "2030-01-17" ? 0.8 : 1 }));

test("a receipt just after 13:30 Shanghai cannot trigger that day, and stale prices expire", () => {
  const dates = ["2030-01-04", "2030-01-07", "2030-01-08", "2030-01-09", "2030-01-10", "2030-01-11", "2030-01-14"];
  const rows = dates.map((date) => ({ date, nav: 1 }));
  const evidence = (seenAt) => snapshotLookup(rows, [{ date: rows[0].date, nav: 1, seenAt }]);
  const visible = observableNav(rows, null, evidence("2030-01-07T05:30:00.001Z"));
  assert.equal(visible[1], null);
  assert.deepEqual(visible[2], rows[0]);
  assert.equal(visible[6], null);
  assert.deepEqual(observableNav(rows, null, evidence("2030-01-07T05:30:00.000Z"))[1], rows[0]);
  assert.equal(observableNav(rows, 3, new Map())[2], null);
  assert.equal(observableNav(rows, 3, new Map())[3], rows[0]);
  assert.throws(() => evidence("2030-01-04T12:00:00.000Z"), /following Shanghai day/);
  assert.throws(() => snapshotLookup(rows, [{ date: rows[0].date, nav: 2, seenAt: "2030-01-07T05:00:00.000Z" }]),
    /matching NAV/);
});

test("reference freezes at funding, and only an early three-percent breach changes release", () => {
  assert.equal(releaseAfterDip([100, 108, 105, 97, 99]), 3);
  assert.equal(releaseAfterDip([100, 108, 105, 98, 99]), 5);
  assert.throws(() => releaseAfterDip([100, null]), /positive dated prices/);
});

test("one modeled NAV observation can change release without moving the same-age NDX arm", () => {
  const input = { terms, protocol, market, nav };
  const study = buildSouthernNavSignalStudy(input);
  const [primary, sensitivity, strict] = study.controls;
  const find = (x) => x.paydays[14].lots.find(({ date }) => date === "2030-01-14");
  assert.deepEqual(find(primary).lags, { fixed: 22, latestNdx: 22, sameAgeNdx: 22, publishedNav: 6 });
  assert.equal(find(sensitivity).lags.publishedNav, 5);
  assert.equal(strict.paydays[14].scored, 0);
  assert.equal(strict.paydays[14].scores.publishedNav.meanEdgeVsEarliestPercent, null);
  const receipts = nav.filter(({ date }) => date >= terms.from && date <= terms.through).map(({ date, nav: value }) =>
    ({ date, nav: value, seenAt: new Date(Date.parse(date + "T05:30:00Z") + 86400000).toISOString() }));
  const verified = buildSouthernNavSignalStudy({ ...input, receipts }).controls[2];
  assert.equal(find(verified).lags.publishedNav, 4);
  assert.equal(find(verified).lags.sameAgeNdx, 22);
});
