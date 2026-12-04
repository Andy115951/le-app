const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiTopUpStudy } = require("../lib/qdii-top-up-study");

function example() {
  const market = Array.from({ length: 710 }, (_, i) => ({
    date: new Date(Date.UTC(2030, 0, 1 + i)).toISOString().slice(0, 10), adjustedClose: 100
  }));
  market[309].adjustedClose = 89;
  market[310].adjustedClose = 85;
  market[311].adjustedClose = 80;
  const nav = market.slice(290).map(({ date }) => ({ date, nav: 1 }));
  return { market, nav, from: market[300].date, signalEnd: market[400].date, through: market[709].date,
    trancheCents: 3000, minOrderCents: 1000,
    dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: 1000,
      closedDates: [market[311].date], ordinaryCentsByDate: { [market[312].date]: 500 } } };
}

test("both reviews wait for the China cutoff, then share one daily quota after regular contributions", () => {
  const options = example();
  const report = buildQdiiTopUpStudy(options);
  const results = report.horizons[0];
  const [first, second] = results.reviews;
  assert.equal(results.episodes, 1);
  assert.deepEqual(results.reviews.map((r) => r.firstDealingDate), Array(2).fill(options.market[312].date));
  assert.equal(first.policies.immediate.firstFillDate, options.market[313].date);
  assert.equal(first.policies.immediate.lastFillDate, options.market[315].date);
  assert.equal(second.policies.immediate.firstFillDate, options.market[316].date);
  assert.equal(second.policies.immediate.lastFillDate, options.market[318].date);
  assert.equal(results.policies.immediate.incompleteReviews, 0);
  assert.ok(first.policies.fixedDelay.firstFillDate > first.policies.immediate.firstFillDate);
});

test("unverified quota is neither unlimited nor a zero fill; matched outcomes are withheld", () => {
  const options = example();
  options.dealing.capMode = "periods";
  delete options.dealing.limitCents;
  options.dealing.limitPeriods = [{ from: options.market[312].date, through: options.market[313].date, limitCents: 1000 }];
  const report = buildQdiiTopUpStudy(options);
  assert.equal(report.coverage.unknownQuotaFromByPolicy.immediate, options.market[314].date);
  assert.equal(report.horizons[0].scoredReviews, 0);
  assert.equal(report.horizons[0].reviews[0].status, "unknown_quota");
  assert.equal(report.horizons[0].policies.immediate.meanReturnPercent, null);
  assert.equal(report.executionAsOf[0].policies.immediate.filledCents, 1000);
});

test("explicit calendar rejects a price gap; NAV cannot stand in for a closed dealing day", () => {
  const options = example();
  options.dealing = { ...options.dealing, calendarMode: "explicit", openDates: [options.market[312].date] };
  options.nav = options.nav.filter((r) => r.date !== options.market[312].date);
  assert.throws(() => buildQdiiTopUpStudy(options), /missing its NAV/);
  options.dealing.openDates.push("2030-01-01");
  assert.throws(() => buildQdiiTopUpStudy(options), /missing its NAV/);
  options.dealing.openDates.push("2033-01-01");
  assert.throws(() => buildQdiiTopUpStudy(options), /not a US market session/);
});

test("fees reduce invested value, while unfilled capital remains cash instead of earning NAV returns", () => {
  const options = example();
  options.dealing.limitCents = 500;
  const cash = buildQdiiTopUpStudy(options).horizons[1];
  assert.equal(cash.policies.immediate.incompleteReviews, 2);
  assert.equal(cash.policies.immediate.meanReturnPercent, 0);
  options.dealing.limitCents = 5000;
  options.purchaseFeeBps = 100;
  const filled = buildQdiiTopUpStudy(options).horizons[1];
  assert.equal(filled.policies.immediate.incompleteReviews, 0);
  assert.ok(Math.abs(filled.policies.immediate.meanReturnPercent - (-0.9901)) < 1e-6);
});

test("fresh signals are shown without pretending they have a mature return", () => {
  const options = example();
  options.through = options.market[320].date;
  options.signalEnd = options.market[319].date;
  const report = buildQdiiTopUpStudy(options);
  assert.equal(report.horizons[0].scoredReviews, 0);
  assert.ok(report.horizons[1].reviews.every((r) => r.status === "not_mature"));
  assert.equal(report.executionAsOf[1].policies.immediate.filledCents, 3000);
  assert.equal(report.executionAsOf[1].policies.fixedDelay.filledCents, 0);
});
